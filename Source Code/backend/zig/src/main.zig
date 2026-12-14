const std = @import("std");
const net = std.net;

// ============================================================================
// zig-platform - Elite Tech Shop platform services (Zig backend)
// Provides: tracing, chaos engineering, SSE inventory, abandoned carts,
// bundles, gift cards, rate limiting / circuit breakers, feature flags,
// A/B testing, OAuth2 + MFA, WebRTC signaling.
// ============================================================================

const LISTEN_ADDR = "0.0.0.0:8090";
const API_PREFIX = "/api/v1";

var gpa = std.heap.GeneralPurposeAllocator(.{}){};
var allocator = gpa.allocator();

// ---------------------------------------------------------------------------
// Shared in-memory stores (MVP; production should back these with Postgres/Redis)
// ---------------------------------------------------------------------------

const SpanValue = struct {
    trace_id: []const u8,
    span_id: []const u8,
    parent_id: ?[]const u8,
    service_name: []const u8,
    operation_name: []const u8,
    end_ns: u64,
    status: []const u8,
};

const ChaosRule = struct {
    service: []const u8,
    fault_type: []const u8,
    enabled: bool,
    rate: f64,
    latency_ms: u64,
};

const InventoryItem = struct {
    sku: []const u8,
    name: []const u8,
    stock: u64,
    price_cents: u64,
    currency: []const u8,
};

const AbandonedCart = struct {
    cart_id: []const u8,
    user_id: ?[]const u8,
    items_json: []const u8,
    total_cents: u64,
    created_at: u64,
    recovered: bool,
};

const Bundle = struct {
    id: []const u8,
    name: []const u8,
    skus: [][]const u8,
    bundle_price_cents: u64,
};

const GiftCard = struct {
    code: []const u8,
    balance_cents: u64,
    currency: []const u8,
    active: bool,
};

const FeatureFlag = struct {
    key: []const u8,
    enabled: bool,
    rollout: f64,
};

const CircuitState = enum { closed, open, half_open };

const CircuitBreaker = struct {
    service: []const u8,
    state: CircuitState,
    failures: u64,
    threshold: u64,
    opened_at_ns: u64 = 0,
};

const RateLimitEntry = struct {
    key: []const u8,
    count: u64,
    window_start: u64,
};

var spans: std.StringHashMap(SpanValue) = undefined;
var chaos_rules: std.StringHashMap(ChaosRule) = undefined;
var inventory: std.StringHashMap(InventoryItem) = undefined;
var abandoned_carts: std.StringHashMap(AbandonedCart) = undefined;
var bundles: std.StringHashMap(Bundle) = undefined;
var gift_cards: std.StringHashMap(GiftCard) = undefined;
var flags: std.StringHashMap(FeatureFlag) = undefined;
var circuit_breakers: std.StringHashMap(CircuitBreaker) = undefined;
var rate_limits: std.StringHashMap(RateLimitEntry) = undefined;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn nowNs() u64 {
    return @as(u64, @intCast(std.time.timestamp())) * 1_000_000_000;
}

var prng = std.rand.DefaultPrng.init(std.time.timestamp(std.time.Clock).nanoseconds);
fn randU64() u64 {
    return prng.random().next();
}

fn randomId(al: std.mem.Allocator, len: usize) ![]const u8 {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    const id_buf = try al.alloc(u8, len + 1);
    var i: usize = 0;
    while (i < len) : (i += 1) {
        id_buf[i] = chars[randU64() % chars.len];
    }
    id_buf[len] = 0;
    return id_buf;
}

fn statusReason(code: u16) []const u8 {
    return switch (code) {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        else => "OK",
    };
}

fn writeJson(stream: std.net.Stream, status_code: u16, body: []const u8) !void {
    var header_buf: [512]u8 = undefined;
    const header = try std.fmt.bufPrint(&header_buf, "HTTP/1.1 {d} {s}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Authorization\r\nConnection: close\r\nContent-Length: {d}\r\n\r\n", .{ status_code, statusReason(status_code), body.len });
    try stream.writeAll(header);
    try stream.writeAll(body);
}

