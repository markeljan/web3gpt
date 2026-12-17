import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import robots from "@/app/robots"
import sitemap from "@/app/sitemap"
import { APP_URL } from "@/lib/config"

// Google applies the most specific (longest) matching rule, allow winning a tie.
function isAllowed(path: string): boolean {
  const { rules } = robots()
  const rule = Array.isArray(rules) ? rules[0] : rules
  const toList = (value: string | string[] | undefined) => (value === undefined ? [] : [value].flat())
  const longest = (prefixes: string[]) =>
    Math.max(-1, ...prefixes.filter((p) => path.startsWith(p)).map((p) => p.length))
  return longest(toList(rule.allow)) >= longest(toList(rule.disallow))
}

describe("robots.txt", () => {
  test("sends no Host directive, which Googlebot ignores and Search Console flags", () => {
    expect(robots().host).toBeUndefined()
  })

  test("lets Google fetch the scripts and styles it needs to render pages", () => {
    expect(isAllowed("/_next/static/chunks/main.js")).toBe(true)
    expect(isAllowed("/_next/static/css/app.css")).toBe(true)
  })

  test("keeps the API and private chats out, but not shared-chat preview images", () => {
    expect(isAllowed("/api/chat")).toBe(false)
    expect(isAllowed("/api/skill")).toBe(false)
    expect(isAllowed("/chat/abc")).toBe(false)
    expect(isAllowed("/api/og")).toBe(true)
    expect(isAllowed("/share/abc")).toBe(true)
  })

  test("points at the sitemap", () => {
    expect(robots().sitemap).toBe(`${APP_URL}/sitemap.xml`)
  })
})

describe("sitemap.xml", () => {
  test("lists only public pages that exist and that robots.txt allows", () => {
    const entries = sitemap()
    expect(entries.length).toBeGreaterThan(0)
    for (const { url } of entries) {
      expect(url.startsWith(APP_URL)).toBe(true)
      const path = url.slice(APP_URL.length) || "/"
      expect(isAllowed(path)).toBe(true)
      expect(existsSync(join(import.meta.dir, "..", "app", path, "page.tsx"))).toBe(true)
    }
  })

  test("includes the contracts dashboard", () => {
    expect(sitemap().map((entry) => entry.url)).toContain(`${APP_URL}/contracts`)
  })
})
