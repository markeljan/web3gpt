import { describe, expect, test } from "bun:test"
import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { isRewrite, unstable_doesMiddlewareMatch } from "next/experimental/testing/server"
import { NextRequest } from "next/server"
import { isNavigationItemActive, NAVIGATION_ITEMS } from "@/components/sidebar/constants"
import { parseNewAgentInput } from "@/lib/agent-hub/agent-input"
import { formatAmount, platformHref, shortAddress, timeAgo } from "@/lib/agent-hub/format"
import { buildRegistrationFile, getRegistrationUrl } from "@/lib/agent-hub/registration-file"
import { isUnknownPage, PLATFORM_SECTIONS } from "@/lib/not-found-markdown"
import { getPlatformBase, getSite, toPlatformRoute } from "@/lib/site"
import nextConfig from "@/next.config"
import { config, proxy } from "@/proxy"

// One app, two sites: which host is metis.fun, how its paths map onto /metis,
// and the small pure helpers the platform pages are built from.

const request = (url: string, headers: Record<string, string> = {}) =>
  new NextRequest(url, { headers: { host: new URL(url).host, ...headers } })
const rewriteOf = (response: Response) => response.headers.get("x-middleware-rewrite")

describe("which site a host is", () => {
  test.each(["metis.fun", "www.metis.fun", "METIS.FUN", "metis.fun:443", "metis.localhost:3000"])(
    "%s is the Metis platform",
    (host) => {
      expect(getSite(host)).toBe("metis")
    }
  )

  test.each(["w3gpt.ai", "localhost:3000", "metis.fun.evil.example", "notmetis.fun", "", null, undefined])(
    "%s is Web3GPT",
    (host) => {
      expect(getSite(host)).toBe("w3gpt")
    }
  )

  test("METIS_FUN_HOSTS replaces the default hosts", () => {
    expect(getSite("agents.example.com", "agents.example.com, other.example")).toBe("metis")
    expect(getSite("metis.fun", "agents.example.com")).toBe("w3gpt")
    expect(getSite("metis.localhost", "agents.example.com")).toBe("metis")
  })

  test("platform paths", () => {
    expect(getPlatformBase("metis")).toBe("")
    expect(getPlatformBase("w3gpt")).toBe("/metis")
    expect(toPlatformRoute("/")).toBe("/metis")
    expect(toPlatformRoute("/agents/3")).toBe("/metis/agents/3")
    expect(toPlatformRoute("/metis")).toBe("/metis")
    expect(toPlatformRoute("/metis/launches")).toBe("/metis/launches")
    expect(toPlatformRoute("/metisx")).toBe("/metis/metisx")
  })
})

describe("the proxy on metis.fun", () => {
  test("serves every page from /metis and keeps the query", () => {
    expect(rewriteOf(proxy(request("https://metis.fun/")))).toBe("https://metis.fun/metis")
    expect(rewriteOf(proxy(request("https://metis.fun/agents/3?chain=59902")))).toBe(
      "https://metis.fun/metis/agents/3?chain=59902"
    )
    expect(rewriteOf(proxy(request("https://www.metis.fun/create")))).toBe("https://www.metis.fun/metis/create")
  })

  test("leaves /metis links alone on both sites", () => {
    expect(isRewrite(proxy(request("https://metis.fun/metis/agents")))).toBe(false)
    expect(isRewrite(proxy(request("https://w3gpt.ai/metis/agents")))).toBe(false)
    expect(isRewrite(proxy(request("https://w3gpt.ai/agents")))).toBe(false)
  })

  test("negotiates markdown per site", () => {
    const markdown = { accept: "text/markdown" }
    // The skill guide is Web3GPT's homepage only.
    expect(rewriteOf(proxy(request("https://w3gpt.ai/", markdown)))).toBe("https://w3gpt.ai/skill.md")
    expect(rewriteOf(proxy(request("https://metis.fun/", markdown)))).toBe("https://metis.fun/metis")
    // A path with no platform page is a markdown 404 on metis.fun too.
    expect(rewriteOf(proxy(request("https://metis.fun/nope", markdown)))).toBe("https://metis.fun/api/not-found")
    expect(rewriteOf(proxy(request("https://metis.fun/about", markdown)))).toBe("https://metis.fun/api/not-found")
    expect(rewriteOf(proxy(request("https://metis.fun/agents/7", markdown)))).toBe("https://metis.fun/metis/agents/7")
  })

  test("never touches the API, Next internals or public files", () => {
    for (const url of ["/api/metis/stats", "/api/agents/agent_x/registration", "/_next/static/a.js", "/llms.txt"]) {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig, url })).toBe(false)
    }
    for (const url of ["/", "/agents", "/agents/3", "/metis/launches"]) {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig, url })).toBe(true)
    }
  })
})

