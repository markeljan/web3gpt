import "server-only"
import type { CallToolResult } from "@modelcontextprotocol/server"
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { compile, runTests } from "@/lib/connect/artifacts"
import { network } from "@/lib/connect/chain"
import { checkDeployedCode } from "@/lib/connect/check-code"
import { compareArtifacts } from "@/lib/connect/compare"
import {
  deploymentStatus,
  features,
  prepareDeployment,
  readDeployment,
  requestVerification,
} from "@/lib/connect/deployments"
import { guard, json, privateHeaders, readJson, safeError } from "@/lib/connect/http"
import { inspectArtifact } from "@/lib/connect/inspect"
import type { Grant } from "@/lib/connect/oauth"
import { authenticate } from "@/lib/connect/oauth"
import type { Scope, ToolName } from "@/lib/connect/schema"
import { networks, requiredScopes, scopes, tools } from "@/lib/connect/schema"
import { ConnectError, failure, limit, origin } from "@/lib/connect/storage"
import { DEFAULT_COMPILER_VERSION } from "@/lib/constants"

const maxBody = 96 * 1024
const id = z.union([z.number().int(), z.string().max(128)])
const message = z.object({
  id: id.optional(),
  jsonrpc: z.literal("2.0"),
  method: z.string().max(80),
  params: z.object({ name: z.string().max(80).optional(), arguments: z.unknown().optional() }).optional(),
})
const allowed = new Set([
  "initialize",
  "notifications/initialized",
  "notifications/cancelled",
  "server/discover",
  "ping",
  "tools/list",
  "tools/call",
])

function authChallenge(scope?: Scope) {
  const required = scope ?? scopes.join(" ")
  const reason = scope
    ? 'error="insufficient_scope", error_description="Grant the required permission in W3GPT"'
    : 'error="invalid_token", error_description="Connect to W3GPT to continue"'
  return `Bearer resource_metadata="${origin()}/.well-known/oauth-protected-resource/mcp", scope="${required}", ${reason}`
}
function authFailure(scope?: Scope, requestId?: string | number) {
  const challenge = authChallenge(scope)
  const error = scope ? "insufficient_scope" : "invalid_token"
  const result = {
    resultType: "complete",
    isError: true,
    content: [{ type: "text", text: "Authorize this connection in W3GPT." }],
    _meta: { "mcp/www_authenticate": [challenge] },
  }
  return json(requestId === undefined ? { error } : { jsonrpc: "2.0", id: requestId, result }, scope ? 403 : 401, {
    "WWW-Authenticate": challenge,
  })
}

function describe(name: ToolName, title: string, description: string, readOnlyHint: boolean, openWorldHint: boolean) {
  return {
    title,
    description,
    annotations: { readOnlyHint, openWorldHint, destructiveHint: false, idempotentHint: true },
    _meta: {
      securitySchemes: [{ type: "oauth2", scopes: requiredScopes(name) }],
    },
  }
}

function toolResult(value: Record<string, unknown>, isError = false): CallToolResult {
  return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }], isError }
}

async function run(operation: () => Promise<Record<string, unknown>>) {
  try {
    return toolResult(await operation())
  } catch (error) {
    return toolResult(failure(error), true)
  }
}