fn heapDupe(s: []const u8) []const u8 {
    if (s.len == 0) return "";
    return allocator.dupe(u8, s) catch "";
}

// Minimal JSON field extractor: finds "field":"value".
// Returns a slice into haystack; heapDupe it before storing beyond the request.
fn extractJsonField(haystack: []const u8, field: []const u8) []const u8 {
    var needle_buf: [128]u8 = undefined;
    if (field.len + 3 > needle_buf.len) return "";
    const needle = std.fmt.bufPrint(&needle_buf, "\"{s}\":\"", .{field}) catch return "";
    const idx = std.mem.indexOf(u8, haystack, needle) orelse return "";
    const start = idx + needle.len;
    var end = start;
    while (end < haystack.len and haystack[end] != '"') : (end += 1) {}
    return haystack[start..end];
}

fn stringHash(input: []const u8) u64 {
    var h: u64 = 1469598103934665603;
    for (input) |b| {
        h = h * 1099511628211;
        h = h + @as(u64, @intCast(b));
    }
    return h;
}

// ---------------------------------------------------------------------------
// Chaos engineering helper
// ---------------------------------------------------------------------------

fn chaosShouldInject(service: []const u8) bool {
    const rule = chaos_rules.get(service);
    if (rule) |r| {
        if (r.enabled) {
            return (randU64() % 1000) < @as(u64, @intFromFloat(r.rate * 1000.0));
        }
    }
    return false;
}

fn chaosApply(service: []const u8) !void {
    const rule = chaos_rules.get(service);
    if (rule) |r| {
        if (r.enabled and std.mem.eql(u8, r.fault_type, "latency")) {
            std.time.sleep(std.time.nsToDuration(r.latency_ms * 1_000_000));
        }
    }
}

// Per-client-IP request budget: sliding fixed window of one minute. Keys are
// heap-duped because they come from the per-request stack. Fail open on OOM.
const RateLimitPerMinute = 120;

fn checkRateLimit(key: []const u8) bool {
    const now = nowNs() / 1_000_000_000;
    if (rate_limits.getEntry(key)) |entry| {
        const e = entry.value_ptr;
        if (now - e.window_start >= 60) {
            e.count = 1;
            e.window_start = now;
            return true;
        }
        if (e.count >= RateLimitPerMinute) return false;
        e.count += 1;
        return true;
    }
    const owned = allocator.dupe(u8, key) catch return true;
    rate_limits.put(owned, .{ .key = owned, .count = 1, .window_start = now }) catch {};
    return true;
}

// --- Circuit breaker ---

const breakerFailureThreshold = 5;
const breakerCooldownNs = 30 * std.time.ns_per_s;

/// Records a request outcome for a service's breaker. On failure after the
/// threshold the breaker opens; a failed probe while open re-arms the
/// cooldown; success resets to closed.
fn recordRequestOutcome(service: []const u8, ok: bool) void {
    const gop = circuit_breakers.getOrPut(service) catch return;
    if (!gop.found_existing) {
        gop.value_ptr.* = .{
            .service = service,
            .state = .closed,
            .failures = 0,
            .threshold = breakerFailureThreshold,
            .opened_at_ns = 0,
        };
    }
    const cb = gop.value_ptr;
    if (ok) {
        cb.failures = 0;
        cb.state = .closed;
        return;
    }
    cb.failures += 1;
    if (cb.state == .open) {
        cb.opened_at_ns = nowNs();
        return;
    }
    if (cb.failures >= cb.threshold) {
        cb.state = .open;
        cb.opened_at_ns = nowNs();
    }
}

/// A request is allowed while the breaker is closed. An open breaker allows a
/// single half-open probe after the cooldown; the next outcome settles it.
fn circuitBreakerAllow(service: []const u8) bool {
    const cb = circuit_breakers.get(service) orelse return true;
    switch (cb.state) {
        .closed => return true,
        .open, .half_open => {
            return nowNs() - cb.opened_at_ns >= breakerCooldownNs;
        },
    }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

fn handleRoot(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"service\":\"zig-platform\",\"version\":\"0.1.0\",\"routes\":[\"/api/v1/trace\",\"/api/v1/chaos/toggle\",\"/api/v1/inventory/stream\",\"/api/v1/abandoned-carts\",\"/api/v1/bundles\",\"/api/v1/gift-cards\",\"/api/v1/rate-limit\",\"/api/v1/circuit-breakers\",\"/api/v1/flags\",\"/api/v1/abtest\",\"/api/v1/oauth/authorize\",\"/api/v1/oauth/token\",\"/api/v1/mfa/setup\",\"/api/v1/mfa/verify\",\"/api/v1/webrtc/signal\",\"/api/v1/webrtc/candidates\"]}");
}

