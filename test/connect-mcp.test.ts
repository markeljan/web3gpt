import { expect, test } from "bun:test"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { serve } from "bun"
import { metis } from "viem/chains"
import { SUPPORTED_CHAINS } from "@/lib/constants"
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
  const noAuth = await call("deploy_contract", {})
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
  const denied = await call("deploy_contract", {}, access)
  expect(denied.status).toBe(403)
  // Agreeing to more must not cost what the person allowed before.
  expect(denied.headers.get("www-authenticate")).toContain('scope="contracts.read contracts.deploy"')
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

test("an input that doesn’t fit is named with what fits, and nothing of the request comes back", async () => {
  const { access } = await login()
  const artifactId = `0x${"a".repeat(64)}`
  const read = { call: "count()", expect: "return", returns: ["0"] }
  const refusal = async (name: string, args: unknown): Promise<string> => {
    const { result } = await (await call(name, args, access)).json()
    expect(result.isError).toBe(true)
    expect(result.structuredContent.code).toBe("INVALID_REQUEST")
    return result.structuredContent.message
  }
  // Codex sent 14 cases, and nothing told it that 12 is the most.
  expect(await refusal("run_tests", { artifactId, cases: Array.from({ length: 14 }, () => read) })).toContain(
    "cases: Too big: expected array to have <=12 items."
  )
  expect(await refusal("compile_contract", { chainId: 1, contractName: "A", source: "contract A {}" })).toContain(
    "chainId: Expected 80002 or 11155111."
  )
  const unknown = await refusal("run_tests", {
    artifactId: "DO_NOT_ECHO",
    cases: [read, { ...read, call: 7, PRIVATE_SOURCE: "DO_NOT_ECHO" }],
  })
  expect(unknown).toContain("artifactId: ")
  expect(unknown).toContain("cases[1].call: Invalid input: expected string, received number.")
  expect(unknown).toContain("cases[1]: Has a field that W3GPT doesn’t know.")
  expect(unknown).not.toMatch(/DO_NOT_ECHO|PRIVATE_SOURCE/u)
})

test("the tools from before version 2 name their successor and do nothing", async () => {
  const { access } = await login()
  for (const [old, successor] of [
    ["prepare_deployment", "deploy_contract"],
    ["request_verification", "verify_contract"],
  ]) {
    // eslint-disable-next-line no-await-in-loop -- two calls, one after the other.
    const { result } = await (await call(old, { PRIVATE_SOURCE: "DO_NOT_ECHO" }, access)).json()
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain(successor)
    expect(JSON.stringify(result)).not.toContain("DO_NOT_ECHO")
  }
})

const irreversible = new Set(["create_deploy_link", "deploy_contract", "verify_contract"])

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
        "create_deploy_link",
        "deploy_contract",
        "deployment_status",
        "get_networks",
        "inspect_artifact",
        "read_deployment",
        "run_tests",
        "verify_contract",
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
        // An assistant's settings decide by this hint whether it asks the person first.
        expect(tool.annotations?.destructiveHint).toBe(irreversible.has(tool.name))
        // Without the names, an assistant offered a deployment to Ethereum mainnet from the person’s own wallet.
        if (tool.name === "create_deploy_link") {
          const mainnets = SUPPORTED_CHAINS.filter(({ testnet }) => !testnet).map(({ id }) => id)
          expect(mainnets).toEqual([metis.id])
          expect(tool.description).toContain("one mainnet, Metis Andromeda")
          expect(tool.description).toContain("Ethereum mainnet is not available")
        }
        // Codex doesn’t tell its model how long a list may be, so the text has to.
        if (tool.name === "run_tests") {
          expect(tool.description).toContain("up to 12")
        }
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
