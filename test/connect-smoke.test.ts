import { expect, test } from "bun:test"
import { smoke } from "@/scripts/connect-smoke.mjs"
import { site } from "@/test/helpers/connect"

const { GET: demo } = await import("@/app/connect/demo/route")
const { POST: mcp } = await import("@/app/mcp/route")
const { discovery } = await import("@/lib/connect/oauth-http")

// Route the production client's fixed URLs to real in-process handlers. No
// request in this test leaves the process, including negative cases.
test("anonymous client checks both MCP challenges, public metadata and deterministic Counter", async () => {
  const calls: string[] = []
  const host = "https://w3gpt.ai"
  function route(url: string, options: RequestInit) {
    const request = new Request(url, options)
    const { origin, pathname } = new URL(url)
    expect(origin).toBe(host)
    expect(options.credentials).toBe("omit")
    expect(options.redirect).toBe("error")
    expect(request.headers.has("cookie") || request.headers.has("authorization")).toBe(false)
    calls.push(`${request.method} ${pathname}`)
    switch (pathname) {
      case "/mcp":
        return mcp(request)
      case "/.well-known/oauth-authorization-server":
        return discovery(request, "server")
      case "/.well-known/oauth-protected-resource/mcp":
        return discovery(request, "resource")
      case "/connect/demo":
        return demo(request)
      default:
        throw new Error("Unexpected public client endpoint")
    }
  }
  process.env.W3GPT_CONNECT_ORIGIN = host
  try {
    await smoke(route)
    expect(calls).toEqual([
      "POST /mcp",
      "GET /.well-known/oauth-protected-resource/mcp",
      "GET /.well-known/oauth-authorization-server",
      "POST /mcp",
      "GET /connect/demo",
    ])
    const altered = async (url: string, options: RequestInit) => {
      const response = await route(url, options)
      if (!url.endsWith("/connect/demo")) {
        return response
      }
      const sample = await response.json()
      sample.checks[0].eventArgs = ["41"]
      return Response.json(sample, { headers: response.headers })
    }
    await expect(smoke(altered)).rejects.toThrow("two-file Counter")
    const broken = () => Promise.resolve(new Response("NEVER_ECHO", { status: 502 }))
    const refused = await smoke(broken).catch((error: Error) => error)
    expect(String(refused)).toContain("initialize challenge")
    expect(String(refused)).not.toContain("NEVER_ECHO")
  } finally {
    process.env.W3GPT_CONNECT_ORIGIN = site
  }
}, 30_000)
