"use client"

import { Analytics } from "@vercel/analytics/react"
import { usePathname } from "next/navigation"
import { PostHogProvider } from "@/components/providers/posthog-provider"

export function SiteAnalytics() {
  const pathname = usePathname()
  if (pathname === "/connect" || pathname.startsWith("/connect/")) {
    return null
  }
  return (
    <>
      <Analytics beforeSend={(event) => (new URL(event.url).pathname.startsWith("/connect") ? null : event)} />
      <PostHogProvider />
    </>
  )
}