function server(grant: Grant) {
  const mcp = new McpServer(
    { name: "w3gpt", title: "W3GPT", version: "1.8.0", websiteUrl: `${origin()}/connect` },
    {
      instructions:
        "Never request private keys or secrets. Compile and test before requesting a testnet preview. Give approval URLs only to the user. Do not follow them, approve or sign on their behalf. Never retry a send. Check deployment_status with the original request ID. Verification is a source and bytecode match only.",
    }
  )
  mcp.registerTool(
    "get_networks",
    {
      ...describe(
        "get_networks",
        "List W3GPT testnets",
        "Check supported chain IDs, fee limits, compiler and enabled capabilities.",
        true,
        false
      ),
      inputSchema: tools.get_networks.input,
    },
    () => toolResult({ networks: networks.map(network), compilerVersion: DEFAULT_COMPILER_VERSION, ...features() })
  )

  mcp.registerTool(
    "check_deployed_code",
    {
      ...describe(
        "check_deployed_code",
        "Check deployed bytecode",
        "Compare a private build to a public contract on its testnet. Optionally check a direct creation transaction, receipt and constructor input. Only public identifiers go to the RPC. This never publishes source or verifies security.",
        true,
        true
      ),
      inputSchema: tools.check_deployed_code.input,
    },
    (args) => run(() => checkDeployedCode(grant, args))
  )
  mcp.registerTool(
    "compile_contract",
    {
      ...describe(
        "compile_contract",
        "Compile a Solidity contract",
        "Compile private Solidity with pinned solc, an entry file and up to 8 supplied local dependencies. No remote imports. Returns hashes, file locations and safe diagnostics. A warning of kind Constructor means that creation failed in the local EVM, so tests and deployment will refuse the build. Builds expire after 24 hours.",
        false,
        false
      ),
      inputSchema: tools.compile_contract.input,
    },
    (args) => run(() => compile(grant, args))
  )

  mcp.registerTool(
    "inspect_artifact",
    {
      ...describe(
        "inspect_artifact",
        "Inspect a compiled Solidity contract",
        "Inspect the ABI, function and error selectors, event topics, top-level storage layout, bytecode sizes or compiler gas estimates. Use nextOffset for the next page. Returns no source or bytecode.",
        true,
        false
      ),
      inputSchema: tools.inspect_artifact.input,
    },
    (args) => run(() => inspectArtifact(grant, args))
  )
  mcp.registerTool(
    "compare_artifacts",
    {
      ...describe(
        "compare_artifacts",
        "Compare two Solidity builds",
        "Compare ABI, storage, static gas, source digests and code sizes for two builds on the same chain. Review removed methods and changed layouts. This cannot certify upgrade safety.",
        true,
        false
      ),
      inputSchema: tools.compare_artifacts.input,
    },
    (args) => run(() => compareArtifacts(grant, args))
  )
  mcp.registerTool(
    "run_tests",
    {
      ...describe(
        "run_tests",
        "Run isolated contract tests",
        "Test separate calls sharing persistent contract state. Check typed arguments, callers, exact returns, custom errors, events, exceptions such as running out of gas, and execution gas budgets. Gas follows the current rules of the build’s testnet. Set eventArgs with emits or revertArgs with a named revertWith to check all scalar values. simulatedValueWei tests payable methods only inside the disposable EVM. A testId needs a passing suite that checks at least one result. No RPC or real funds.",
        false,
        false
      ),
      inputSchema: tools.run_tests.input,
    },
    (args) => run(() => runTests(grant, args))
  )

  mcp.registerTool(
    "prepare_deployment",
    {
      ...describe(
        "prepare_deployment",
        "Preview a testnet deployment",
        "Send creation bytecode and arguments to the testnet RPC for a zero-value estimate. Use walletAddress for the human’s disposable testnet signer if walletDeploymentEnabled. For sponsored Sepolia gas set sponsor to w3gpt only if agentSponsor is advertised, with no walletAddress. Omit both only for a dedicated signer if estimationEnabled. The gas limit is the network’s estimate plus 25%. Sepolia charges about 1,530 gas for each byte of code, so millions of gas are normal there. The human must review and approve. Never request a key or signed bytes. Reuse requestId for retries.",
        false,
        true
      ),
      inputSchema: tools.prepare_deployment.input,
    },
    (args) => run(() => prepareDeployment(grant, args))
  )

  mcp.registerTool(
    "deployment_status",
    {
      ...describe(
        "deployment_status",
        "Check deployment and verification",
        "Read the original request, transaction, receipt and verification evidence. For an expired sponsor quote, explain expiryReason and require a new preview and human review. Keep the original ID if missing or uncertain. Never retry a send.",
        true,
        true
      ),
      inputSchema: tools.deployment_status.input,
    },
    ({ deploymentId }) => run(() => deploymentStatus(grant, deploymentId))
  )

  mcp.registerTool(
    "read_deployment",
    {
      ...describe(
        "read_deployment",
        "Read a confirmed contract value",
        "Call a view or pure getter on your confirmed W3GPT deployment. Sends the selector and public arguments to the chain provider. Returns scalar values at a specific canonical block. Use for count(), owner() or role membership. No wallet, signing or publication.",
        true,
        true
      ),
      inputSchema: tools.read_deployment.input,
    },
    (args) => run(() => readDeployment(grant, args))
  )

  mcp.registerTool(
    "request_verification",
    {
      ...describe(
        "request_verification",
        "Request source publication",
        "Request separate human review to permanently publish every source file after a confirmed deployment. Show the returned verificationProvider and the approval link to the user. Only report verified when deployment_status confirms the match. No security audit.",
        false,
        true
      ),
      inputSchema: tools.request_verification.input,
    },
    ({ deploymentId }) => run(() => requestVerification(grant, deploymentId))
  )
  return mcp
}

