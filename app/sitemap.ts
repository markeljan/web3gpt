import type { MetadataRoute } from "next"
import { APP_URL } from "@/lib/config"

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      changeFrequency: "monthly",
      lastModified: new Date(),
      priority: 1,
      url: APP_URL,
    },
    {
      changeFrequency: "monthly",
      lastModified: new Date(),
      priority: 0.5,
      url: `${APP_URL}/about`,
    },
    {
      changeFrequency: "monthly",
      lastModified: new Date(),
      priority: 0.8,
      url: `${APP_URL}/connect`,
    },
    {
      changeFrequency: "daily",
      lastModified: new Date(),
      priority: 0.6,
      url: `${APP_URL}/contracts`,
    },
    {
      changeFrequency: "monthly",
      lastModified: new Date(),
      priority: 0.5,
      url: `${APP_URL}/publish-agent`,
    },
    {
      changeFrequency: "yearly",
      lastModified: new Date(),
      priority: 0.4,
      url: `${APP_URL}/contact`,
    },
    {
      changeFrequency: "yearly",
      lastModified: new Date(),
      priority: 0.3,
      url: `${APP_URL}/privacy`,
    },
    {
      changeFrequency: "yearly",
      lastModified: new Date(),
      priority: 0.3,
      url: `${APP_URL}/terms`,
    },
  ]
}
