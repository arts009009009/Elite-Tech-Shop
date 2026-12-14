use axum::{
    extract::{Path, Query},
    http::StatusCode,
    response::{Html, Json},
    routing::get,
    Router,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;
use axum::http::{HeaderValue, Method};
use tower_http::cors::CorsLayer;
use tracing::info;
use tracing_subscriber::EnvFilter;

static PRODUCTS: OnceLock<Vec<RawProduct>> = OnceLock::new();
static SEARCH_INDEX: OnceLock<HashMap<u32, String>> = OnceLock::new();

#[derive(Debug, Deserialize, Serialize, Clone)]
struct Spec {
    name: String,
    value: String,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
struct LocaleProduct {
    title: String,
    price: f64,
    currency: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    specs: Vec<Spec>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
struct RawProduct {
    id: u32,
    category: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
    en: LocaleProduct,
    #[serde(skip_serializing_if = "Option::is_none")]
    ar: Option<LocaleProduct>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ru: Option<LocaleProduct>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fr: Option<LocaleProduct>,
    #[serde(skip_serializing_if = "Option::is_none")]
    es: Option<LocaleProduct>,
}

#[derive(Debug, Serialize)]
struct Product {
    id: u32,
    title: String,
    price: f64,
    currency: String,
    category: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    specs: Vec<Spec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
}

/// Leniently parse an optional query parameter as a non-negative integer.
///
/// Malformed input (`limit=abc`, `limit=-1`, `limit=10.5`, ...) becomes `None`
/// so the handler can fall back to its default instead of returning 400.
fn lenient_u32<'de, D>(deserializer: D) -> Result<Option<u32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct LenientU32;

    impl<'de> serde::de::Visitor<'de> for LenientU32 {
        type Value = Option<u32>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("a non-negative integer")
        }

        fn visit_str<E>(self, value: &str) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(value.trim().parse::<u32>().ok())
        }

        fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(u32::try_from(value).ok())
        }

        fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(u32::try_from(value).ok())
        }

        fn visit_f64<E>(self, _value: f64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(None)
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(None)
        }
    }

    deserializer.deserialize_any(LenientU32)
}

#[derive(Debug, Deserialize)]
struct ProductQuery {
    lang: Option<String>,
    category: Option<String>,
    search: Option<String>,
    min_price: Option<f64>,
    max_price: Option<f64>,
    #[serde(default, deserialize_with = "lenient_u32")]
    limit: Option<u32>,
    #[serde(default, deserialize_with = "lenient_u32")]
    skip: Option<u32>,
}

#[derive(Debug, Serialize)]
struct ProductsResponse {
    products: Vec<Product>,
    total: usize,
}

#[derive(Debug, Serialize)]
struct CategoriesResponse {
    categories: Vec<String>,
    total: usize,
}

#[derive(Debug, Deserialize)]
struct ProductList {
    products: Vec<RawProduct>,
}

impl RawProduct {
    fn to_product(&self, lang: &str) -> Product {
        let locale = self.locale_for(lang);
        Product {
            id: self.id,
            title: locale.title.clone(),
            price: locale.price,
            currency: locale.currency.clone(),
            category: self.category.clone(),
            description: locale.description.clone(),
            specs: locale.specs.clone(),
            image: self.image.clone(),
        }
    }

    fn locale_for(&self, lang: &str) -> &LocaleProduct {
        match lang {
            "ar" => self.ar.as_ref().unwrap_or(&self.en),
            "ru" => self.ru.as_ref().unwrap_or(&self.en),
            "fr" => self.fr.as_ref().unwrap_or(&self.en),
            "es" => self.es.as_ref().unwrap_or(&self.en),
            _ => &self.en,
        }
    }

    /// Lowercased concatenation of every localized title of this product, so
    /// `?search=` also matches non-English titles (ar/ru/fr/es).
    fn search_text(&self) -> String {
        let mut text = self.en.title.to_lowercase();
        for locale in [&self.ar, &self.ru, &self.fr, &self.es].into_iter().flatten() {
            text.push(' ');
            text.push_str(&locale.title.to_lowercase());
        }
        text
    }
}

