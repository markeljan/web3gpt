import { afterEach, describe, expect, test } from "bun:test"
import { buildPostHogPageviewUrl, DEFAULT_POSTHOG_HOST, getPostHogConfig } from "@/lib/posthog"

const originalKey = process.env.NEXT_PUBLIC_POSTHOG_KEY
const originalHost = process.env.NEXT_PUBLIC_POSTHOG_HOST

afterEach(() => {
  if (originalKey === undefined) {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY
  } else {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = originalKey
  }

  if (originalHost === undefined) {
    delete process.env.NEXT_PUBLIC_POSTHOG_HOST
  } else {
    process.env.NEXT_PUBLIC_POSTHOG_HOST = originalHost
  }
})

describe("PostHog analytics configuration", () => {
  test("returns null when NEXT_PUBLIC_POSTHOG_KEY is unset", () => {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY
    delete process.env.NEXT_PUBLIC_POSTHOG_HOST

    expect(getPostHogConfig()).toBeNull()
  })

  test("returns null when NEXT_PUBLIC_POSTHOG_KEY is empty or whitespace", () => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = ""
    expect(getPostHogConfig()).toBeNull()

    process.env.NEXT_PUBLIC_POSTHOG_KEY = "   \t\n  "
    expect(getPostHogConfig()).toBeNull()

    expect(getPostHogConfig({ host: "https://eu.i.posthog.com", key: "   " })).toBeNull()
  })

  test("uses default US host when NEXT_PUBLIC_POSTHOG_HOST is unset or blank", () => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "  phc_test_key_123  "
    delete process.env.NEXT_PUBLIC_POSTHOG_HOST

    const config = getPostHogConfig()
    expect(config).not.toBeNull()
    expect(config?.key).toBe("phc_test_key_123")
    expect(config?.options.api_host).toBe(DEFAULT_POSTHOG_HOST)
    expect(config?.options.api_host).toBe("https://us.i.posthog.com")

    process.env.NEXT_PUBLIC_POSTHOG_HOST = "   "
    expect(getPostHogConfig()?.options.api_host).toBe(DEFAULT_POSTHOG_HOST)
  })

  test("trims and applies custom NEXT_PUBLIC_POSTHOG_HOST", () => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_eu_key"
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "  https://eu.i.posthog.com  "

    const config = getPostHogConfig()
    expect(config?.key).toBe("phc_eu_key")
    expect(config?.options.api_host).toBe("https://eu.i.posthog.com")
  })

  test("enforces privacy-first cookieless options", () => {
    const config = getPostHogConfig({ key: "phc_privacy_check" })
    expect(config).not.toBeNull()
    expect(config?.options).toEqual({
      api_host: DEFAULT_POSTHOG_HOST,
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
    })
  })
})

describe("buildPostHogPageviewUrl", () => {
  test("builds clean URLs for paths without query params", () => {
    expect(buildPostHogPageviewUrl("https://w3gpt.ai", "/")).toBe("https://w3gpt.ai/")
    expect(buildPostHogPageviewUrl("https://w3gpt.ai", "/contracts", "")).toBe("https://w3gpt.ai/contracts")
  })

  test("keeps non-sensitive query params and strips sensitive ones case-insensitively", () => {
    const params = new URLSearchParams(
      "a=agent_web3gpt&chain=10143&code=oauth_secret&STATE=abc&chatId=secret_chat&Token=xyz&email=a@b.com&utm_source=deltav"
    )
    expect(buildPostHogPageviewUrl("https://w3gpt.ai", "/contracts", params)).toBe(
      "https://w3gpt.ai/contracts?a=agent_web3gpt&chain=10143&utm_source=deltav"
    )
  })

  test("does not allow protocol-relative paths to override origin", () => {
    const result = new URL(buildPostHogPageviewUrl("https://w3gpt.ai", "//evil.example/phish"))
    expect(result.origin).toBe("https://w3gpt.ai")
  })
})
