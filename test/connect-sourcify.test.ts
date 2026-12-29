import { expect, mock, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { serve } from "bun"
import { compileInput, inspectInput, testInput } from "@/lib/connect/schema"
import { fakeStore, handlers, login, post } from "@/test/helpers/connect"
import { deployer, httpSpy, localFetch, repo, simulation, waiting } from "@/test/helpers/connect-network"

const uploads: { sources: Record<string, { content: string }>; extra: Record<string, string> }[] = []
mock.module("@/lib/data/ipfs", () => ({
  ipfsUploadDir: (sources: (typeof uploads)[number]["sources"], ...rest: unknown[]) => {
    uploads.push({ extra: rest[3] as Record<string, string>, sources })
    return Promise.resolve(`bafybei${"a".repeat(52)}`)
  },
}))
const { POST, GET } = await import("@/app/mcp/route")

function note(message: string) {
  if (process.env.W3GPT_DEMO === "1") {
    console.info(`[local Sepolia demo] ${message}`)
  }
}

type Call = (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>
const guideBlocks = /^```json\r?\n(?<json>[\s\S]*?)^```/gmu

async function guideWalkthrough(call: Call) {
  // Exercise the exact copyable JSON examples. Never forward files, addresses
  // or URLs selected by a user. This client connects to loopback only.
  const guide = await readFile("public/connect.md", "utf8")
  const blocks = Array.from(guide.matchAll(guideBlocks), (match) => JSON.parse(match.groups?.json ?? ""))
  const project = compileInput.parse(blocks[0])
  const { artifactId } = await call("compile_contract", project)
  expect(artifactId).toBe("0x3113084a3bf9028d7c71e78247245bd96ececa51e44c3a47f03455e234663782")
  const inspect = inspectInput.parse({ ...blocks[1], artifactId })
  const sections = [inspect.section, "methods", "storage", "gas"]
  const views = await Promise.all(sections.map((section) => call("inspect_artifact", { ...inspect, section })))
  for (const view of views) {
    expect(view.total).toBeGreaterThan(0)
    expect(view.entries).toBeArray()
  }
  const sample = await call("run_tests", testInput.parse({ ...blocks[2], artifactId }))
  expect(sample.passed).toBe(true)
  const next = await call("compile_contract", {
    ...project,
    source: project.source.replace("function reset(", "function paused("),
  })
  const diff = await call("compare_artifacts", { before: artifactId, after: next.artifactId })
  expect(diff).toMatchObject({ runtimeChanged: true, changes: { removedOrModifiedAbi: 1, layoutChanged: false } })
  note(
    "Compiled the guide's exact Counter. Checked the ABI, selectors, storage, gas and assertions. Renaming reset changed the ABI and left the layout intact."
  )
}

test("clean MCP client → Sepolia deployment → Sourcify publication → exact readback, with every tool", async () => {
  const chainId = 11_155_111
  simulation.chainId = chainId
  simulation.gas = 450_000
  process.env.W3GPT_CONNECT_VERIFY = "sourcify"
  process.env.PINATA_JWT = "mock-only"
  delete process.env.ETHERSCAN_API_KEY
  const { access, flow, tokens } = await login()
  let refreshToken = tokens.refresh_token
  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (req.method === "POST" ? POST(req) : GET(req)),
  })
  const client = new Client({ name: "sepolia-demo", version: "1" }, { versionNegotiation: { mode: "auto" } })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", server.url), {
        requestInit: { headers: access },
        fetch: localFetch,
      })
    )
    const discovered = await client.listTools()
    const called = new Set<string>()
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      called.add(name)
      const result = await client.callTool({ name, arguments: args })
      const text = JSON.stringify(result)
      expect(
        text.includes("PRIVATE_") ||
          text.includes("pragma solidity") ||
          text.includes(access.authorization.slice(7)) ||
          text.includes("verificationId")
      ).toBe(false)
      return result.structuredContent as Record<string, unknown>
    }
    expect(await call("get_networks")).toMatchObject({
      deployer,
      deployLinkEnabled: true,
      deploymentEnabled: true,
      verificationEnabled: true,
      verificationProvider: "sourcify",
    })
    await guideWalkthrough(call)
    const header = "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.30;\n"
    const file = { path: "lib/Value.sol", source: `${header}// PRIVATE_DEPENDENCY\nuint constant ANSWER=42;` }
    const source = `${header}import "./lib/Value.sol"; contract Proof {
      event Answer(uint256 indexed value);
      error Wrong(uint256 supplied);
      function answer() public returns(uint) {emit Answer(ANSWER);return ANSWER;}
      function check(uint n) public pure {if(n!=ANSWER) revert Wrong(n);}
      function values(uint n) public pure returns(uint, int8, bool) { return (n, -3, true); }
      function values(bool b) public pure returns(bool) { return !b; }
      function hasRole(bytes32 role, address who) public pure returns(bool) { return role == bytes32(0) && who != address(0); }
      function text() public pure returns(string memory) { return "PRIVATE_RETURN"; }
    }`
    const { artifactId } = await call("compile_contract", {
      chainId,
      contractName: "Proof",
      source,
      dependencies: [file],
    })
    const tests = await call("run_tests", {
      artifactId,
      cases: [
        { call: "answer()", expect: "return", returns: ["42"], emits: "Answer(uint256)", eventArgs: ["42"] },
        { call: "check(uint256)", args: ["7"], expect: "revert", revertWith: "Wrong(uint256)", revertArgs: ["7"] },
      ],
    })
    expect(tests.passed).toBe(true)
    const deploymentId = crypto.randomUUID()
    const status = () => call("deployment_status", { deploymentId })
    const publish = () => call("verify_contract", { deploymentId })
    expect((await publish()).code).toBe("NOT_FOUND")
    waiting.onPause = () => {
      simulation.receiptVisible = true
    }
    const confirmed = await call("deploy_contract", {
      chainId,
      artifactId,
      requestId: deploymentId,
      testId: tests.testId,
    })
    waiting.onPause = undefined
    expect(confirmed).toMatchObject({ status: "confirmed", deployer, verification: "unrequested" })
    expect(simulation.sends).toBe(1)
    expect(repo.submissions).toBe(0)
    note("Tested a two-file build on a disposable Sepolia EVM. One call deployed it and returned its address.")
    const creation = await call("check_deployed_code", {
      artifactId,
      chainId,
      address: confirmed.address,
      transactionHash: confirmed.transactionHash,
    })
    expect(creation).toMatchObject({ status: "creation_match", sourceVerification: "not_checked" })
    const read = (signature: string, args: string[]) =>
      call("read_deployment", { deploymentId, artifactId, chainId, call: signature, args })
    const large = String(2n ** 256n - 1n)
    expect(await read("values(uint256)", [large])).toMatchObject({
      blockHash: confirmed.blockHash,
      returnTypes: ["uint256", "int8", "bool"],
      returns: [large, "-3", "true"],
    })
    expect(await read("values(bool)", ["true"])).toMatchObject({ returns: ["false"] })
    expect(await read("hasRole(bytes32,address)", [`0x${"00".repeat(32)}`, deployer])).toMatchObject({
      returns: ["true"],
    })
    expect((await read("text()", [])).code).toBe("INVALID_READ")
    expect((await read("answer()", [])).code).toBe("INVALID_READ")
    expect((await read("check(uint256)", ["42"])).code).toBe("INVALID_READ")
    expect((await read("values(uint256)", ["-1"])).code).toBe("INVALID_READ")
    expect((await read("values(uint256)", [String(2n ** 256n)])).code).toBe("INVALID_READ")
    expect((await read("values(bool)", ["1"])).code).toBe("INVALID_READ")
    expect(repo.submissions + simulation.publications).toBe(0)
    expect(await publish()).toMatchObject({ verification: "pending", verificationProvider: "sourcify" })
    expect(repo.submissions).toBe(1)
    // The provider can change between two calls. A submission stays with the one it went to.
    process.env.W3GPT_CONNECT_VERIFY = "etherscan"
    process.env.ETHERSCAN_API_KEY = "mock-only"
    fakeStore.advance(15_000)
    expect(await publish()).toMatchObject({ verification: "pending", verificationProvider: "sourcify" })
    process.env.W3GPT_CONNECT_VERIFY = "sourcify"
    delete process.env.ETHERSCAN_API_KEY
    expect(repo.submissions).toBe(1)
    expect(simulation.publications).toBe(0)
    const poll = async (mode: typeof repo.mode, renew = false) => {
      repo.mode = mode
      fakeStore.advance(301_000)
      if (renew) {
        const renewal = await handlers.token(
          post("/oauth/token", {
            grant_type: "refresh_token",
            client_id: flow.auth.client.client_id,
            resource: flow.auth.resource,
            refresh_token: refreshToken,
          })
        )
        expect(renewal.status).toBe(200)
        const fresh = await renewal.json()
        expect(fresh.refresh_token !== refreshToken).toBe(true)
        refreshToken = fresh.refresh_token
        access.authorization = `Bearer ${fresh.access_token}`
      }
      return status()
    }
    expect((await poll("error")).verification).toBe("failed")
    expect((await poll("similar")).verification).toBe("mismatch")
    expect((await poll("wrongTx", true)).verification).toBe("mismatch")
    expect((await poll("altered")).verification).toBe("mismatch")
    expect((await poll("busy")).verification).toBe("unknown")
    const { reads } = repo
    fakeStore.advance(15_000)
    await status()
    expect(repo.reads).toBe(reads)
    const verified = await poll("match", true)
    expect(verified).toMatchObject({
      verification: "verified",
      verificationMeaning: expect.stringContaining("Security was not audited"),
    })
    expect(verified.sourceUrl).toContain(`https://repo.sourcify.dev/${chainId}/`)
    const link = await call("create_deploy_link", { artifactId })
    expect(link).toMatchObject({ contractName: "Proof", network: { chainId }, parameters: [] })
    expect(Object.keys(uploads[0].sources)).toEqual(["Proof.sol", "lib/Value.sol"])
    expect(called).toEqual(new Set(discovered.tools.map((t) => t.name)))
    note(
      `Every advertised tool ran (${called.size} total). A matching direct creation proof alone left source verification unchecked.`
    )
    const prior = repo.reads
    expect((await status()).verification).toBe("verified")
    expect(repo.reads).toBe(prior)
    simulation.alteredRuntime = true
    expect((await status()).status).toBe("mismatch")
    expect(simulation.sends).toBe(1)
    expect(repo.submissions).toBe(1)
    expect(simulation.publications).toBe(0)
    note(
      "Partial matches and altered dependencies were not reported as verified. Only exact Sourcify readback and matching chain evidence were. All services were local doubles."
    )
  } finally {
    httpSpy.mockRestore()
    await client.close()
    await server.stop(true)
  }
}, 60_000)
