import { expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { serve } from "bun"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { keccak256 } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { Review } from "@/components/connect/review"
import type { Outcome } from "@/components/connect/status"
import { RequestStatus } from "@/components/connect/status"
import { WalletApproval } from "@/components/connect/wallet"
import { compileInput, inspectInput, testInput } from "@/lib/connect/schema"
import { unsigned } from "@/lib/connect/transaction"
import { fakeStore, handlers, login, post, site } from "@/test/helpers/connect"
import { httpSpy, localFetch, repo, simulation } from "@/test/helpers/connect-network"

const { POST, GET } = await import("@/app/mcp/route")
const { POST: decide } = await import("@/app/connect/decision/route")
const { POST: broadcast } = await import("@/app/connect/broadcast/route")
const { review } = await import("@/lib/connect/deployments")

function browser(path: "decision" | "broadcast", body: unknown) {
  const req = new Request(`${site}/connect/${path}`, {
    method: "POST",
    headers: { origin: site, "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return path === "decision" ? decide(req) : broadcast(req)
}
function accept(item: Awaited<ReturnType<typeof review>>) {
  return {
    deploymentId: item.deploymentId,
    action: item.action,
    digest: item.digest,
    challenge: item.challenge,
    decision: "approve",
    sourceSha256: item.artifact.sourceSha256,
    constructorArgsSha256: item.artifact.constructorArgsSha256,
    dependencyHashes: item.artifact.dependencies?.map((d) => d.sha256),
  }
}
function note(message: string) {
  if (process.env.W3GPT_DEMO === "1") {
    console.info(`[local wallet demo] ${message}`)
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

test("clean MCP client → Sepolia wallet consent → one send → separate Sourcify approval → exact readback", async () => {
  const chainId = 11_155_111
  simulation.chainId = chainId
  simulation.gas = 450_000
  process.env.W3GPT_CONNECT_SEPOLIA_RPC_URL = "https://rpc.invalid"
  process.env.W3GPT_CONNECT_WALLET = "testnet"
  process.env.W3GPT_CONNECT_VERIFY = "sourcify"
  delete process.env.W3GPT_CONNECT_SEND
  delete process.env.W3GPT_CONNECT_TESTNET_KEY
  delete process.env.ETHERSCAN_API_KEY
  const { access, flow, tokens } = await login()
  let refreshToken = tokens.refresh_token
  const signer = privateKeyToAccount(generatePrivateKey())
  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (req.method === "POST" ? POST(req) : GET(req)),
  })
  const client = new Client({ name: "wallet-demo", version: "1" }, { versionNegotiation: { mode: "auto" } })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", server.url), {
        requestInit: { headers: access },
        fetch: localFetch,
      })
    )
    const discovered = await client.listTools()
    expect(discovered.tools.map((t) => t.name)).not.toContain("broadcast")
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
      walletDeploymentEnabled: true,
      deploymentEnabled: false,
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
    const payload = {
      chainId,
      artifactId,
      requestId: deploymentId,
      testId: tests.testId,
      walletAddress: signer.address,
    }
    const plan = await call("prepare_deployment", payload)
    expect(plan).toMatchObject({ status: "awaiting_approval", signer: "wallet" })
    const status = () => call("deployment_status", { deploymentId })
    const publish = () => call("request_verification", { deploymentId })
    expect((await publish()).code).toBe("NOT_CONFIRMED")
    const step = await review("123", deploymentId, "deploy")
    const approval = renderToStaticMarkup(createElement(Review, { item: step }))
    for (const token of [
      "Compare the source you reviewed",
      "Compare dependency",
      "lib/Value.sol",
      "Approve and continue to wallet",
      "Max network cost",
      step.quote.account,
      step.quote.maxCostWei,
      step.artifact.artifactId,
      "11155111",
    ]) {
      expect(approval.includes(token)).toBe(true)
    }
    expect(approval.includes("PRIVATE_") || approval.includes("pragma solidity")).toBe(false)
    expect(approval.includes("disabled=")).toBe(true)
    const decision = await browser("decision", accept(step))
    const { data } = await decision.json()
    expect(keccak256(data)).toBe(step.quote.dataHash)
    const walletView = renderToStaticMarkup(createElement(WalletApproval, { item: step, data }))
    for (const token of [
      "Download unsigned JSON",
      "Request wallet signature",
      "Maximum cost",
      "Use an offline signer",
    ]) {
      expect(walletView.includes(token)).toBe(true)
    }
    expect(walletView.includes(data) || walletView.includes("Broadcast this exact transaction")).toBe(false)
    const signedTransaction = await signer.signTransaction(unsigned(step.quote, data))
    const waiting = await status()
    expect(waiting.status).toBe("awaiting_signature")
    expect(JSON.stringify(waiting).includes(data)).toBe(false)
    const signed = { deploymentId, digest: step.digest, challenge: step.challenge, signedTransaction }
    expect((await browser("broadcast", signed)).status).toBe(200)
    expect((await status()).status).toBe("pending")
    simulation.receiptVisible = true
    const confirmed = await status()
    expect(confirmed.status).toBe("confirmed")
    expect(confirmed.transactionHash).toBe(keccak256(signedTransaction))
    expect(JSON.stringify(confirmed).includes(signedTransaction)).toBe(false)
    expect(repo.submissions).toBe(0)
    note(
      "Tested a two-file build on a disposable Sepolia EVM. A synthetic owner approved, signed and sent one creation. No server signing key was used."
    )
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
    expect(await read("hasRole(bytes32,address)", [`0x${"00".repeat(32)}`, signer.address])).toMatchObject({
      returns: ["true"],
    })
    expect((await read("text()", [])).code).toBe("INVALID_READ")
    expect((await read("answer()", [])).code).toBe("INVALID_READ")
    expect((await read("check(uint256)", ["42"])).code).toBe("INVALID_READ")
    expect((await read("values(uint256)", ["-1"])).code).toBe("INVALID_READ")
    expect((await read("values(uint256)", [String(2n ** 256n)])).code).toBe("INVALID_READ")
    expect((await read("values(bool)", ["1"])).code).toBe("INVALID_READ")
    expect(repo.submissions + simulation.publications).toBe(0)
    const request = await publish()
    expect(request).toMatchObject({ verification: "awaiting_approval", verificationProvider: "sourcify" })
    const release = await review("123", deploymentId, "verify")
    const releaseView = renderToStaticMarkup(createElement(Review, { item: release }))
    expect(releaseView.includes("Sourcify") && releaseView.includes("Publish source")).toBe(true)
    expect(releaseView.includes("PRIVATE_")).toBe(false)
    expect(release.verificationProvider).toBe("sourcify")
    process.env.W3GPT_CONNECT_VERIFY = "etherscan"
    process.env.ETHERSCAN_API_KEY = "mock-only"
    expect((await browser("decision", accept(release))).status).toBe(400)
    expect(repo.submissions + simulation.publications).toBe(0)
    process.env.W3GPT_CONNECT_VERIFY = "sourcify"
    delete process.env.ETHERSCAN_API_KEY
    expect((await browser("decision", accept(release))).status).toBe(200)
    expect((await browser("decision", accept(release))).status).toBe(409)
    expect(repo.submissions).toBe(1)
    expect((await status()).verification).toBe("pending")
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
    const receiptView = renderToStaticMarkup(
      createElement(RequestStatus, { id: deploymentId, outcome: verified as Outcome })
    )
    expect(
      receiptView.includes("View verified source") &&
        receiptView.includes("No audit was performed") &&
        receiptView.includes("repo.sourcify.dev")
    ).toBe(true)
    expect(receiptView.includes(signedTransaction)).toBe(false)
    expect(verified.verification).toBe("verified")
    expect(verified.sourceUrl).toContain(`https://repo.sourcify.dev/${chainId}/`)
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
      "The separate release rejected a provider change, partial matches and altered dependencies. Only exact Sourcify readback and matching chain evidence passed. All services were local doubles."
    )
  } finally {
    httpSpy.mockRestore()
    await client.close()
    await server.stop(true)
  }
}, 60_000)
