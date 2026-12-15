import { describe, expect, test } from "bun:test"
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from "next/experimental/testing/server"
import { isNavigationItemActive, NAVIGATION_ITEMS } from "@/components/sidebar/constants"
import { parseNewAgentInput } from "@/lib/agent-hub/agent-input"
import { platformHref, shortAddress } from "@/lib/agent-hub/format"
import { PLATFORM_URL, platformUrl } from "@/lib/agent-hub/platform-site"
import { buildRegistrationFile, getRegistrationUrl } from "@/lib/agent-hub/registration-file"
import { isUnknownPage, KNOWN_SEGMENTS, markdownNotFound } from "@/lib/not-found-markdown"
import nextConfig from "@/next.config"
import { config } from "@/proxy"

// The agents platform's pages are another app, metis.fun. This app links to
// it, redirects the old /metis section to it, and serves the API it reads.

describe("links to the platform", () => {
  test("go to metis.fun, naming the chain only when it is not the mainnet", () => {
    expect(PLATFORM_URL).toBe("https://metis.fun")
    expect(platformUrl()).toBe("https://metis.fun")
    expect(platformUrl("/agents/3")).toBe("https://metis.fun/agents/3")
    expect(platformUrl("/create", 1088)).toBe("https://metis.fun/create")
    expect(platformUrl("", 59_902)).toBe("https://metis.fun?chain=59902")
    expect(platformUrl("/agents/3", 59_902)).toBe("https://metis.fun/agents/3?chain=59902")
  })

  test("the navigation and the markdown 404 point there", async () => {
    const item = NAVIGATION_ITEMS.find(({ name }) => name === "Metis agents")
    expect(item).toMatchObject({ external: true, href: PLATFORM_URL })
    expect(await markdownNotFound("/nope").text()).toContain(`(${PLATFORM_URL})`)
  })
})

describe("the old /metis section", () => {
  const redirect = async (url: string) => {
    const response = await unstable_getResponseFromNextConfig({ nextConfig, url: `https://w3gpt.ai${url}` })
    return { location: response.headers.get("location"), status: response.status }
  }

  test.each([
    ["/metis", "https://metis.fun/"],
    ["/metis/agents", "https://metis.fun/agents"],
    ["/metis/agents/12", "https://metis.fun/agents/12"],
    ["/metis/launches", "https://metis.fun/launches"],
    ["/metis/create", "https://metis.fun/create"],
  ])("%s redirects to the same page on metis.fun", async (path, target) => {
    const { location, status } = await redirect(path)
    expect(status).toBe(307)
    expect(location && new URL(location).href).toBe(target)
  })

  test("the redirect is temporary and goes to the configured platform", async () => {
    const redirects = (await nextConfig.redirects?.()) ?? []
    const platform = redirects.filter(({ source }) => source.startsWith("/metis"))
    expect(platform).toHaveLength(2)
    for (const { destination, permanent } of platform) {
      expect(destination.startsWith(PLATFORM_URL)).toBe(true)
      expect(permanent).toBe(false)
    }
  })

  test("look-alike paths are not redirected", async () => {
    expect((await redirect("/metisx")).status).toBe(200)
    expect((await redirect("/api/metis/stats")).status).toBe(200)
  })

  test("has no pages left here, and publishing an existing agent is one", () => {
    expect(KNOWN_SEGMENTS.has("metis")).toBe(false)
    expect(KNOWN_SEGMENTS.has("publish-agent")).toBe(true)
    expect(isUnknownPage("/publish-agent")).toBe(false)
    expect(isUnknownPage("/publish-agent/extra")).toBe(true)
  })
})

describe("the platform's API", () => {
  test("is never touched by the proxy", () => {
    for (const url of ["/api/metis/stats", "/api/metis/agents", "/api/agents/agent_x/registration", "/llms.txt"]) {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig, url })).toBe(false)
    }
    expect(unstable_doesMiddlewareMatch({ config, nextConfig, url: "/publish-agent" })).toBe(true)
  })

  test("serves its public reads under the versioned API path too", async () => {
    const rewrites = await nextConfig.rewrites?.()
    expect(rewrites).toContainEqual({ destination: "/api/metis/stats", source: "/api/v2/metis/stats" })
    expect(rewrites).toContainEqual({ destination: "/api/metis/agents", source: "/api/v2/metis/agents" })
    expect(rewrites).toContainEqual({
      destination: "/api/agents/:id/registration",
      source: "/api/v2/agents/:id/registration",
    })
  })
})

describe("display helpers", () => {
  test("addresses", () => {
    expect(shortAddress("0x804D69cceE5739A6F59C54F6c68F462721862eB2")).toBe("0x804D…2eB2")
    expect(shortAddress("0x1234")).toBe("0x1234")
  })

  test("links that keep the chain", () => {
    expect(platformHref("/base", "/agents", 1088, 1088)).toBe("/base/agents")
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
    expect(active("/contracts")).toEqual(["Contracts"])
    expect(active("/contracts/anything")).toEqual(["Contracts"])
  })

  test("Chat is only the home page, and a look-alike path marks nothing", () => {
    expect(active("/")).toEqual(["Chat"])
    expect(active("/chat/abc")).toEqual([])
    expect(active("/contractsx")).toEqual([])
    expect(active("/about")).toEqual([])
  })

  test("an external link is never marked", () => {
    expect(
      NAVIGATION_ITEMS.filter((item) => item.external).every((item) => !isNavigationItemActive(item, item.href))
    ).toBe(true)
    expect(active("/metis")).toEqual([])
  })
})