fn handleTraceList(stream: std.net.Stream) !void {
    var out = std.ArrayList(u8).init(allocator);
    defer out.deinit();
    try out.appendSlice("{\"spans\":[");
    var it = spans.iterator();
    var first = true;
    var count: usize = 0;
    while (it.next()) |entry| {
        if (count >= 50) break;
        count += 1;
        if (!first) try out.appendSlice(",");
        first = false;
        var buf: [512]u8 = undefined;
        const s = try std.fmt.bufPrint(&buf, "{{\"trace_id\":\"{s}\",\"span_id\":\"{s}\",\"service_name\":\"{s}\",\"operation_name\":\"{s}\",\"end_ns\":{d},\"status\":\"{s}\"}}", .{
            entry.value_ptr.trace_id,
            entry.value_ptr.span_id,
            entry.value_ptr.service_name,
            entry.value_ptr.operation_name,
            entry.value_ptr.end_ns,
            entry.value_ptr.status,
        });
        try out.appendSlice(s);
    }
    try out.appendSlice("]}");
    try writeJson(stream, 200, out.items);
}

fn handleTraceIngest(stream: std.net.Stream, body: []const u8) !void {
    const tid = extractJsonField(body, "trace_id");
    if (tid.len == 0) {
        try writeJson(stream, 400, "{\"error\":\"trace_id required\"}");
        return;
    }
    const s = SpanValue{
        .trace_id = heapDupe(tid),
        .span_id = heapDupe(extractJsonField(body, "span_id")),
        .parent_id = null,
        .service_name = heapDupe(extractJsonField(body, "service_name")),
        .operation_name = heapDupe(extractJsonField(body, "operation_name")),
        .end_ns = nowNs(),
        .status = "ok",
    };
    if (spans.fetchPut(s.trace_id, s) catch null) |kv| {
        // Overwrite: free the previous key and its heap-duped value fields.
        allocator.free(kv.key);
        allocator.free(kv.value.trace_id);
        allocator.free(kv.value.span_id);
        allocator.free(kv.value.service_name);
        allocator.free(kv.value.operation_name);
    }
    try writeJson(stream, 200, "{\"status\":\"ingested\"}");
}

fn handleChaosList(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"rules\":[]}");
}

fn handleChaosToggle(stream: std.net.Stream, body: []const u8) !void {
    const service = heapDupe(extractJsonField(body, "service"));
    const fault_type = heapDupe(extractJsonField(body, "fault_type"));
    const enabled_str = extractJsonField(body, "enabled");
    const enabled = enabled_str.len >= 4 and std.mem.eql(u8, enabled_str, "true");
    if (service.len == 0 or fault_type.len == 0) {
        if (service.len > 0) allocator.free(service);
        if (fault_type.len > 0) allocator.free(fault_type);
        try writeJson(stream, 400, "{\"error\":\"service and fault_type required\"}");
        return;
    }
    const rule = ChaosRule{
        .service = service,
        .fault_type = fault_type,
        .enabled = enabled,
        .rate = 0.1,
        .latency_ms = 200,
    };
    if (chaos_rules.fetchPut(service, rule) catch null) |kv| {
        allocator.free(kv.key);
        allocator.free(kv.value.service);
        allocator.free(kv.value.fault_type);
    }
    try writeJson(stream, 200, "{\"status\":\"ok\"}");
}