/// Match `needle` (already lowercased) against the pre-computed search index,
/// falling back to the product's localized titles when the index is missing.
fn search_matches(
    index: Option<&HashMap<u32, String>>,
    product: &RawProduct,
    needle: &str,
) -> bool {
    index
        .and_then(|idx| idx.get(&product.id))
        .map(|titles| titles.contains(needle))
        .unwrap_or_else(|| product.search_text().contains(needle))
}

fn get_locale_price(raw: &RawProduct, lang: &str) -> f64 {
    raw.locale_for(lang).price
}

const MAX_LIMIT: u32 = 100;

#[tracing::instrument]
async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({"status": "ok"}))
}

#[tracing::instrument]
async fn index() -> Html<&'static str> {
    Html(r#"<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Elite Shop Products Service</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
               background: #0a0a0a; color: #e0e0e0; display: flex;
               justify-content: center; align-items: center; min-height: 100vh; }
        .card { background: #141414; border: 1px solid #2a2a2a;
                border-radius: 12px; padding: 40px; text-align: center;
                max-width: 400px; width: 90%; }
        h1 { font-size: 24px; margin-bottom: 16px; color: #fff; }
        .version { font-size: 48px; font-weight: 700; color: #f59e0b; margin: 16px 0; }
        .label { font-size: 12px; text-transform: uppercase; letter-spacing: 2px;
                 color: #666; margin-top: 12px; }
        .status { display: inline-block; margin-top: 20px; padding: 6px 16px;
                  background: #1a1a0a; color: #f59e0b; border-radius: 20px;
                  font-size: 13px; }
        .info { margin-top: 24px; font-size: 13px; color: #555; line-height: 1.8; }
    </style>
</head>
<body>
    <div class="card">
        <h1>Elite Shop Products</h1>
        <div class="label">Version</div>
        <div class="version">5.2 Canary 12</div>
        <div class="status">&#x25cf; Running</div>
        <div class="info">
            Rust / Axum<br>
            Port 3002
        </div>
    </div>
</body>
</html>"#)
}

#[tracing::instrument]
async fn list_products(Query(query): Query<ProductQuery>) -> Json<serde_json::Value> {
    let products = PRODUCTS.get();
    let Some(products) = products else {
        return Json(serde_json::json!(ProductsResponse { products: vec![], total: 0 }));
    };
    let lang = query.lang.unwrap_or_else(|| "en".to_string());
    // Malformed/negative `limit`/`skip` values arrive as `None` from the
    // lenient deserializer. The frontend fetches /api/products without a
    // limit, so the default stays MAX_LIMIT; `skip` defaults to 0.
    let limit = query.limit.unwrap_or(MAX_LIMIT).clamp(1, MAX_LIMIT) as usize;
    let skip = query.skip.unwrap_or(0) as usize;

    let search_lower = query.search.as_ref().map(|s| s.to_lowercase());

    let mut filtered: Vec<&RawProduct> = products
        .iter()
        .filter(|p| {
            query
                .category
                .as_ref()
                .is_none_or(|c| c == &p.category)
        })
        .filter(|p| {
            search_lower
                .as_ref()
                .is_none_or(|s| search_matches(SEARCH_INDEX.get(), p, s))
        })
        .filter(|p| {
            let price = get_locale_price(p, &lang);
            query.min_price.is_none_or(|min| price >= min)
                && query.max_price.is_none_or(|max| price <= max)
        })
        .collect();
    filtered.sort_by_key(|p| p.id);
    // `total` counts every match, before pagination is applied.
    let total = filtered.len();
    let products: Vec<Product> = filtered
        .iter()
        .skip(skip)
        .take(limit)
        .map(|p| p.to_product(&lang))
        .collect();
    Json(serde_json::json!(ProductsResponse { products, total }))
}

#[tracing::instrument]
async fn get_product(Path(id): Path<u32>, Query(query): Query<ProductQuery>) -> Result<Json<serde_json::Value>, StatusCode> {
    let products = PRODUCTS.get().ok_or(StatusCode::INTERNAL_SERVER_ERROR)?;
    let lang = query.lang.unwrap_or_else(|| "en".to_string());

    products
        .iter()
        .find(|p| p.id == id)
        .map(|p| Json(serde_json::json!(p.to_product(&lang))))
        .ok_or(StatusCode::NOT_FOUND)
}

// --- PRICE HISTORY ---

const PRICE_HISTORY_DAYS: usize = 30;
/// Maximum day-over-day price swing as a fraction of the current price.
const PRICE_HISTORY_VOLATILITY: f64 = 0.08;

#[derive(Debug, Serialize)]
struct PricePoint {
    date: String,
    price: f64,
}

#[derive(Debug, Serialize)]
struct PriceHistoryResponse {
    product_id: u32,
    currency: String,
    current: f64,
    lowest_30d: f64,
    points: Vec<PricePoint>,
}

/// Small deterministic LCG so the history is stable across requests and
/// restarts: the same product always yields the same series.
fn price_history_rng(seed: u32) -> impl FnMut() -> u32 {
    let mut state = seed.wrapping_mul(2654435761).wrapping_add(0x9E3779B9) | 1;
    move || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state
    }
}

/// Builds a deterministic `PRICE_HISTORY_DAYS`-day price series ending at the
/// product's current price. Prices stay within +/-`PRICE_HISTORY_VOLATILITY`
/// of the current price and are rounded to cents.
fn price_history_for(product: &RawProduct, today: chrono::NaiveDate) -> Vec<PricePoint> {
    let current = product.en.price;
    let mut rng = price_history_rng(product.id);
    let mut points = Vec::with_capacity(PRICE_HISTORY_DAYS);
    let mut day = today - chrono::Duration::days(PRICE_HISTORY_DAYS as i64 - 1);
    for step in 0..PRICE_HISTORY_DAYS {
        let price = if step + 1 == PRICE_HISTORY_DAYS {
            current
        } else {
            // Map the raw 32-bit draw onto [-1.0, 1.0].
            let draw = (rng() as f64 / u32::MAX as f64) * 2.0 - 1.0;
            let jittered = current * (1.0 + draw * PRICE_HISTORY_VOLATILITY);
            (jittered * 100.0).round() / 100.0
        };
        points.push(PricePoint {
            date: day.format("%Y-%m-%d").to_string(),
            price,
        });
        day += chrono::Duration::days(1);
    }
    points
}

#[tracing::instrument]
async fn get_product_price_history(Path(id): Path<u32>) -> Result<Json<serde_json::Value>, StatusCode> {
    let products = PRODUCTS.get().ok_or(StatusCode::INTERNAL_SERVER_ERROR)?;
    let product = products.iter().find(|p| p.id == id).ok_or(StatusCode::NOT_FOUND)?;

    let today = chrono::Utc::now().date_naive();
    let points = price_history_for(product, today);
    let lowest = points
        .iter()
        .map(|p| p.price)
        .fold(f64::INFINITY, f64::min);

    Ok(Json(serde_json::json!(PriceHistoryResponse {
        product_id: id,
        currency: product.en.currency.clone(),
        current: product.en.price,
        lowest_30d: lowest,
        points,
    })))
}

#[tracing::instrument]
async fn list_categories() -> Json<serde_json::Value> {
    let products = PRODUCTS.get();
    let Some(products) = products else {
        return Json(serde_json::json!(CategoriesResponse { categories: vec![], total: 0 }));
    };
    let mut categories: Vec<String> = products
        .iter()
        .map(|p| p.category.clone())
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();
    categories.sort();
    let total = categories.len();
    Json(serde_json::json!(CategoriesResponse { categories, total }))
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::from_default_env().add_directive(tracing::Level::INFO.into()),
        )
        .init();

    let json_path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "products.json".to_string());

    let data = match std::fs::read_to_string(&json_path) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("FATAL: Failed to read {}: {}", json_path, e);
            std::process::exit(1);
        }
    };

    let list: ProductList = match serde_json::from_str(&data) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("FATAL: Failed to parse {}: {}", json_path, e);
            std::process::exit(1);
        }
    };

    let count = list.products.len();
    let _ = PRODUCTS.set(list.products);

    // Pre-compute lowercase search index for O(1) lookups, covering every
    // localized title (en/ar/ru/fr/es) so ?search= works for any language
    let products = PRODUCTS.get().unwrap();
    let mut search_index = HashMap::with_capacity(products.len());
    for p in products {
        search_index.insert(p.id, p.search_text());
    }
    let _ = SEARCH_INDEX.set(search_index);

    let allowed_origins = [
        "http://localhost:3000".parse::<HeaderValue>().unwrap(),
        "http://localhost:3001".parse::<HeaderValue>().unwrap(),
        "https://elite-tech.shop".parse::<HeaderValue>().unwrap(),
    ];

    let cors = CorsLayer::new()
        .allow_origin(allowed_origins)
        .allow_methods([Method::GET, Method::OPTIONS])
        .allow_headers([axum::http::header::CONTENT_TYPE]);

    let app = Router::new()
        .route("/", get(index))
        .route("/api/health", get(health))
        .route("/api/products", get(list_products))
        .route("/api/products/{id}", get(get_product))
        .route("/api/products/{id}/price-history", get(get_product_price_history))
        .route("/api/categories", get(list_categories))
        .layer(cors);

    let addr = std::env::var("LISTEN_ADDR").unwrap_or_else(|_| "0.0.0.0:3002".to_string());

    let listener = match tokio::net::TcpListener::bind(&addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("FATAL: Failed to bind {}: {}", addr, e);
            std::process::exit(1);
        }
    };

    info!(count, "Products loaded");
    info!(addr = %addr, "Server listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .unwrap_or_else(|e| {
            eprintln!("FATAL: Server error: {}", e);
            std::process::exit(1);
        });
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("failed to install Ctrl+C handler");
    };

    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install signal handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }

    info!("Shutting down gracefully...");
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    fn test_product() -> RawProduct {
        RawProduct {
            id: 1,
            category: "laptops".to_string(),
            image: None,
            en: LocaleProduct {
                title: "Test Laptop".to_string(),
                price: 999.0,
                currency: "USD".to_string(),
                description: Some("A test laptop".to_string()),
                specs: vec![],
            },
            ar: Some(LocaleProduct {
                title: "لابتوب تجريبي".to_string(),
                price: 31000.0,
                currency: "EGP".to_string(),
                description: None,
                specs: vec![],
            }),
            ru: None,
            fr: Some(LocaleProduct {
                title: "Ordinateur Portable de test".to_string(),
                price: 999.0,
                currency: "EUR".to_string(),
                description: None,
                specs: vec![],
            }),
            es: None,
        }
    }

    fn test_product_2() -> RawProduct {
        RawProduct {
            id: 2,
            category: "smartphones".to_string(),
            image: None,
            en: LocaleProduct {
                title: "Test Phone".to_string(),
                price: 799.0,
                currency: "USD".to_string(),
                description: None,
                specs: vec![],
            },
            ar: None,
            ru: None,
            fr: None,
            es: None,
        }
    }

    fn init_products() {
        let _ = PRODUCTS.set(vec![test_product(), test_product_2()]);
    }

    fn init_search_index() {
        let mut index = HashMap::new();
        for p in [test_product(), test_product_2()] {
            index.insert(p.id, p.search_text());
        }
        let _ = SEARCH_INDEX.set(index);
    }

    fn app() -> Router {
        init_products();
        init_search_index();
        Router::new()
            .route("/", get(index))
            .route("/api/health", get(health))
            .route("/api/products", get(list_products))
            .route("/api/products/{id}", get(get_product))
            .route("/api/products/{id}/price-history", get(get_product_price_history))
            .route("/api/categories", get(list_categories))
    }

    #[tokio::test]
    async fn test_health_endpoint() {
        let app = app();
        let req = Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json, serde_json::json!({"status": "ok"}));
    }

    #[tokio::test]
    async fn test_index_returns_html() {
        let app = app();
        let req = Request::builder()
            .uri("/")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let html = String::from_utf8(body.to_vec()).unwrap();
        assert!(html.contains("Elite Shop"));
    }

    #[test]
    fn test_locale_for_english() {
        let product = test_product();
        let locale = product.locale_for("en");
        assert_eq!(locale.title, "Test Laptop");
        assert_eq!(locale.price, 999.0);
        assert_eq!(locale.currency, "USD");
    }

    #[test]
    fn test_locale_for_arabic() {
        let product = test_product();
        let locale = product.locale_for("ar");
        assert_eq!(locale.title, "لابتوب تجريبي");
        assert_eq!(locale.price, 31000.0);
        assert_eq!(locale.currency, "EGP");
    }

    #[test]
    fn test_locale_for_unknown() {
        let product = test_product();
        let locale = product.locale_for("xx");
        assert_eq!(locale.title, "Test Laptop");
        assert_eq!(locale.price, 999.0);
    }

    #[test]
    fn test_get_locale_price() {
        let product = test_product();
        assert_eq!(get_locale_price(&product, "en"), 999.0);
        assert_eq!(get_locale_price(&product, "ar"), 31000.0);
        assert_eq!(get_locale_price(&product, "xx"), 999.0);
    }

    #[test]
    fn test_product_query_deserialize() {
        let json = r#"{"lang":"ar","category":"laptops","search":"mac","min_price":500,"max_price":2000,"limit":10}"#;
        let query: ProductQuery = serde_json::from_str(json).unwrap();
        assert_eq!(query.lang.as_deref(), Some("ar"));
        assert_eq!(query.category.as_deref(), Some("laptops"));
        assert_eq!(query.search.as_deref(), Some("mac"));
        assert_eq!(query.min_price, Some(500.0));
        assert_eq!(query.max_price, Some(2000.0));
        assert_eq!(query.limit, Some(10));
    }

    #[test]
    fn test_product_serialization() {
        let product = Product {
            id: 1,
            title: "Test Laptop".to_string(),
            price: 999.0,
            currency: "USD".to_string(),
            category: "laptops".to_string(),
            description: Some("A test".to_string()),
            specs: vec![],
            image: None,
        };
        let json = serde_json::to_value(&product).unwrap();
        assert_eq!(json["id"], 1);
        assert_eq!(json["title"], "Test Laptop");
        assert_eq!(json["price"], 999.0);
        assert_eq!(json["currency"], "USD");
        assert_eq!(json["category"], "laptops");
        assert_eq!(json["description"], "A test");
        assert!(json.get("image").is_none());
    }

    #[test]
    fn test_products_response_serialization() {
        let resp = ProductsResponse {
            products: vec![],
            total: 0,
        };
        let json = serde_json::to_value(&resp).unwrap();
        assert_eq!(json["total"], 0);
        assert_eq!(json["products"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn test_list_products_empty() {
        let app = Router::new().route("/api/products", get(list_products));
        let req = Request::builder()
            .uri("/api/products")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let total = json["total"].as_u64().unwrap();
        let products = json["products"].as_array().unwrap();
        assert_eq!(total as usize, products.len());
    }

    #[tokio::test]
    async fn test_get_product_not_found() {
        let app = app();
        let req = Request::builder()
            .uri("/api/products/999")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    async fn get_json(app: Router, uri: &str) -> serde_json::Value {
        let req = Request::builder()
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    #[tokio::test]
    async fn test_total_counts_matches_before_pagination() {
        let json = get_json(app(), "/api/products?limit=1").await;
        let products = json["products"].as_array().unwrap();
        assert_eq!(products.len(), 1);
        assert_eq!(json["total"], 2);
    }

    #[tokio::test]
    async fn test_skip_pagination() {
        let json = get_json(app(), "/api/products?limit=1&skip=1").await;
        let products = json["products"].as_array().unwrap();
        assert_eq!(products.len(), 1);
        assert_eq!(products[0]["id"], 2);
        assert_eq!(json["total"], 2);
    }

    #[tokio::test]
    async fn test_invalid_limit_and_skip_do_not_fail() {
        for uri in [
            "/api/products?limit=abc",
            "/api/products?limit=-5",
            "/api/products?skip=-1",
            "/api/products?limit=999999",
            "/api/products?limit=",
        ] {
            let json = get_json(app(), uri).await;
            let products = json["products"].as_array().unwrap();
            assert!(products.len() <= 2, "unexpected product count for {}", uri);
            assert_eq!(json["total"], 2, "wrong total for {}", uri);
        }
    }

    #[tokio::test]
    async fn test_search_matches_localized_titles() {
        // "Portable" only appears in the French title of product 1
        let json = get_json(app(), "/api/products?search=PORTABLE").await;
        let products = json["products"].as_array().unwrap();
        assert_eq!(products.len(), 1);
        assert_eq!(products[0]["id"], 1);
        assert_eq!(json["total"], 1);
    }

    #[test]
    fn test_search_matches_without_index() {
        let product = test_product();
        assert!(search_matches(None, &product, "test laptop"));
        assert!(search_matches(None, &product, "لابتوب"));
        assert!(search_matches(None, &product, "ordinateur portable"));
        assert!(!search_matches(None, &product, "nope"));
    }

    // --- PRICE HISTORY TESTS ---

    #[test]
    fn test_price_history_is_deterministic_and_anchored() {
        let product = test_product();
        let today = chrono::NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        let a = price_history_for(&product, today);
        let b = price_history_for(&product, today);
        assert_eq!(a.len(), PRICE_HISTORY_DAYS);
        assert_eq!(a.len(), b.len());
        for (pa, pb) in a.iter().zip(b.iter()) {
            assert_eq!(pa.date, pb.date);
            assert!((pa.price - pb.price).abs() < f64::EPSILON);
        }
        // Last point is the current price.
        assert_eq!(a.last().unwrap().price, 999.0);
        // Every point stays within the volatility band and is cent-rounded.
        for p in &a {
            assert!(p.price >= 999.0 * (1.0 - PRICE_HISTORY_VOLATILITY) - 0.005);
            assert!(p.price <= 999.0 * (1.0 + PRICE_HISTORY_VOLATILITY) + 0.005);
            let cents = p.price * 100.0;
            assert!((cents - cents.round()).abs() < 1e-6, "not cent-rounded: {}", p.price);
        }
    }

    #[tokio::test]
    async fn test_price_history_endpoint() {
        let json = get_json(app(), "/api/products/1/price-history").await;
        assert_eq!(json["product_id"], 1);
        assert_eq!(json["currency"], "USD");
        assert_eq!(json["current"], 999.0);
        let points = json["points"].as_array().unwrap();
        assert_eq!(points.len(), PRICE_HISTORY_DAYS);
        assert!(points[0]["date"].as_str().unwrap().contains('-'));
        // lowest_30d is the minimum of the series.
        let lowest = points
            .iter()
            .map(|p| p["price"].as_f64().unwrap())
            .fold(f64::INFINITY, f64::min);
        assert_eq!(json["lowest_30d"], serde_json::json!(lowest));
    }

    #[tokio::test]
    async fn test_price_history_unknown_product_404() {
        let app = app();
        let req = Request::builder()
            .uri("/api/products/999/price-history")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }
}
