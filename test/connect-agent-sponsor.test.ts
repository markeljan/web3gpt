import { expect, test } from "bun:test"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { fakeStore, login, site } from "@/test/helpers/connect"
import { httpSpy, simulation } from "@/test/helpers/connect-network"

const { POST: mcp } = await import("@/app/mcp/route")
const { POST: decision } = await import("@/app/connect/decision/route")
const { authenticate } = await import("@/lib/connect/oauth")
const { features, prepareDeployment, review, deploymentStatus, requestVerification, statusForOwner } = await import(
  "@/lib/connect/deployments"
)
const { compile, runTests } = await import("@/lib/connect/artifacts")
const { failure } = await import("@/lib/connect/storage")
const { previewInput } = await import("@/lib/connect/schema")
const { agentSepolia, reserveAgentNonce } = await import("@/lib/solidity/agent-deployer")

function browser(body: object, headers: Record<string, string> = {}) {
  return decision(
    new Request(`${site}/connect/decision`, {
      method: "POST",
      headers: { origin: site, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    })
  )
}

test("explicit W3GPT sponsorship is pinned to production Sepolia and the owner's exact reviewed creation", async () => {
  const client = new Client({ name: "sponsor-test", version: "1" })
  const ephemeral = generatePrivateKey()
  const { address } = privateKeyToAccount(ephemeral)
  const other = privateKeyToAccount(generatePrivateKey()).address
  try {
    simulation.chainId = agentSepolia
    process.env.W3GPT_CONNECT_SEPOLIA_RPC_URL = "https://rpc.invalid"
    delete process.env.W3GPT_CONNECT_SEND
    delete process.env.W3GPT_CONNECT_TESTNET_KEY
    delete process.env.W3GPT_CONNECT_AGENT_SEPOLIA
    process.env.DEPLOYER_PRIVATE_KEY = ephemeral.slice(2)
    process.env.VERCEL_ENV = "production"
    expect(features().agentSponsor).toBeUndefined()
    process.env.W3GPT_CONNECT_AGENT_SEPOLIA = other
    expect(features().agentSponsor).toBeUndefined()
    process.env.W3GPT_CONNECT_AGENT_SEPOLIA = address
    process.env.VERCEL_ENV = "preview"
    expect(features().agentSponsor).toBeUndefined()
    process.env.VERCEL_ENV = "production"
    expect(features()).toMatchObject({
      agentSponsor: { account: address, chainId: agentSepolia, maxCostWei: "1000000000000000" },
      estimationEnabled: false,
      deploymentEnabled: false,
    })
    const { request, access } = await login()
    const grant = await authenticate(request)
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", site), {
        requestInit: { headers: access },
        fetch: (url, init) => mcp(new Request(url, init)),
      })
    )
    const { artifactId } = await compile(grant, {
      chainId: agentSepolia,
      contractName: "GasTest",
      source:
        "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.30; contract GasTest { function value() public pure returns(uint){return 42;} }",
    })
    const { testId } = await runTests(grant, {
      artifactId,
      cases: [{ call: "value()", expect: "return", returns: ["42"] }],
    })
    if (!testId) {
      throw new Error("Test fixture failed")
    }
    const requestId = crypto.randomUUID()
    const input = { artifactId, testId, chainId: agentSepolia, requestId, sponsor: "w3gpt" } as const
    const status = () => deploymentStatus(grant, requestId)
    const prepare = () => prepareDeployment(grant, input)
    expect(previewInput.safeParse({ ...input, sponsor: "other" }).success).toBe(false)
    expect(previewInput.safeParse({ ...input, valueWei: "1" }).success).toBe(false)
    expect(await prepareDeployment({ ...grant, scope: ["contracts.read"] }, input).catch(failure)).toMatchObject({
      code: "FORBIDDEN",
    })
    expect(await prepareDeployment(grant, { ...input, walletAddress: address }).catch(failure)).toMatchObject({
      code: "INVALID_REQUEST",
    })
    expect(await prepareDeployment(grant, { ...input, chainId: 80_002 }).catch(failure)).toMatchObject({
      code: "WRONG_CHAIN",
    })
    expect(await prepareDeployment(grant, { ...input, sponsor: undefined }).catch(failure)).toMatchObject({
      code: "DEPLOY_DISABLED",
    })
    process.env.W3GPT_CONNECT_AGENT_SEPOLIA = other
    expect(await prepare().catch(failure)).toMatchObject({ code: "DEPLOY_DISABLED" })
    process.env.W3GPT_CONNECT_AGENT_SEPOLIA = address
    simulation.gas = 500_000
    expect(await prepare().catch(failure)).toMatchObject({ code: "COST_LIMIT" })
    simulation.gas = 310_000
    const capped = await prepareDeployment(grant, { ...input, requestId: crypto.randomUUID() })
    expect(BigInt(capped.quote.maxCostWei)).toBeLessThanOrEqual(1_000_000_000_000_000n)
    expect(BigInt(capped.quote.maxFeePerGas)).toBe(1_000_000_000_000_000n / BigInt(capped.quote.gas))
    simulation.gas = 150_000
    simulation.balance = 450_000_000_000_000n
    const balanceLimited = await prepareDeployment(grant, { ...input, requestId: crypto.randomUUID() })
    expect(BigInt(balanceLimited.quote.maxCostWei)).toBe(simulation.balance)
    simulation.balance = 10n ** 18n
    const plan = await prepare()
    expect(plan.quote.maxFeePerGas).toBe("3400000000")
    expect(plan.quote.maxPriorityFeePerGas).toBe("1000000000")
    expect(plan).toMatchObject({
      sponsor: "w3gpt",
      signer: "sponsored",
      status: "awaiting_approval",
      quote: { account: address, nonce: 0, chainId: agentSepolia, to: null, valueWei: "0" },
    })
    expect(JSON.stringify(plan)).not.toContain(ephemeral.slice(2))
    expect(await prepare()).toEqual(plan)
    expect(await prepareDeployment(grant, { ...input, sponsor: undefined }).catch(failure)).toMatchObject({
      code: "REQUEST_CONFLICT",
    })
    const approval = async (id: string) => {
      const item = await review(grant.owner, id, "deploy")
      expect(item.enabled).toBe(true)
      return {
        deploymentId: id,
        action: "deploy",
        decision: "approve",
        digest: item.digest,
        challenge: item.challenge,
        sourceSha256: item.artifact.sourceSha256,
        constructorArgsSha256: item.artifact.constructorArgsSha256,
      }
    }
    const allow = await approval(requestId)
    expect((await browser(allow, access)).status).toBe(400)
    process.env.W3GPT_CONNECT_AGENT_SEPOLIA = other
    expect((await review(grant.owner, requestId, "deploy")).enabled).toBe(false)
    expect((await browser(allow)).ok).toBe(false)
    process.env.W3GPT_CONNECT_AGENT_SEPOLIA = address
    // Only a complete preflight may close the request as an unsent quote.
    expect(await status()).toMatchObject({ status: "awaiting_approval" })
    const mismatch = await browser({ ...allow, sourceSha256: `0x${"0".repeat(64)}` })
    expect(await mismatch.json()).toMatchObject({ code: "STALE_PLAN" })
    simulation.chainId = 1
    expect(await (await browser(allow)).json()).toMatchObject({ code: "WRONG_CHAIN" })
    simulation.chainId = agentSepolia
    expect(await status()).toEqual(plan)

    const stale = async (reason: string, change: () => void) => {
      const id = crypto.randomUUID()
      const args = { ...input, requestId: id }
      const quote = await prepareDeployment(grant, args)
      const first = await approval(id)
      const second = await approval(id)
      change()
      const attempts = await Promise.all([browser(first), browser(second)])
      expect(attempts.map((r) => r.status).sort()).toEqual([400, 409])
      const closed = await attempts.find((r) => r.status === 400)?.json()
      expect(closed).toMatchObject({
        code: "STALE_PLAN",
        status: "expired",
        expiryReason: reason,
        retryable: false,
        deploymentId: id,
      })
      expect(closed.message).toContain("Nothing was signed or sent")
      const record = await deploymentStatus(grant, id)
      expect(record).toMatchObject({ status: "expired", expiryReason: reason, quote: quote.quote })
      expect(record).not.toHaveProperty("transactionHash")
      expect(record).not.toHaveProperty("approvalUrl")
      expect(await statusForOwner(grant.owner, id)).toEqual(record)
      const result = await client.callTool({ name: "deployment_status", arguments: { deploymentId: id } })
      expect(result.isError).not.toBe(true)
      expect(result.structuredContent).toEqual(record)
      expect(await prepareDeployment(grant, args)).toEqual(record)
      expect(await review(grant.owner, id, "deploy").catch(failure)).toMatchObject({ code: "ALREADY_USED" })
      expect(await requestVerification(grant, id).catch(failure)).toMatchObject({ code: "NOT_CONFIRMED" })
      // Recovering market conditions cannot resurrect this request or either browser tab.
      simulation.nonce = 0
      simulation.gas = 150_000
      simulation.baseFeePerGas = 1_000_000_000n
      expect((await browser(first)).status).toBe(409)
      expect(await deploymentStatus(grant, id)).toEqual(record)
      expect(simulation.sends).toBe(0)
      expect(simulation.publications).toBe(0)
    }
    await stale("nonce_changed", () => {
      simulation.nonce = 1
    })
    await stale("gas_limit_exceeded", () => {
      simulation.gas = 200_000
    })
    await stale("fee_cap_exceeded", () => {
      simulation.baseFeePerGas = 2_100_000_000n
    })
    // A rise within the original cap needs no repricing or change to the intent.
    simulation.baseFeePerGas = 1_600_000_000n
    expect(await prepare()).toEqual(plan)
    expect(simulation.sends).toBe(0)
    expect((await browser(allow)).ok).toBe(true)
    expect((await browser(allow)).status).toBe(409)
    expect(simulation.sends).toBe(1)
    expect(fakeStore.keys().some((key) => key.startsWith(`ratelimit:deploy:testnet:user:${grant.owner}:`))).toBe(true)
    expect(await reserveAgentNonce(address, 0)).toBe(false)
    expect(await status()).toMatchObject({ status: "pending" })
    expect(await requestVerification(grant, requestId).catch(failure)).toMatchObject({ code: "NOT_CONFIRMED" })
    simulation.receiptVisible = true
    expect(await status()).toMatchObject({ status: "confirmed", verification: "unrequested" })
    expect(simulation.publications).toBe(0)
    // Simulate a web deployment winning the next pending nonce while Connect is open.
    simulation.nonce = 1
    simulation.baseFeePerGas = 1_000_000_000n
    const next = crypto.randomUUID()
    await prepareDeployment(grant, { ...input, requestId: next })
    const another = await approval(next)
    expect(await reserveAgentNonce(other, 1)).toBe(false)
    expect(await reserveAgentNonce(address, 1)).toBe(true)
    expect((await browser(another)).status).toBe(409)
    const locked = await deploymentStatus(grant, next)
    expect(locked).toMatchObject({ status: "unknown", retryable: false })
    expect(locked).not.toHaveProperty("expiryReason")
    expect(simulation.sends).toBe(1)
  } finally {
    await client.close()
    httpSpy.mockRestore()
    delete process.env.DEPLOYER_PRIVATE_KEY
    delete process.env.W3GPT_CONNECT_AGENT_SEPOLIA
    delete process.env.VERCEL_ENV
  }
}, 30_000)