fn handleInventorySse(stream: std.net.Stream) !void {
    try stream.writeAll("HTTP/1.1 200 OK\r\n");
    try stream.writeAll("Content-Type: text/event-stream\r\n");
    try stream.writeAll("Cache-Control: no-cache\r\n");
    try stream.writeAll("Connection: close\r\n\r\n");
    const payload = "data: {\"sku\":\"DEMO-001\",\"stock\":42,\"ts\":";
    try stream.writeAll(payload);
    var ts_buf: [20]u8 = undefined;
    ts_buf[0] = 0;
    const ts_str = try std.fmt.bufPrint(&ts_buf, "{d}", .{nowNs()});
    try stream.writeAll(ts_str);
    try stream.writeAll("}\n\n");
}

fn handleAbandonedCarts(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"carts\":[]}");
}

fn handleRecoverCart(stream: std.net.Stream, body: []const u8) !void {
    const cart_id = extractJsonField(body, "cart_id");
    if (cart_id.len == 0) {
        try writeJson(stream, 400, "{\"error\":\"cart_id required\"}");
        return;
    }
    const cart = abandoned_carts.get(cart_id);
    if (cart) |c| {
        const updated = .{
            .cart_id = c.cart_id,
            .user_id = c.user_id,
            .items_json = c.items_json,
            .total_cents = c.total_cents,
            .created_at = c.created_at,
            .recovered = true,
        };
        abandoned_carts.put(cart_id, updated) catch {};
        try writeJson(stream, 200, "{\"status\":\"recovered\"}");
        return;
    }
    try writeJson(stream, 404, "{\"error\":\"cart not found\"}");
}

fn handleBundles(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"bundles\":[]}");
}

fn handleGiftCards(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"cards\":[]}");
}

fn handleGiftCardValidate(stream: std.net.Stream, body: []const u8) !void {
    const code = extractJsonField(body, "code");
    if (code.len == 0) {
        try writeJson(stream, 400, "{\"error\":\"code required\"}");
        return;
    }
    const card = gift_cards.get(code);
    if (card) |c| {
        if (c.active) {
            try writeJson(stream, 200, "{\"valid\":true,\"balance_cents\":42}");
            return;
        }
    }
    try writeJson(stream, 200, "{\"valid\":false}");
}

fn handleRateLimit(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"limits\":[]}");
}

fn handleCircuitBreakers(stream: std.net.Stream) !void {
    var out = std.ArrayList(u8).init(allocator);
    defer out.deinit();
    try out.appendSlice("{\"breakers\":[");
    var it = circuit_breakers.iterator();
    var first = true;
    while (it.next()) |entry| {
        if (!first) try out.appendSlice(",");
        first = false;
        var buf: [256]u8 = undefined;
        const s = try std.fmt.bufPrint(&buf, "{{\"service\":\"{s}\",\"state\":\"{s}\",\"failures\":{d},\"threshold\":{d}}}", .{
            entry.key_ptr.*,
            @tagName(entry.value_ptr.state),
            entry.value_ptr.failures,
            entry.value_ptr.threshold,
        });
        try out.appendSlice(s);
    }
    try out.appendSlice("]}");
    try writeJson(stream, 200, out.items);
}

fn handleFlags(stream: std.net.Stream) !void {
    var out = std.ArrayList(u8).init(allocator);
    defer out.deinit();
    try out.appendSlice("{\"flags\":[");
    var it = flags.iterator();
    var first = true;
    while (it.next()) |entry| {
        if (!first) try out.appendSlice(",");
        first = false;
        var buf: [256]u8 = undefined;
        const s = try std.fmt.bufPrint(&buf, "{{\"key\":\"{s}\",\"enabled\":{},\"rollout\":{d}}}", .{
            entry.key_ptr.*,
            entry.value_ptr.enabled,
            entry.value_ptr.rollout,
        });
        try out.appendSlice(s);
    }
    try out.appendSlice("]}");
    try writeJson(stream, 200, out.items);
}

// POST /flags {key, enabled, rollout} creates or updates a feature flag.
fn handleFlagSet(stream: std.net.Stream, body: []const u8) !void {
    const key = extractJsonField(body, "key");
    if (key.len == 0) {
        try writeJson(stream, 400, "{\"error\":\"key required\"}");
        return;
    }
    const enabled = std.mem.eql(u8, extractJsonField(body, "enabled"), "true");
    const rollout = std.fmt.parseFloat(f64, extractJsonField(body, "rollout")) catch 0.0;

    const owned = heapDupe(key);
    const flag = FeatureFlag{ .key = owned, .enabled = enabled, .rollout = rollout };
    if (flags.fetchPut(owned, flag) catch null) |kv| {
        allocator.free(kv.key);
    }
    try writeJson(stream, 200, "{\"status\":\"ok\"}");
}

