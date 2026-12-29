import type { NextConfig } from "next"

// The agents platform's own site. The same expression is in
// lib/agent-hub/platform-site.ts (this file cannot rely on the `@/` alias);
// test/metis-site.test.ts checks that the two agree.
const PLATFORM_URL = (process.env.NEXT_PUBLIC_METIS_FUN_URL || "https://metis.fun").replace(/\/+$/u, "")

const config: NextConfig = {
  async headers() {
    return [
      ...["/connect/:path*", "/oauth/:path*"].map((source) => ({
        source,
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          // Native POST forms need an Origin for CSRF protection. A
          // no-referrer document makes browsers send "Origin: null".
          { key: "Referrer-Policy", value: source.startsWith("/connect") ? "strict-origin" : "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      })),
      {
        // This page asks a wallet to sign, so no other site may show it in a frame.
        source: "/deploy/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      {
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'self' https://app.safe.global https://*.blockscout.com;",
          },
          {
            key: "Access-Control-Allow-Origin",
            value: "*",
          },
          {
            key: "Access-Control-Allow-Methods",
            value: "GET, POST, OPTIONS",
          },
          {
            key: "Access-Control-Allow-Headers",
            value: "X-Requested-With, content-type, Authorization",
          },
        ],
        source: "/api/:path*",
      },
    ]
  },
  outputFileTracingIncludes: { "/mcp": ["./.connect/worker.cjs"], "/connect/demo": ["./.connect/worker.cjs"] },
  images: {
    remotePatterns: [
      {
        hostname: "**",
        protocol: "https",
      },
    ],
  },
  async redirects() {
    return [
      // The platform's pages used to be the /metis section of this app. They are
      // metis.fun's now; old links, query included, land on the same page there.
      // Temporary redirects, so the paths stay free to be used again.
      { destination: PLATFORM_URL, permanent: false, source: "/metis" },
      { destination: `${PLATFORM_URL}/:path*`, permanent: false, source: "/metis/:path*" },
    ]
  },
  async rewrites() {
    return [
      // Versioned paths for the public API (see "Versioning" in public/openapi.json).
      // /api/v2 is the current major version; the unversioned path is its alias.
      {
        destination: "/api/skill",
        source: "/api/v2/skill",
      },
      {
        destination: "/api/stats",
        source: "/api/v2/stats",
      },
      {
        destination: "/api/metis/stats",
        source: "/api/v2/metis/stats",
      },
      {
        destination: "/api/metis/agents",
        source: "/api/v2/metis/agents",
      },
      {
        destination: "/api/agents/:id/registration",
        source: "/api/v2/agents/:id/registration",
      },
      {
        destination: "/api/api-docs",
        source: "/api-docs",
      },
      {
        destination: "/api/farcaster",
        source: "/.well-known/farcaster.json",
      },
    ]
  },
  // Migrated from webpack config for Turbopack compatibility
  serverExternalPackages: ["pino-pretty", "lokijs", "encoding"],
  turbopack: {},
  // Keep webpack config for fallback when using --webpack flag
  webpack: (webpackConfig) => {
    webpackConfig.externals.push("pino-pretty", "lokijs", "encoding")
    // ignore metamask sdk react-native-async-storage errors
    webpackConfig.resolve.fallback = {
      ...webpackConfig.resolve.fallback,
      "@react-native-async-storage/async-storage": false,
    }
    return webpackConfig
  },
}

export default config
