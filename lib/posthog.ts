import type { PostHogConfig } from "posthog-js"

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com"

const SENSITIVE_QUERY_PARAMS = new Set([
  "access_token",
  "api_key",
  "apikey",
  "auth",
  "chatid",
  "code",
  "consent",
  "status",
  "deploy",
  "verify",
  "email",
  "id_token",
  "key",
  "password",
  "refresh_token",
  "secret",
  "session",
  "sig",
  "signature",
  "state",
  "token",
])

export type PostHogEnv = {
  host?: string
  key?: string
}

export type PostHogInitOptions = {
  api_host: string
  autocapture: false
  capture_dead_clicks: false
  capture_exceptions: false
  capture_heatmaps: false
  capture_pageleave: true
  capture_pageview: false
  disable_external_dependency_loading: true
  disable_session_recording: true
  disable_surveys: true
  persistence: "memory"
  person_profiles: "identified_only"
  rageclick: false
  respect_dnt: true
}

export type PostHogResolvedConfig = {
  key: string
  options: PostHogInitOptions
}

export function getPostHogConfig(env?: PostHogEnv): PostHogResolvedConfig | null {
  const rawKey = env === undefined ? process.env.NEXT_PUBLIC_POSTHOG_KEY : env.key
  const key = rawKey?.trim()
  if (!key) {
    return null
  }

  const rawHost = env === undefined ? process.env.NEXT_PUBLIC_POSTHOG_HOST : env.host
  const apiHost = rawHost?.trim() || DEFAULT_POSTHOG_HOST

  const options = {
    api_host: apiHost,
    autocapture: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_heatmaps: false,
    capture_pageleave: true,
    capture_pageview: false,
    disable_external_dependency_loading: true,
    disable_session_recording: true,
    disable_surveys: true,
    persistence: "memory",
    person_profiles: "identified_only",
    rageclick: false,
    respect_dnt: true,
  } satisfies PostHogInitOptions & Partial<PostHogConfig>

  return { key, options }
}

export function buildPostHogPageviewUrl(
  origin: string,
  pathname: string,
  searchParams?: URLSearchParams | string | null
): string {
  const url = new URL(origin)
  url.pathname = pathname

  const params = typeof searchParams === "string" ? new URLSearchParams(searchParams) : searchParams
  if (params) {
    for (const [key, value] of params.entries()) {
      if (!SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        url.searchParams.append(key, value)
      }
    }
  }

  return url.toString()
}