fn handleFlagCheck(stream: std.net.Stream, body: []const u8) !void {
    const key = extractJsonField(body, "key");
    const user = extractJsonField(body, "user_id");
    if (key.len == 0) {
        try writeJson(stream, 400, "{\"error\":\"key required\"}");
        return;
    }
    var enabled: bool = false;
    const flag = flags.get(key);
    if (flag) |f| {
        enabled = f.enabled;
        if (!enabled and f.rollout > 0) {
            const h = stringHash(user);
            enabled = (h % 10000) < @as(u64, @intFromFloat(f.rollout * 100.0));
        }
    }
    // extractJsonField only matches up to the next '"', so key cannot contain
    // double quotes and is safe to embed directly.
    const flag_body = try std.fmt.allocPrint(allocator, "{{\"key\":\"{s}\",\"enabled\":{}}}", .{ key, enabled });
    defer allocator.free(flag_body);
    try writeJson(stream, 200, flag_body);
}

fn handleAbTest(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"experiments\":[]}");
}

fn handleOAuthAuthorize(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"authorize_url\":\"/auth/oauth/callback\"}");
}

fn handleOAuthToken(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"access_token\":\"demo_token\",\"token_type\":\"Bearer\"}");
}

fn handleMfaSetup(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"secret\":\"JBSWY3DPEHPK3PXP\",\"qr_url\":\"otpauth://totp/EliteShop:user\"}");
}

fn handleMfaVerify(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"valid\":true}");
}

fn handleWebRtcSignal(stream: std.net.Stream, body: []const u8) !void {
    const room = extractJsonField(body, "room");
    const peer_id = extractJsonField(body, "peer_id");
    if (room.len == 0 or peer_id.len == 0) {
        try writeJson(stream, 400, "{\"error\":\"room and peer_id required\"}");
        return;
    }
    try writeJson(stream, 200, "{\"status\":\"signaled\"}");
}

fn handleWebRtcCandidates(stream: std.net.Stream) !void {
    try writeJson(stream, 200, "{\"candidates\":[]}");
}

// ============================================================================
// Web dashboard (port 3004) - HTML served directly by Zig
// ============================================================================

