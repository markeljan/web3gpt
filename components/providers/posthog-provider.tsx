"use client"

import { usePathname, useSearchParams } from "next/navigation"
import type { PostHog } from "posthog-js"
import { Suspense, useEffect, useMemo, useRef } from "react"
import type { PostHogResolvedConfig } from "@/lib/posthog"
import { buildPostHogPageviewUrl, getPostHogConfig } from "@/lib/posthog"

let posthogClientPromise: Promise<PostHog | null> | null = null

function getPostHogClient(config: PostHogResolvedConfig): Promise<PostHog | null> {
  if (!posthogClientPromise) {
    posthogClientPromise = import("posthog-js")
      .then(({ default: posthog }) => {
        posthog.init(config.key, config.options)
        return posthog
      })
      .catch(() => {
        posthogClientPromise = null
        return null
      })
  }

  return posthogClientPromise
}

function PostHogPageView({ config }: { config: PostHogResolvedConfig }) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const search = searchParams.toString()
  const lastCapturedUrlRef = useRef<string | null>(null)

  useEffect(() => {
    if (!pathname) {
      return
    }

    const url = buildPostHogPageviewUrl(window.location.origin, pathname, search)
    let cancelled = false

    getPostHogClient(config)
      .then((client) => {
        if (cancelled || !client || lastCapturedUrlRef.current === url) {
          return
        }
        lastCapturedUrlRef.current = url
        client.capture("$pageview", {
          $current_url: url,
        })
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
    }
  }, [config, pathname, search])

  return null
}

export function PostHogProvider() {
  const config = useMemo(() => getPostHogConfig(), [])
  if (!config) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <PostHogPageView config={config} />
    </Suspense>
  )
}
