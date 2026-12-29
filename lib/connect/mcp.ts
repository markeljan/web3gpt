import "server-only"
import type { CallToolResult } from "@modelcontextprotocol/server"
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { compile, runTests } from "@/lib/connect/artifacts"
import { network } from "@/lib/connect/chain"
import { checkDeployedCode } from "@/lib/connect/check-code"
import { compareArtifacts } from "@/lib/connect/compare"
import { createDeployLink } from "@/lib/connect/deploy-link"
import { deployContract, deploymentStatus, features, readDeployment, verifyContract } from "@/lib/connect/deployments"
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

// A client that asks for more access replaces its grant. Name everything the person
// chose before as well, so that they don't lose a permission or have to agree twice.
type Missing = { scope: Scope; granted: Scope[] }
function authChallenge(missing?: Missing) {
  const required = missing
    ? scopes.filter((scope) => scope === missing.scope || missing.granted.includes(scope))
    : scopes
  const reason = missing
    ? 'error="insufficient_scope", error_description="Grant the required permission in W3GPT"'
    : 'error="invalid_token", error_description="Connect to W3GPT to continue"'
  return `Bearer resource_metadata="${origin()}/.well-known/oauth-protected-resource/mcp", scope="${required.join(" ")}", ${reason}`
}
function authFailure(missing?: Missing, requestId?: string | number) {
  const challenge = authChallenge(missing)
  const error = missing ? "insufficient_scope" : "invalid_token"
  const text = missing
    ? `This connection may not use ${missing.scope} yet. Reconnect W3GPT in your assistant’s connector settings and allow it there.`
    : "Authorize this connection in W3GPT."
  const result = {
    resultType: "complete",
    isError: true,
    content: [{ type: "text", text }],
    _meta: { "mcp/www_authenticate": [challenge] },
  }
  return json(requestId === undefined ? { error } : { jsonrpc: "2.0", id: requestId, result }, missing ? 403 : 401, {
    "WWW-Authenticate": challenge,
  })
}

