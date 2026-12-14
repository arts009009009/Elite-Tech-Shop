import blazefire from "blazefire/plugin";
import type { NextConfig } from "next";
import path from "node:path";

// React's development build reconstructs component stacks with eval(); serving
// this CSP without 'unsafe-eval' in dev makes the browser refuse it. Production
// keeps the strict policy.
const scriptSrc =
  process.env.NODE_ENV === "production"
    ? "'self' 'unsafe-inline'"
    : "'self' 'unsafe-inline' 'unsafe-eval'";

// connect-src must list every backend the browser talks to. Build it from the
// environment so a deployed origin isn't silently broken by hard-coded
// localhost origins (the local dev values remain the defaults).
// NOTE: 'unsafe-inline' is kept in script-src/style-src deliberately —
// removing it is a much larger, cross-cutting change.
const backendOrigins = [
  process.env.JAVA_BACKEND_URL || process.env.NEXT_PUBLIC_JAVA_BACKEND_URL || "http://localhost:3001",
  process.env.RUST_BACKEND_URL || process.env.NEXT_PUBLIC_RUST_BACKEND_URL || "http://localhost:3002",
  process.env.GO_BACKEND_URL || process.env.NEXT_PUBLIC_GO_BACKEND_URL || "http://localhost:3003",
  process.env.ZIG_BACKEND_URL || process.env.NEXT_PUBLIC_ZIG_BACKEND_URL || "http://localhost:8090",
];
const connectSrc = [`'self'`, ...new Set(backendOrigins)].join(" ");

const nextConfig: NextConfig = {
  turbopack: {
    // Workspace root: the "Source Code" directory that holds the lockfile.
    // Must be an absolute path — a relative value triggers a Turbopack warning.
    root: path.resolve(__dirname, ".."),
  },

  reactCompiler: true,

  agentRules: true,

  images: {
    deviceSizes: [640, 768, 1024, 1280, 1536],
    formats: ["image/avif", "image/webp"],
    dangerouslyAllowLocalIP: false,
    maximumRedirects: 3,
    minimumCacheTTL: 14400,
    maximumResponseBody: 8 * 1024 * 1024,
    maximumDiskCacheSize: 256 * 1024 * 1024,
    remotePatterns: [
      { protocol: "https", hostname: "images.ctfassets.net" },
      { protocol: "https", hostname: "assets.contentful.com" },
      { protocol: "https", hostname: "*.contentful.com" },
    ],
  },

  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
      allowedOrigins: [],
    },

    turbopackMemoryEviction: "auto",

    turbopackFileSystemCacheForDev: true,
    turbopackFileSystemCacheForBuild: true,

    turbopackRustReactCompiler: true,

    turbopackRemoveUnusedImports: false,
    turbopackRemoveUnusedExports: false,
    turbopackInferModuleSideEffects: true,
    turbopackScopeHoisting: true,
  },

  async rewrites() {
    return [
      {
        source: "/api/calc/:path*",
        destination: "http://127.0.0.1:8084/api/calc/:path*",
      },
      {
        source: "/api/products/:path*",
        destination: "http://localhost:3002/api/products/:path*",
      },
      {
        source: "/api/products",
        destination: "http://localhost:3002/api/products",
      },
      {
        source: "/api/categories",
        destination: "http://localhost:3002/api/categories",
      },
      {
        source: "/api/health",
        destination: "http://localhost:3002/api/health",
      },
      {
        source: "/api/auth/:path*",
        destination: "http://localhost:3001/api/auth/:path*",
      },
      {
        source: "/api/cart/:path*",
        destination: "http://localhost:3003/api/cart/:path*",
      },
      {
        source: "/api/cart",
        destination: "http://localhost:3003/api/cart",
      },
      {
        source: "/api/wishlist/:path*",
        destination: "http://localhost:3003/api/wishlist/:path*",
      },
      {
        source: "/api/wishlist",
        destination: "http://localhost:3003/api/wishlist",
      },
      {
        source: "/api/orders/:path*",
        destination: "http://localhost:3003/api/orders/:path*",
      },
      {
        source: "/api/orders",
        destination: "http://localhost:3003/api/orders",
      },
      {
        source: "/api/reviews",
        destination: "http://localhost:3003/api/reviews",
      },
      {
        source: "/api/questions/:path*",
        destination: "http://localhost:3003/api/questions/:path*",
      },
      {
        source: "/api/questions",
        destination: "http://localhost:3003/api/questions",
      },
      {
        source: "/api/rewards/redeem",
        destination: "http://localhost:3003/api/rewards/redeem",
      },
      {
        source: "/api/rewards",
        destination: "http://localhost:3003/api/rewards",
      },
      {
        source: "/api/discounts/:path*",
        destination: "http://localhost:3003/api/discounts/:path*",
      },
      {
        source: "/api/admin/:path*",
        destination: "http://localhost:3003/api/admin/:path*",
      },
      {
        source: "/api/admin",
        destination: "http://localhost:3003/api/admin",
      },
      {
        source: "/api/inventory",
        destination: "http://localhost:3003/api/inventory",
      },
      {
        source: "/api/analytics/:path*",
        destination: "http://localhost:3003/api/analytics/:path*",
      },
      {
        source: "/api/analytics",
        destination: "http://localhost:3003/api/analytics",
      },
      {
        source: "/api/recommendations",
        destination: "http://localhost:3003/api/recommendations",
      },
      {
        source: "/api/activity",
        destination: "http://localhost:3003/api/activity",
      },
      {
        source: "/api/profile/password",
        destination: "http://localhost:3003/api/profile/password",
      },
      {
        source: "/api/profile",
        destination: "http://localhost:3003/api/profile",
      },
      {
        source: "/api/zig/:path*",
        destination: "http://localhost:8090/api/v1/:path*",
      },
      {
        source: "/api/zig",
        destination: "http://localhost:8090/api/v1",
      },
    ];
  },

  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-XSS-Protection", value: "1; mode=block" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
          { key: "Content-Security-Policy", value: `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' https://fonts.gstatic.com; connect-src ${connectSrc}; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self';` },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
          { key: "Expect-CT", value: "max-age=86400, enforce" },
        ],
      },
      {
        source: "/api/products/:path*",
        headers: [
          { key: "Cache-Control", value: "public, s-maxage=60, stale-while-revalidate=300" },
        ],
      },
      {
        source: "/api/products",
        headers: [
          { key: "Cache-Control", value: "public, s-maxage=60, stale-while-revalidate=300" },
        ],
      },
      {
        source: "/api/categories",
        headers: [
          { key: "Cache-Control", value: "public, s-maxage=120, stale-while-revalidate=600" },
        ],
      },
      {
        source: "/api/recommendations",
        headers: [
          { key: "Cache-Control", value: "public, s-maxage=300, stale-while-revalidate=600" },
        ],
      },
      {
        source: "/api/health",
        headers: [
          { key: "Cache-Control", value: "public, s-maxage=10, stale-while-revalidate=30" },
        ],
      },
    ];
  },
};

export default blazefire(nextConfig);