test("the public read endpoints are also served under the versioned API path", async () => {
  const rewrites = await nextConfig.rewrites?.()
  expect(rewrites).toContainEqual({ destination: "/api/metis/stats", source: "/api/v2/metis/stats" })
  expect(rewrites).toContainEqual({
    destination: "/api/agents/:id/registration",
    source: "/api/v2/agents/:id/registration",
  })
})

describe("platform pages and 404s", () => {
  test.each(["/metis", "/metis/agents", "/metis/agents/12", "/metis/create", "/metis/launches"])(
    "%s is a page",
    (path) => {
      expect(isUnknownPage(path)).toBe(false)
    }
  )

  test.each(["/metis/nope", "/metis/agents/12/extra", "/metis/create/x", "/metis/launches/3", "/metis/"])(
    "%s is not",
    (path) => {
      expect(isUnknownPage(path)).toBe(true)
    }
  )

  test("every section under app/metis is listed", () => {
    const platformDir = join(import.meta.dir, "..", "app", "metis")
    const sections = readdirSync(platformDir).filter((name) => statSync(join(platformDir, name)).isDirectory())
    expect(sections.sort()).toEqual([...PLATFORM_SECTIONS].sort())
  })
})

describe("display helpers", () => {
  test("addresses and amounts", () => {
    expect(shortAddress("0x804D69cceE5739A6F59C54F6c68F462721862eB2")).toBe("0x804D…2eB2")
    expect(shortAddress("0x1234")).toBe("0x1234")
    expect(formatAmount("0")).toBe("0")
    expect(formatAmount(50_000_000_000_000_000n)).toBe("0.05")
    expect(formatAmount("1000000000000000000")).toBe("1")
    expect(formatAmount(1_204_500_000_000_000_000_000n)).toBe("1,204.5")
    expect(formatAmount(123_456_789_000_000_000n)).toBe("0.1234")
    expect(formatAmount(1n)).toBe("<0.0001")
  })

  test("time and links", () => {
    const now = 1_800_000_000_000
    const seconds = now / 1000
    expect(timeAgo(seconds - 3, now)).toBe("just now")
    expect(timeAgo(seconds - 60, now)).toBe("1 minute ago")
    expect(timeAgo(seconds - 3 * 3600, now)).toBe("3 hours ago")
    expect(timeAgo(seconds - 2 * 86_400, now)).toBe("2 days ago")
    expect(timeAgo(seconds + 500, now)).toBe("just now")
    expect(platformHref("/metis", "/agents", 1088, 1088)).toBe("/metis/agents")
    expect(platformHref("", "", 1088, 1088)).toBe("/")
    expect(platformHref("", "/agents/3", 59_902, 1088)).toBe("/agents/3?chain=59902")
  })
})