type Hints = { readOnly: boolean; openWorld: boolean; destructive?: boolean }
function describe(name: ToolName, title: string, description: string, hints: Hints) {
  return {
    title,
    description,
    annotations: {
      readOnlyHint: hints.readOnly,
      openWorldHint: hints.openWorld,
      destructiveHint: hints.destructive ?? false,
      idempotentHint: true,
    },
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

// These send a transaction or make source public, and nobody can take that back. The hint
// says so to the assistant, but its own settings decide whether it asks the person first.
const irreversible: Hints = { readOnly: false, openWorld: true, destructive: true }

function server(grant: Grant) {
  const mcp = new McpServer(
    { name: "w3gpt", title: "W3GPT", version: "2.0.0", websiteUrl: `${origin()}/connect` },
    {
      instructions:
        "Everything happens in this chat, and nobody has to open w3gpt.ai. Never ask for private keys or secrets. Compile and test first. Call deploy_contract only when the person asks to deploy: it sends the transaction right away, and W3GPT’s wallet signs and pays. That wallet is also msg.sender in the constructor, so pass owners and recipients as arguments. Call verify_contract only when the person asks to verify or publish: the source becomes public for good. Call create_deploy_link only when the person explicitly wants to deploy from their own wallet. While a deployment is preparing, pending or unknown, check deployment_status with the same ID and never deploy again with a new one. Verification is a source and bytecode match, not an audit.",
    }
  )
  mcp.registerTool(
    "get_networks",
    {
      ...describe(
        "get_networks",
        "List W3GPT testnets",
        "Check supported chain IDs, the most W3GPT’s wallet pays for one deployment, compiler and enabled capabilities.",
        { readOnly: true, openWorld: false }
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
        { readOnly: true, openWorld: true }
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
        "Compile private Solidity with pinned solc, an entry file and up to 8 supplied local dependencies. No remote imports. Returns hashes, file locations and safe diagnostics. A warning of kind Constructor means that creation failed in the local EVM, so tests and deployment will refuse the build. A deployerNote means that the constructor reads msg.sender, which is W3GPT’s wallet in deploy_contract. Builds expire after 24 hours.",
        { readOnly: false, openWorld: false }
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
        { readOnly: true, openWorld: false }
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
        { readOnly: true, openWorld: false }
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
        "Test up to 12 separate calls that share persistent contract state. A new call of this tool starts with a fresh contract. Check typed arguments, callers, exact returns, custom errors, events, exceptions such as running out of gas, and execution gas budgets. Gas follows the current rules of the build’s testnet. Set eventArgs with emits or revertArgs with a named revertWith to check all scalar values. simulatedValueWei tests payable methods only inside the disposable EVM. A testId needs a passing suite that checks at least one result. No RPC or real funds.",
        { readOnly: false, openWorld: false }
      ),
      inputSchema: tools.run_tests.input,
    },
    (args) => run(() => runTests(grant, args))
  )

  mcp.registerTool(
    "deploy_contract",
    {
      ...describe(
        "deploy_contract",
        "Deploy to a testnet",
        "Deploy a tested build to its testnet. W3GPT’s wallet signs, pays the gas and sends no value. The transaction is sent right away and can’t be undone, so call this only when the person asks to deploy. W3GPT’s wallet is msg.sender in the constructor: pass owners, admins and recipients as constructor arguments. Waits up to 45 seconds, then returns the contract address and explorer links, or pending. Use a new requestId for each deployment and repeat the same one if an answer is missing.",
        irreversible
      ),
      inputSchema: tools.deploy_contract.input,
    },
    (args) => run(() => deployContract(grant, args))
  )

  mcp.registerTool(
    "deployment_status",
    {
      ...describe(
        "deployment_status",
        "Check deployment and verification",
        "Read the transaction, receipt and verification of an earlier deploy_contract call. While the status is preparing, pending or unknown, check again with the same ID and don’t deploy again. After not_sent or dropped, nothing was deployed and a new requestId is safe.",
        { readOnly: true, openWorld: true }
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
        { readOnly: true, openWorld: true }
      ),
      inputSchema: tools.read_deployment.input,
    },
    (args) => run(() => readDeployment(grant, args))
  )

  mcp.registerTool(
    "verify_contract",
    {
      ...describe(
        "verify_contract",
        "Publish and verify the source",
        "Publish every source file of a confirmed deployment and check that it matches the deployed code. The source becomes public for good, so call this only when the person asks to verify or publish it. Waits a little, then returns verified with a link to the source, or pending. After pending, check deployment_status. A match is not a security audit.",
        irreversible
      ),
      inputSchema: tools.verify_contract.input,
    },
    ({ deploymentId }) => run(() => verifyContract(grant, deploymentId))
  )

  mcp.registerTool(
    "create_deploy_link",
    {
      ...describe(
        "create_deploy_link",
        "Make a link for an own wallet",
        "Only for a person who explicitly wants to deploy from their own wallet. For every other deployment use deploy_contract. Returns a w3gpt.ai page that loads this build and its constructor parameters from IPFS, lets the person change them, connects their wallet and deploys. The page offers testnets and one mainnet, Metis Andromeda, where the person pays with real funds. Ethereum mainnet is not available there either. Every source file becomes public for good.",
        irreversible
      ),
      inputSchema: tools.create_deploy_link.input,
    },
    (args) => run(() => createDeployLink(grant, args))
  )
  return mcp
}

// Assistants can keep an older list of tools for a while. Name the one to use instead.
const renamed: Record<string, ToolName> = {
  prepare_deployment: "deploy_contract",
  request_verification: "verify_contract",
}

// Names each input that doesn’t fit and what W3GPT takes there, so that an assistant can
// correct it. Paths, limits and wording come from the schema, never from the request.
function misfits({ issues }: z.ZodError) {
  const problems = issues.slice(0, 3).map((issue) => {
    const field = issue.path.map((part) => (typeof part === "number" ? `[${part}]` : `.${String(part)}`)).join("")
    let problem = issue.message
    if (issue.code === "unrecognized_keys") {
      problem = "Has a field that W3GPT doesn’t know"
    } else if (issue.code === "invalid_union") {
      const values = issue.errors.flat().flatMap((option) => (option.code === "invalid_value" ? option.values : []))
      problem = `Expected ${values.map(String).join(" or ")}`
    }
    return `${field.slice(1) || "The request"}: ${problem}.`
  })
  return `The input doesn’t fit, so nothing was done. ${problems.join(" ")}`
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
  if (name && Object.hasOwn(renamed, name) && requestId !== undefined) {
    const text = `W3GPT replaced ${name} with ${renamed[name]}. Reload the W3GPT tools, or reconnect W3GPT, and use that one.`
    return json({
      jsonrpc: "2.0",
      id: requestId,
      result: { resultType: "complete", isError: true, content: [{ type: "text", text }] },
    })
  }
  if (!(name && Object.hasOwn(tools, name)) || requestId === undefined) {
    return json({ jsonrpc: "2.0", id: requestId ?? null, error: { code: -32_602, message: "Invalid tool request" } })
  }
  const { input: schema } = tools[name as ToolName]
  const scope = requiredScopes(name as ToolName).find((required) => !grant.scope.includes(required))
  if (scope) {
    return authFailure({ scope, granted: grant.granted }, requestId)
  }
  const { error } = schema.safeParse(params.arguments ?? {})
  if (error) {
    const refusal = { ...failure(new ConnectError("INVALID_REQUEST")), message: misfits(error) }
    return json({
      jsonrpc: "2.0",
      id: requestId,
      result: { ...toolResult(refusal, true), resultType: "complete" },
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
