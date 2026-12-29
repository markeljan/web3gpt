import { expect, test } from "bun:test"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { serve } from "bun"
import { toHex } from "viem"
import { login } from "@/test/helpers/connect"
import { deployer, httpSpy, localFetch, simulation, views, waiting } from "@/test/helpers/connect-network"

const { POST, GET } = await import("@/app/mcp/route")
const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
// PRIVATE_SOURCE
contract Counter {
 uint public count;
 constructor(uint initial) { count = initial; }
 function inc() external { count++; }
}`

function note(message: string) {
  if (process.env.W3GPT_DEMO === "1") {
    console.info(`[local demo] ${message}`)
  }
}

test("sign-in → compile → disposable EVM → deployment → contract reads → verification, all from one chat", async () => {
  const { access } = await login()
  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => (request.method === "POST" ? POST(request) : GET(request)),
  })
  const client = new Client({ name: "demo", version: "1" }, { versionNegotiation: { mode: "auto" } })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", server.url), {
        requestInit: { headers: access },
        fetch: localFetch,
      })
    )
    await client.listTools()
    note("Connected with scoped OAuth and discovered W3GPT over Streamable HTTP.")
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      const text = JSON.stringify(result)
      expect(text).not.toContain("PRIVATE_")
      expect(text).not.toContain("pragma solidity")
      expect(text).not.toContain("mock-only")
      expect(text).not.toContain(access.authorization.slice(7))
      expect(text).not.toContain("mock-guid")
      return result.structuredContent as Record<string, unknown>
    }
    const input = { chainId: 80_002, contractName: "Counter", source, constructorArgs: ["41"] }
    expect((await call("compile_contract", { ...input, chainId: 137 })).code).toBe("INVALID_REQUEST")
    expect((await call("compile_contract", { ...input, source: "contract PRIVATE_SOURCE {" })).code).toBe(
      "COMPILE_ERROR"
    )
    const artifact = await call("compile_contract", input)
    expect(artifact.compilerVersion).toBe("v0.8.39+commit.ce47f2c8")
    const { artifactId } = artifact
    note(`Compiled Counter with ${artifact.compilerVersion}. Artifact ${artifactId}`)
    const abi = await call("inspect_artifact", { artifactId, section: "abi", limit: 1 })
    expect(abi.nextOffset).toBe(1)
    const fields = await call("inspect_artifact", { artifactId, section: "storage" })
    expect(fields.entries).toMatchObject([{ slot: "0", label: "count", type: "uint256", bytes: "32" }])
    const methods = await call("inspect_artifact", { artifactId, section: "methods" })
    expect(methods.entries).toContainEqual({ signature: "count()", selector: "0x06661abd" })
    const estimates = await call("inspect_artifact", { artifactId, section: "gas" })
    expect(estimates.total).toBe(2)
    note("Inspected the ABI, function selectors, storage layout, runtime size and compiler gas estimates.")
    const before = artifactId
    const updated = await call("compile_contract", { ...input, source: source.replace("inc()", "increment()") })
    const delta = await call("compare_artifacts", { before, after: updated.artifactId })
    expect(delta.changes).toMatchObject({ abi: 2, storage: 0, layoutChanged: false, source: 1 })
    expect(delta.entries).toContainEqual(expect.objectContaining({ change: "removed", key: "function inc()" }))
    note("Compared builds and caught a removed function before deployment.")
    const failed = await call("run_tests", { artifactId, cases: [{ call: "count()", expect: "revert" }] })
    expect(failed.passed).toBe(false)
    expect(failed.testId).toBeUndefined()
    const tests = await call("run_tests", {
      artifactId,
      cases: [
        { call: "inc()", expect: "success" },
        { call: "count()", expect: "return", output: toHex(42, { size: 32 }) },
      ],
    })
    expect(tests.passed).toBe(true)
    note("Confirmed 41 → 42 in a fresh local EVM. A deliberately incorrect assertion failed.")
    const deploymentId = crypto.randomUUID()
    const request = { artifactId, chainId: 80_002, testId: tests.testId, requestId: deploymentId }
    const deploy = (updates = {}) => call("deploy_contract", { ...request, ...updates })
    const status = () => call("deployment_status", { deploymentId })
    const read = (extra = {}) =>
      call("read_deployment", { deploymentId, artifactId, chainId: 80_002, call: "count()", ...extra })
    const verify = () => call("verify_contract", { deploymentId })
    expect((await deploy({ testId: toHex(0, { size: 32 }) })).code).toBe("TEST_FAILED")
    expect((await deploy({ chainId: 11_155_111 })).code).toBe("WRONG_CHAIN")
    expect((await deploy({ approve: true })).code).toBe("INVALID_REQUEST")
    simulation.chainId = 1
    expect((await deploy()).code).toBe("NETWORK_UNAVAILABLE")
    simulation.chainId = 80_002
    simulation.gas = 6_000_000
    expect((await deploy()).code).toBe("COST_LIMIT")
    simulation.gas = 150_000
    expect(await call("get_networks", {})).toMatchObject({ deploymentEnabled: true, deployer })
    process.env.W3GPT_CONNECT_VERIFY = "off"
    expect((await call("get_networks", {})).verificationEnabled).toBe(false)
    process.env.W3GPT_CONNECT_VERIFY = "etherscan"
    expect((await verify()).code).toBe("NOT_FOUND")
    expect(simulation.sends).toBe(0)
    note("Refused a mainnet, a wrong RPC, high gas and an untested build before anything was signed.")
    const pending = await deploy()
    expect(pending).toMatchObject({ status: "pending", deployer })
    expect(waiting.count).toBeGreaterThan(0)
    expect(pending.transactionUrl).toContain("/tx/0x")
    expect((await deploy({ testId: toHex(0, { size: 32 }) })).code).toBe("REQUEST_CONFLICT")
    expect((await status()).status).toBe("pending")
    expect((await read()).code).toBe("NOT_CONFIRMED")
    expect(views.calls).toBe(0)
    expect((await verify()).code).toBe("NOT_CONFIRMED")
    expect(simulation.publications).toBe(0)
    note("One call signed and sent one local transaction. No receipt means no success and no publication.")
    simulation.receiptVisible = true
    simulation.alteredRuntime = true
    expect((await status()).status).toBe("mismatch")
    simulation.alteredRuntime = false
    simulation.alteredInput = true
    expect((await status()).status).toBe("mismatch")
    simulation.alteredInput = false
    simulation.reorg = true
    expect((await status()).status).toBe("pending")
    expect((await read()).code).toBe("NOT_CONFIRMED")
    expect(views.calls).toBe(0)
    simulation.reorg = false
    simulation.revert = true
    expect((await status()).status).toBe("reverted")
    simulation.revert = false
    const recorded = await deploy()
    expect(recorded).toEqual(await status())
    expect(recorded.status).toBe("confirmed")
    expect(recorded.explorerUrl).toContain("/address/0x")
    expect(recorded.verification).toBe("unrequested")
    expect(simulation.sends).toBe(1)
    expect((await read({ call: "inc()" })).code).toBe("INVALID_READ")
    expect((await read({ call: "0x06661abd" })).code).toBe("INVALID_REQUEST")
    expect((await read({ call: "count()", args: ["PRIVATE_VALUE"] })).code).toBe("INVALID_READ")
    expect((await read({ chainId: 11_155_111 })).code).toBe("WRONG_CHAIN")
    expect((await read({ artifactId: updated.artifactId })).code).toBe("REQUEST_CONFLICT")
    expect((await read({ address: recorded.address })).code).toBe("INVALID_REQUEST")
    expect((await read({ from: recorded.address })).code).toBe("INVALID_REQUEST")
    expect((await read({ value: "1" })).code).toBe("INVALID_REQUEST")
    expect((await read({ at: "pending" })).code).toBe("INVALID_REQUEST")
    expect((await read({ rpc: "https://other.invalid" })).code).toBe("INVALID_REQUEST")
    expect(views.calls).toBe(0)
    const initial = await read()
    expect(initial).toMatchObject({
      status: "read",
      call: "count()",
      deploymentId,
      artifactId,
      chainId: 80_002,
      address: recorded.address,
      transactionHash: recorded.transactionHash,
      at: "deployment",
      blockNumber: recorded.blockNumber,
      blockHash: recorded.blockHash,
      returnTypes: ["uint256"],
      returns: ["41"],
    })
    const latest = await read({ at: "latest" })
    expect(latest).toMatchObject({ status: "read", at: "latest", blockNumber: "17", returns: ["41"] })
    expect(latest.blockHash).not.toBe(recorded.blockHash)
    expect(views.calls).toBe(2)
    expect(views.pinnedCode).toBe(2)
    views.mode = "staleBlock"
    expect((await read({ at: "latest" })).code).toBe("READ_FAILED")
    views.mode = "changedCode"
    expect((await read()).code).toBe("READ_FAILED")
    expect(views.calls).toBe(2)
    views.mode = "trailingData"
    expect((await read()).code).toBe("READ_FAILED")
    views.mode = "unavailable"
    expect((await read()).code).toBe("READ_FAILED")
    views.mode = "reorgDuringRead"
    expect((await read({ at: "latest" })).code).toBe("READ_FAILED")
    simulation.reorg = false
    views.mode = "ok"
    process.env.VERCEL_ENV = "preview"
    process.env.VERCEL_URL = "connect.example"
    expect((await read()).code).toBe("CODE_CHECK_DISABLED")
    process.env.VERCEL_ENV = "production"
    delete process.env.VERCEL_URL
    expect(simulation.sends).toBe(1)
    expect(simulation.publications).toBe(0)
    note("Read count() = 41 at the confirmed deployment block and latest block. Rejected a write and changed runtime.")
    const codeInput = { artifactId, chainId: 80_002, address: recorded.address }
    const checkCode = (extra = {}) => call("check_deployed_code", { ...codeInput, ...extra })
    const creation = { transactionHash: recorded.transactionHash }
    expect(await checkCode()).toMatchObject({
      status: "runtime_match",
      sourceVerification: "not_checked",
      runtimeHash: artifact.runtimeBytecodeHash,
    })
    expect(await checkCode(creation)).toMatchObject({
      status: "creation_match",
      confirmations: "2",
      sourceVerification: "not_checked",
    })
    expect((await checkCode({ address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" })).status).toBe("no_code")
    expect((await checkCode({ rpc: "https://attacker.invalid" })).code).toBe("INVALID_REQUEST")
    expect((await checkCode({ chainId: 11_155_111 })).code).toBe("WRONG_CHAIN")
    simulation.alteredRuntime = true
    expect((await checkCode(creation)).status).toBe("runtime_mismatch")
    simulation.alteredRuntime = false
    simulation.alteredInput = true
    expect((await checkCode(creation)).status).toBe("creation_mismatch")
    simulation.alteredInput = false
    simulation.receiptVisible = false
    expect((await checkCode(creation)).status).toBe("pending")
    simulation.receiptVisible = true
    simulation.reorg = true
    expect((await checkCode(creation)).status).toBe("pending")
    simulation.reorg = false
    expect(simulation.publications).toBe(0)
    note("Matched a testnet address and direct creation hash without sending source to the local RPC.")
    process.env.W3GPT_CONNECT_VERIFY = "off"
    expect((await verify()).code).toBe("VERIFY_DISABLED")
    process.env.W3GPT_CONNECT_VERIFY = "etherscan"
    expect((await verify()).verification).toBe("pending")
    expect(simulation.publications).toBe(1)
    // Asking again while the explorer still works on it submits nothing new.
    expect((await verify()).verification).toBe("pending")
    expect((await status()).verification).toBe("pending")
    expect(simulation.publications).toBe(1)
    simulation.verification = "fail"
    expect((await status()).verification).toBe("failed")
    simulation.verification = "otherSource"
    expect((await status()).verification).toBe("mismatch")
    simulation.verification = "similar"
    expect((await status()).verification).toBe("mismatch")
    // Only a failed submission is worth another one.
    simulation.verification = "fail"
    waiting.onPause = () => {
      simulation.verification = "pass"
    }
    const refused = await verify()
    expect(refused.verification).toBe("failed")
    expect(simulation.publications).toBe(2)
    simulation.verification = "pending"
    const verified = await verify()
    expect(verified.verification).toBe("verified")
    expect(verified.sourceUrl).toContain("#code")
    expect(verified.verificationMeaning).toContain("not audited")
    expect(await status()).toMatchObject({ status: "confirmed", verification: "verified" })
    expect(simulation.sends).toBe(1)
    expect(simulation.publications).toBe(2)
    note(
      "Published only when asked. A mock explorer failure and two false matches were not reported as verified. A full source and bytecode match was. No public RPC or explorer was used."
    )
  } finally {
    httpSpy.mockRestore()
    await client.close()
    await server.stop(true)
  }
}, 60_000)