describe("agents typed in by anyone", () => {
  const valid = {
    description: "Writes vaults",
    instructions: "You write ERC-4626 vaults.\nAsk for the asset first.",
    name: "Vault Builder",
  }

  test("are trimmed, bounded and given a default picture", () => {
    const parsed = parseNewAgentInput({
      ...valid,
      creator: "  Alice\u0000  ",
      description: " Writes\nvaults ",
      instructions: `${valid.instructions}\u0007\r\n`,
      name: "  Vault\tBuilder ",
    })
    expect(parsed).toEqual({
      ok: true,
      value: {
        creator: "Alice",
        description: "Writes vaults",
        imageUrl: "/assets/agent-factory.png",
        // Instructions keep their line breaks; other control characters go.
        instructions: valid.instructions,
        name: "Vault Builder",
      },
    })
  })

  test.each([
    ["a missing body", null],
    ["a one-letter name", { ...valid, name: "x" }],
    ["a name that is too long", { ...valid, name: "x".repeat(61) }],
    ["no description", { ...valid, description: "" }],
    ["instructions that are too short", { ...valid, instructions: "Be nice." }],
    ["instructions that are too long", { ...valid, instructions: "x".repeat(8001) }],
    ["a creator that is too long", { ...valid, creator: "x".repeat(41) }],
    ["an http picture", { ...valid, imageUrl: "http://example.com/a.png" }],
    ["a script URL", { ...valid, imageUrl: "javascript:alert(1)" }],
    ["a picture URL with credentials", { ...valid, imageUrl: "https://user:pw@example.com/a.png" }],
    ["a picture that is not a string", { ...valid, imageUrl: 7 }],
  ])("refuses %s", (_label, body) => {
    expect(parseNewAgentInput(body).ok).toBe(false)
  })

  test("an https picture is kept", () => {
    const parsed = parseNewAgentInput({ ...valid, imageUrl: "https://example.com/a.png" })
    expect(parsed.ok && parsed.value.imageUrl).toBe("https://example.com/a.png")
  })
})

describe("the ERC-8004 registration file", () => {
  test("says what the agent is and where to reach it", () => {
    const agent = {
      description: "Writes vaults",
      id: "agent_abc",
      imageUrl: "/assets/agent-factory.png",
      name: "Vault",
    }
    const file = buildRegistrationFile({
      agent,
      origin: "https://w3gpt.ai",
      registrations: [{ agentId: 3, agentRegistry: "eip155:1088:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" }],
    })
    expect(file).toEqual({
      active: true,
      description: "Writes vaults",
      image: "https://w3gpt.ai/assets/agent-factory.png",
      name: "Vault",
      registrations: [{ agentId: 3, agentRegistry: "eip155:1088:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" }],
      services: [
        { endpoint: "https://w3gpt.ai/?a=agent_abc", name: "web" },
        { endpoint: "https://w3gpt.ai/api/skill?agentId=agent_abc", name: "web3gpt-skill", version: "2" },
      ],
      supportedTrust: ["reputation"],
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      x402Support: false,
    })
    expect(getRegistrationUrl("https://w3gpt.ai", "agent a/b")).toBe(
      "https://w3gpt.ai/api/agents/agent%20a%2Fb/registration"
    )
  })
})

describe("which navigation item is marked", () => {
  const active = (pathname: string) =>
    NAVIGATION_ITEMS.filter((item) => isNavigationItemActive(item, pathname)).map((item) => item.name)

  test("a section stays marked on the pages under it", () => {
    expect(active("/metis")).toEqual(["Metis agents"])
    expect(active("/metis/agents/3")).toEqual(["Metis agents"])
    expect(active("/metis/create")).toEqual(["Metis agents"])
    expect(active("/contracts")).toEqual(["Contracts"])
  })

  test("Chat is only the home page, and a look-alike path marks nothing", () => {
    expect(active("/")).toEqual(["Chat"])
    expect(active("/chat/abc")).toEqual([])
    expect(active("/metisfun")).toEqual([])
    expect(active("/about")).toEqual([])
  })

  test("an external link is never marked", () => {
    expect(
      NAVIGATION_ITEMS.filter((item) => item.external).every((item) => !isNavigationItemActive(item, item.href))
    ).toBe(true)
  })
})