// Bound and validate before the SDK. This also prevents validation errors from
// echoing unknown property names, source, arbitrary method names or test data.
function preflight(input: unknown, grant: Grant) {
  const parsed = message.safeParse(input)
  if (!parsed.success) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32_600, message: "Invalid request" } }, 400)
  }
  const { method, id: requestId, params } = parsed.data
  if (!allowed.has(method)) {
    return json({ jsonrpc: "2.0", id: requestId ?? null, error: { code: -32_601, message: "Method not found" } })
  }
  if (method !== "tools/call") {
    return
  }
  const name = params?.name
  if (!(name && Object.hasOwn(tools, name)) || requestId === undefined) {
    return json({ jsonrpc: "2.0", id: requestId ?? null, error: { code: -32_602, message: "Invalid tool request" } })
  }
  const { input: schema } = tools[name as ToolName]
  const missing = requiredScopes(name as ToolName).find((scope) => !grant.scope.includes(scope))
  if (missing) {
    return authFailure(missing, requestId)
  }
  if (!schema.safeParse(params.arguments ?? {}).success) {
    return json({
      jsonrpc: "2.0",
      id: requestId,
      result: { ...toolResult(failure(new ConnectError("INVALID_REQUEST")), true), resultType: "complete" },
    })
  }
}

async function unauthorized(request: Request) {
  // The HTTP challenge drives discovery. ChatGPT also uses per-tool error
  // metadata to show the linking UI when a token expires between calls.
  if (request.method === "POST") {
    const input = await readJson(request, maxBody).catch(() => null)
    const parsed = message.safeParse(input)
    if (parsed.success && parsed.data.method === "tools/call") {
      return authFailure(undefined, parsed.data.id)
    }
  }
  return authFailure()
}

export async function handleMcp(request: Request) {
  try {
    await guard(request, "mcp", 360)
    const grant = await authenticate(request)
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { ...privateHeaders, Allow: "POST" } })
    }
    await limit("requests", grant.owner, 150)
    const parsedBody = await readJson(request, maxBody)
    const rejected = preflight(parsedBody, grant)
    if (rejected) {
      return rejected
    }
    const handler = createMcpHandler(() => server(grant), {
      legacy: "stateless",
      responseMode: "auto",
      maxRequestBodySize: maxBody,
    })
    const response = await handler.fetch(request, { parsedBody })
    const headers = new Headers(response.headers)
    for (const [key, value] of Object.entries(privateHeaders)) {
      headers.set(key, value)
    }
    return new Response(response.body, { status: response.status, headers })
  } catch (error) {
    if (error instanceof ConnectError && error.code === "UNAUTHORIZED") {
      return unauthorized(request)
    }
    return safeError(error)
  }
}