fn handleWebRequest(stream: std.net.Stream) !void {
    const html_file = std.fs.cwd().readFileAlloc(allocator, "src/dashboard.html", 64 * 1024) catch {
        try stream.writeAll("HTTP/1.1 500 Internal Server Error\r\n");
        try stream.writeAll("Content-Type: text/plain\r\nConnection: close\r\n\r\n");
        try stream.writeAll("dashboard.html not found");
        return;
    };
    defer allocator.free(html_file);

    var len_buf: [16]u8 = undefined;
    len_buf[0] = 0;
    const len_str = try std.fmt.bufPrint(&len_buf, "{d}", .{html_file.len});
    try stream.writeAll("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\nContent-Length: ");
    try stream.writeAll(len_str);
    try stream.writeAll("\r\n\r\n");
    try stream.writeAll(html_file);
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

fn isMethod(method: []const u8, want: []const u8) bool {
    return method.len == want.len and std.mem.eql(u8, method, want);
}

fn respOptions(stream: std.net.Stream) !void {
    try stream.writeAll("HTTP/1.1 204 No Content\r\n");
    try stream.writeAll("Access-Control-Allow-Origin: *\r\n");
    try stream.writeAll("Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\n");
    try stream.writeAll("Access-Control-Allow-Headers: Content-Type, Authorization\r\nConnection: close\r\n\r\n");
}

fn stripPrefix(path: []const u8) []const u8 {
    if (path.len >= API_PREFIX.len and std.mem.eql(u8, path[0..API_PREFIX.len], API_PREFIX)) {
        return path[API_PREFIX.len..];
    }
    return path;
}

fn dispatch(stream: std.net.Stream, method: []const u8, path: []const u8, body: []const u8, client_ip: []const u8) !void {
    const rel = stripPrefix(path);

    if (isMethod(method, "OPTIONS")) {
        try respOptions(stream);
        return;
    }

    if (!checkRateLimit(client_ip)) {
        try writeJson(stream, 429, "{\"error\":\"rate limit exceeded\"}");
        return;
    }
    if (!circuitBreakerAllow("zig-platform")) {
        try writeJson(stream, 503, "{\"error\":\"circuit breaker open\"}");
        return;
    }

    if (isMethod(method, "GET")) {
        if (std.mem.eql(u8, rel, "/")) { try handleWebRequest(stream); return; }
        if (rel.len == 0) { try handleRoot(stream); return; }
        if (std.mem.eql(u8, rel, "/trace")) { try handleTraceList(stream); return; }
        if (std.mem.eql(u8, rel, "/inventory/stream")) { try handleInventorySse(stream); return; }
        if (std.mem.eql(u8, rel, "/abandoned-carts")) { try handleAbandonedCarts(stream); return; }
        if (std.mem.eql(u8, rel, "/bundles")) { try handleBundles(stream); return; }
        if (std.mem.eql(u8, rel, "/gift-cards")) { try handleGiftCards(stream); return; }
        if (std.mem.eql(u8, rel, "/rate-limit")) { try handleRateLimit(stream); return; }
        if (std.mem.eql(u8, rel, "/circuit-breakers")) { try handleCircuitBreakers(stream); return; }
        if (std.mem.eql(u8, rel, "/flags")) { try handleFlags(stream); return; }
        if (std.mem.eql(u8, rel, "/abtest")) { try handleAbTest(stream); return; }
        if (std.mem.eql(u8, rel, "/oauth/authorize")) { try handleOAuthAuthorize(stream); return; }
        if (std.mem.eql(u8, rel, "/mfa/setup")) { try handleMfaSetup(stream); return; }
        if (std.mem.eql(u8, rel, "/webrtc/signal")) { try handleWebRtcSignal(stream, body); return; }
        if (std.mem.eql(u8, rel, "/webrtc/candidates")) { try handleWebRtcCandidates(stream); return; }
        try writeJson(stream, 404, "{\"error\":\"not found\"}");
        return;
    }

    if (isMethod(method, "POST")) {
        if (std.mem.eql(u8, rel, "/trace")) { try handleTraceIngest(stream, body); return; }
        if (std.mem.eql(u8, rel, "/chaos/toggle")) { try handleChaosToggle(stream, body); return; }
        if (std.mem.eql(u8, rel, "/abandoned-carts/recover")) { try handleRecoverCart(stream, body); return; }
        if (std.mem.eql(u8, rel, "/gift-cards/validate")) { try handleGiftCardValidate(stream, body); return; }
        if (std.mem.eql(u8, rel, "/flags")) { try handleFlagSet(stream, body); return; }
        if (std.mem.eql(u8, rel, "/flags/check")) { try handleFlagCheck(stream, body); return; }
        if (std.mem.eql(u8, rel, "/oauth/token")) { try handleOAuthToken(stream); return; }
        if (std.mem.eql(u8, rel, "/mfa/verify")) { try handleMfaVerify(stream); return; }
        try writeJson(stream, 404, "{\"error\":\"not found\"}");
        return;
    }

    try writeJson(stream, 405, "{\"error\":\"method not allowed\"}");
}

const MAX_REQUEST_BYTES = 64 * 1024;

const ParsedRequest = struct {
    method: []const u8,
    path: []const u8,
    body: []const u8,
    // Single allocation owning method/path/body slices.
    raw: []u8,
};

fn headerValue(head: []const u8, name: []const u8) ?[]const u8 {
    var lines = std.mem.splitSequence(u8, head, "\r\n");
    while (lines.next()) |line| {
        if (line.len <= name.len + 1) continue;
        if (!std.ascii.startsWithIgnoreCase(line, name)) continue;
        if (line[name.len] != ':') continue;
        return std.mem.trim(u8, line[name.len + 1 ..], " \t");
    }
    return null;
}

fn parseRequest(stream: std.net.Stream) !ParsedRequest {
    const buf = try allocator.alloc(u8, MAX_REQUEST_BYTES);
    errdefer allocator.free(buf);

    // Phase 1: read until end of headers (or EOF / buffer full).
    var total: usize = 0;
    var head_end: usize = 0;
    while (total < buf.len) {
        const n = stream.read(buf[total..]) catch break;
        if (n == 0) break;
        total += n;
        if (std.mem.indexOf(u8, buf[0..total], "\r\n\r\n")) |idx| {
            head_end = idx + 4;
            break;
        }
    }
    if (total == buf.len and head_end == 0) return error.TooBig;
    if (head_end == 0) head_end = total; // EOF before terminator; be lenient

    // Phase 2: read exactly Content-Length body bytes, keeping any bytes that
    // arrived in the same segment as the headers.
    var content_length: usize = 0;
    if (headerValue(buf[0..head_end], "Content-Length")) |val| {
        content_length = std.fmt.parseInt(usize, val, 10) catch 0;
    }
    if (content_length > buf.len - head_end) return error.TooBig;
    const max_body = content_length;
    while (total - head_end < max_body) {
        const n = stream.read(buf[total..]) catch break;
        if (n == 0) break;
        total += n;
    }
    const body_end = @min(total, head_end + max_body);

    const head = buf[0..head_end];
    const sp1 = std.mem.indexOf(u8, head, " ") orelse return error.BadRequest;
    const method = head[0..sp1];
    const after_method = head[sp1 + 1 ..];
    const sp2 = std.mem.indexOf(u8, after_method, " ") orelse return error.BadRequest;
    const path = after_method[0..sp2];

    return .{
        .method = method,
        .path = path,
        .body = buf[head_end..body_end],
        .raw = buf,
    };
}

fn handleRequest(stream: std.net.Stream, client_addr: std.net.Address) !void {
    // Derive the per-IP rate-limit key from the peer address. The formatted
    // address lives in this frame, so the slice is valid for the request.
    var addr_buf: [64]u8 = undefined;
    const addr_full = std.fmt.bufPrint(&addr_buf, "{}", .{client_addr}) catch "unknown";
    const ip = if (std.mem.lastIndexOfScalar(u8, addr_full, ':')) |ci| addr_full[0..ci] else addr_full;

    const req = parseRequest(stream) catch |err| {
        const code: u16 = if (err == error.TooBig) 413 else 400;
        writeJson(stream, code, "{\"error\":\"bad request\"}") catch {};
        return;
    };
    defer allocator.free(req.raw);
    try dispatch(stream, req.method, req.path, req.body, ip);
}

// ============================================================================
// Entrypoint
// ============================================================================

pub fn main() !void {
    spans = std.StringHashMap(SpanValue).init(allocator);
    chaos_rules = std.StringHashMap(ChaosRule).init(allocator);
    inventory = std.StringHashMap(InventoryItem).init(allocator);
    abandoned_carts = std.StringHashMap(AbandonedCart).init(allocator);
    bundles = std.StringHashMap(Bundle).init(allocator);
    gift_cards = std.StringHashMap(GiftCard).init(allocator);
    flags = std.StringHashMap(FeatureFlag).init(allocator);
    circuit_breakers = std.StringHashMap(CircuitBreaker).init(allocator);
    rate_limits = std.StringHashMap(RateLimitEntry).init(allocator);

    const address = try net.Address.parseIp("0.0.0.0", 8090);
    var server = try address.listen(.{ .reuse_address = true });
    defer server.deinit();
    std.debug.print("zig-platform listening on {s} (API at /api/v1, web dashboard at /)\n", .{LISTEN_ADDR});

    while (true) {
        const connection = net.Server.accept(&server) catch |err| {
            std.debug.print("accept error: {}\n", .{err});
            continue;
        };
        const handled = handleRequest(connection.stream, connection.address);
        recordRequestOutcome("zig-platform", !isError(handled));
        handled catch |err| {
            std.debug.print("request error: {}\n", .{err});
        };
        connection.stream.close();
    }
}

fn isError(result: anyerror!void) bool {
    result catch return true;
    return false;
}

