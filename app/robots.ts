import type { MetadataRoute } from "next"
import { APP_URL } from "@/lib/config"

// Google renders pages with their scripts and styles, so `/_next/` must stay
// crawlable: blocking it left Googlebot with unstyled, script-less pages. Google
// ignores the `Host` directive and Search Console flags it, so none is sent.
// `/api/og` stays open for the preview images of shared chats; it is the longer,
// more specific rule, so it wins over `/api/`.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      allow: ["/", "/api/og"],
      disallow: ["/api/", "/chat/"],
      userAgent: "*",
    },
    sitemap: `${APP_URL}/sitemap.xml`,
  }
}
