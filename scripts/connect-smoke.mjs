// Standalone public client. Only fixed public routes and a fixed Counter can
// run here. Never use cookies, credentials, user source or a supplied origin.
const host = "https://w3gpt.ai"
const resourcePath = "/.well-known/oauth-protected-resource/mcp"
const scopes = ["contracts.read", "contracts.build", "contracts.deploy", "contracts.verify"]
const fixture = {
  id: "0x3113084a3bf9028d7c71e78247245bd96ececa51e44c3a47f03455e234663782",
  runtime: "0x1ec5df5a1644156d563590cfd09e641382cb2066cdb37fd0541bde9661fdfd1f",
  compiler: "v0.8.39+commit.ce47f2c8",
}
const init = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "w3gpt-public-check", version: "1.0.0" },
  },
}
const read = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_networks", arguments: {} } }

function check(value) {
  if (!value) {
    throw new Error("Unexpected response")
  }
}

function discovery(resource, issuer) {
  check(resource.resource === `${host}/mcp` && resource.authorization_servers.join(",") === host)
  check(resource.bearer_methods_supported.join(",") === "header")
  check(issuer.issuer === host && issuer.code_challenge_methods_supported.join(",") === "S256")
  check(
    issuer.response_types_supported.join(",") === "code" && issuer.grant_types_supported.includes("authorization_code")
  )
  check(issuer.authorization_endpoint === `${host}/oauth/authorize` && issuer.token_endpoint === `${host}/oauth/token`)
  check(
    issuer.registration_endpoint === `${host}/oauth/register` && issuer.revocation_endpoint === `${host}/oauth/revoke`
  )
  check(scopes.every((s) => issuer.scopes_supported.includes(s) && resource.scopes_supported.includes(s)))
}

function counter(sample) {
  check(sample.mode === "fixed_example" && sample.network === "local EVM" && sample.broadcast === false)
  check(!("testId" in sample || "approvalUrl" in sample || "source" in sample))
  check(sample.sourceUnits === 2 && sample.chainId === 80_002 && sample.compilerVersion === fixture.compiler)
  check(sample.artifactId === fixture.id && sample.runtimeBytecodeHash === fixture.runtime)
  check(sample.checks.length === 3 && sample.checks.every((c) => c.passed === true))
  const [add, count, reset] = sample.checks
  check(add.emits === "Changed(uint256)" && add.eventArgs.join(",") === "42" && add.outcome === "return")
  check(count.call === "count()" && count.returns.join(",") === "42" && count.outcome === "return")
  check(reset.revertWith === "NotAllowed()" && reset.revertArgs.length === 0 && reset.outcome === "revert")
  check(sample.checks.map((c) => c.gasUsed).join(",") === "8928,5619,207")
}

async function request(send, path, rpc) {
  const response = await send(`${host}${path}`, {
    method: rpc ? "POST" : "GET",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: rpc
      ? { "content-type": "application/json", accept: "application/json, text/event-stream" }
      : { accept: "application/json" },
    body: rpc ? JSON.stringify(rpc) : undefined,
    signal: AbortSignal.timeout(45_000),
  })
  check(response.status === (rpc ? 401 : 200))
  check(response.headers.get("content-type")?.startsWith("application/json"))
  check(response.headers.get("cache-control")?.includes("no-store"))
  const body = await response.json()
  if (rpc) {
    const challenge = response.headers.get("www-authenticate")
    check(challenge?.startsWith("Bearer ") && challenge.includes(`resource_metadata="${host}${resourcePath}"`))
    if (rpc === read) {
      check(body.jsonrpc === "2.0" && body.id === rpc.id && body.result.isError === true)
      check(body.result._meta["mcp/www_authenticate"].includes(challenge))
    } else {
      check(body.error === "invalid_token")
    }
  }
  return body
}

/** @param {(url: string, options: RequestInit) => Promise<Response>} [send] */
export async function smoke(send = fetch) {
  let stage = "MCP initialize challenge"
  try {
    await request(send, "/mcp", init)
    stage = "OAuth resource and issuer metadata"
    const resource = await request(send, resourcePath)
    const issuer = await request(send, "/.well-known/oauth-authorization-server")
    discovery(resource, issuer)
    stage = "MCP get_networks linking challenge"
    await request(send, "/mcp", read)
    stage = "two-file Counter and EVM assertions"
    counter(await request(send, "/connect/demo"))
  } catch {
    // eslint-disable-next-line preserve-caught-error -- Never include a server response or exception in a public log.
    throw new Error(`W3GPT production check failed at ${stage}`)
  }
}

if (import.meta.main) {
  await smoke()
  process.stdout.write(
    "W3GPT production passed. Both MCP POST challenges, OAuth discovery, pinned Counter hashes, event value, return, revert and gas matched. No sign-in or broadcast.\n"
  )
}
