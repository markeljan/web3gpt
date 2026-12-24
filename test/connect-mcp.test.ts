import { expect, test } from "bun:test"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { serve } from "bun"
import { login, site } from "@/test/helpers/connect"

const { POST, GET } = await import("@/app/mcp/route")

function call(name: string, args: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(`${site}/mcp`, {
      method: "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
  )
}

test("OAuth challenges and strict validation fail before execution", async () => {
  const noAuth = await call("prepare_deployment", {})
  expect(noAuth.status).toBe(401)
  expect((await noAuth.clone().json()).result._meta["mcp/www_authenticate"]).toContain(
    noAuth.headers.get("www-authenticate")
  )
  expect(noAuth.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp")
  expect((await GET(new Request(`${site}/mcp`))).status).toBe(401)
  const { access } = await login("contracts.read")
  expect((await call("read_deployment", {}, access)).status).toBe(403)
  const noBuild = await call("check_deployed_code", {}, access)
  expect(noBuild.status).toBe(403)
  expect(noBuild.headers.get("www-authenticate")).toContain("contracts.build")
  const onlyBuild = await login("contracts.build")
  expect((await call("read_deployment", {}, onlyBuild.access)).status).toBe(403)
  const noRead = await call("check_deployed_code", {}, onlyBuild.access)
  expect(noRead.status).toBe(403)
  expect(noRead.headers.get("www-authenticate")).toContain("contracts.read")
  const denied = await call("prepare_deployment", {}, access)
  expect(denied.status).toBe(403)
  expect(denied.headers.get("www-authenticate")).toContain("contracts.deploy")
  expect(await denied.text()).toContain("mcp/www_authenticate")
  expect((await call("get_networks", {}, { ...access, origin: "https://unknown.example" })).status).toBe(403)
  const malformed = await call("get_networks", { PRIVATE_SOURCE: "DO_NOT_ECHO" }, access)
  const error = await malformed.text()
  expect(error).toContain("INVALID_REQUEST")
  expect(error).not.toContain("PRIVATE_SOURCE")
  expect(error).not.toContain("DO_NOT_ECHO")
  expect((await call("sign_transaction", {}, access)).status).toBe(200)
  expect((await call("get_networks", { padding: "x".repeat(99_000) }, access)).status).toBe(413)
})

test.each(["legacy", "auto"] as const)(
  "official SDK via loopback HTTP, %s negotiation",
  async (mode) => {
    const { access } = await login()
    const methods: string[] = []
    const server = serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        if (request.method === "POST") {
          methods.push((await request.clone().json()).method)
        }
        return request.method === "POST" ? POST(request) : GET(request)
      },
    })
    const client = new Client({ name: "w3gpt-test", version: "1" }, { versionNegotiation: { mode } })
    try {
      const transport = new StreamableHTTPClientTransport(new URL("/mcp", server.url), {
        requestInit: { headers: access },
      })
      await client.connect(transport)
      const listing = await client.listTools()
      expect(listing.tools.map((t) => t.name).sort()).toEqual([
        "check_deployed_code",
        "compare_artifacts",
        "compile_contract",
        "deployment_status",
        "get_networks",
        "inspect_artifact",
        "prepare_deployment",
        "read_deployment",
        "request_verification",
        "run_tests",
      ])
      for (const tool of listing.tools) {
        expect(tool._meta?.securitySchemes).toBeDefined()
        expect(tool.annotations?.readOnlyHint).toBe(
          [
            "get_networks",
            "deployment_status",
            "inspect_artifact",
            "compare_artifacts",
            "check_deployed_code",
            "read_deployment",
          ].includes(tool.name)
        )
        if (tool.name === "read_deployment") {
          expect(tool.annotations?.openWorldHint).toBe(true)
          expect(tool._meta?.securitySchemes).toEqual([
            { type: "oauth2", scopes: ["contracts.read", "contracts.build"] },
          ])
        }
        expect(tool.inputSchema.additionalProperties).toBe(false)
      }
      const result = await client.callTool({ name: "get_networks", arguments: {} })
      expect(result.structuredContent).toMatchObject({ compilerVersion: "v0.8.39+commit.ce47f2c8" })
      if (mode === "auto") {
        expect(methods).toContain("server/discover")
        expect(methods).not.toContain("initialize")
      } else {
        expect(methods).toContain("initialize")
      }
    } finally {
      await client.close()
      await server.stop(true)
    }
  },
  15_000
)
