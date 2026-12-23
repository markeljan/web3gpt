import { expect, test } from "bun:test"
import type { Hex } from "viem"
import { keccak256, toHex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { checkedSignature, requestWalletSignature, unsigned, walletRequest } from "@/lib/connect/transaction"
import { identity, login, site } from "@/test/helpers/connect"
import { httpSpy, simulation } from "@/test/helpers/connect-network"

const { authenticate } = await import("@/lib/connect/oauth")
const { prepareDeployment, review, deploymentStatus, features } = await import("@/lib/connect/deployments")
const { compile, runTests } = await import("@/lib/connect/artifacts")
const { failure } = await import("@/lib/connect/storage")
const { POST: decision } = await import("@/app/connect/decision/route")
const { POST: broadcast } = await import("@/app/connect/broadcast/route")

function browser(path: "decision" | "broadcast", body: unknown, headers: Record<string, string> = {}) {
  const request = new Request(`${site}/connect/${path}`, {
    method: "POST",
    headers: { origin: site, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
  return path === "decision" ? decision(request) : broadcast(request)
}

test("an exact owner-approved external wallet transaction is submitted once without a W3GPT key", async () => {
  try {
    delete process.env.W3GPT_CONNECT_TESTNET_KEY
    delete process.env.W3GPT_CONNECT_SEND
    delete process.env.W3GPT_CONNECT_WALLET
    const account = privateKeyToAccount(generatePrivateKey())
    const another = privateKeyToAccount(generatePrivateKey())
    const { request, access } = await login()
    const grant = await authenticate(request)
    const { artifactId } = await compile(grant, {
      chainId: 80_002,
      contractName: "WalletTest",
      source:
        "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.30; contract WalletTest { function value() public pure returns(uint){return 42;} }",
    })
    const { testId } = await runTests(grant, {
      artifactId,
      cases: [{ call: "value()", expect: "return", returns: ["42"] }],
    })
    if (!testId) {
      throw new Error("Tests failed")
    }
    const requestId = crypto.randomUUID()
    const input = { artifactId, testId, chainId: 80_002 as const, requestId, walletAddress: account.address }
    const prepare = (walletAddress = input.walletAddress) => prepareDeployment(grant, { ...input, walletAddress })
    const status = () => deploymentStatus(grant, requestId)
    expect(await prepare().catch(failure)).toMatchObject({ code: "DEPLOY_DISABLED" })
    process.env.W3GPT_CONNECT_WALLET = "testnet"
    expect(features()).toMatchObject({
      walletDeploymentEnabled: true,
      deploymentEnabled: false,
      estimationEnabled: false,
    })
    expect(await prepareDeployment(grant, { ...input, walletAddress: undefined }).catch(failure)).toMatchObject({
      code: "DEPLOY_DISABLED",
    })
    expect(await prepare(toHex(0, { size: 20 })).catch(failure)).toMatchObject({ code: "INVALID_REQUEST" })
    simulation.balance = 0n
    expect(await prepare().catch(failure)).toMatchObject({ code: "COST_LIMIT" })
    simulation.balance = 10n ** 18n
    const plan = await prepare()
    expect(plan).toMatchObject({
      signer: "wallet",
      status: "awaiting_approval",
      quote: { account: account.address, valueWei: "0", to: null },
    })
    expect(await prepare(another.address).catch(failure)).toMatchObject({ code: "REQUEST_CONFLICT" })
    const first = await review(grant.owner, requestId, "deploy")
    const second = await review(grant.owner, requestId, "deploy")
    const proof = { deploymentId: requestId, digest: first.digest, challenge: first.challenge }
    const approval = {
      ...proof,
      decision: "approve",
      action: "deploy",
      sourceSha256: first.artifact.sourceSha256,
      constructorArgsSha256: first.artifact.constructorArgsSha256,
    }
    const before = { ...proof, signedTransaction: `0x02${"ab".repeat(88)}` }
    expect((await browser("broadcast", before)).status).toBe(400)
    expect((await browser("decision", approval, access)).status).toBe(400)
    expect((await browser("decision", { ...approval, sourceSha256: toHex(1, { size: 32 }) })).status).toBe(400)
    const accepted = await browser("decision", approval)
    expect(accepted.status).toBe(200)
    const { data, status: state } = (await accepted.json()) as { data: Hex; status: string }
    expect(state).toBe("awaiting_signature")
    expect(keccak256(data)).toBe(first.artifact.initCodeHash)
    expect((await browser("decision", approval)).status).toBe(409)
    const pending = await status()
    expect(pending.status).toBe("awaiting_signature")
    expect(JSON.stringify(pending)).not.toContain(data)
    expect(JSON.stringify(await prepare())).not.toContain(data)
    expect(simulation.sends).toBe(0)

    const quote = first.quote
    const tx = unsigned(quote, data)
    const raw = await account.signTransaction(tx)
    const matches = async (candidate: string) => Boolean(await checkedSignature(quote, data, candidate))
    expect(await matches(raw)).toBe(true)
    expect(await matches(await another.signTransaction(tx))).toBe(false)
    expect(await matches(`0x02${"ab".repeat(87)}`)).toBe(false)
    const variants = [
      { chainId: 11_155_111 },
      { nonce: tx.nonce + 1 },
      { gas: tx.gas + 1n },
      { value: 1n },
      { to: account.address },
      { data: "0xdead" as Hex },
      { maxFeePerGas: tx.maxFeePerGas + 1n },
      { maxPriorityFeePerGas: tx.maxPriorityFeePerGas + 1n },
      { accessList: [{ address: account.address, storageKeys: [] }] },
    ]
    const checks = await Promise.all(
      variants.map(async (patch) => matches(await account.signTransaction({ ...tx, ...patch })))
    )
    expect(checks.every((pass) => !pass)).toBe(true)
    const methods: string[] = []
    const provider = (chain: string, address: string) => ({
      request: ({ method, params }: { method: string; params?: unknown[] }) => {
        methods.push(method)
        if (method === "eth_requestAccounts") {
          return Promise.resolve([address])
        }
        if (method === "eth_chainId") {
          return Promise.resolve(chain)
        }
        if (
          method !== "eth_signTransaction" ||
          JSON.stringify(params) !== JSON.stringify([walletRequest(quote, data)])
        ) {
          throw new Error("Unexpected wallet request")
        }
        return Promise.resolve(raw)
      },
    })
    const current = provider(toHex(80_002), account.address)
    expect(await requestWalletSignature(current, quote, data, Date.now() - 1)).toBeNull()
    expect(await requestWalletSignature(provider("0x1", account.address), quote, data, first.expiresAt)).toBeNull()
    expect(
      await requestWalletSignature(provider(toHex(80_002), another.address), quote, data, first.expiresAt)
    ).toBeNull()
    expect(methods).not.toContain("eth_signTransaction")
    expect(Boolean(await requestWalletSignature(current, quote, data, first.expiresAt))).toBe(true)
    expect(methods.filter((m) => m === "eth_signTransaction")).toHaveLength(1)
    expect(methods).not.toContain("eth_sendTransaction")
    const signed = { ...proof, signedTransaction: raw }
    expect((await browser("broadcast", signed, access)).status).toBe(400)
    expect((await browser("broadcast", signed, { origin: "https://bad.invalid" })).status).toBe(403)
    identity.user = null
    expect((await browser("broadcast", signed)).status).toBe(401)
    identity.user = "999"
    expect((await browser("broadcast", signed)).status).toBe(404)
    identity.user = "123"
    expect((await browser("broadcast", { ...signed, challenge: second.challenge })).status).toBe(400)
    const wrong = await another.signTransaction(tx)
    const mismatch = await browser("broadcast", { ...proof, signedTransaction: wrong })
    expect(mismatch.status).toBe(400)
    const body = await mismatch.text()
    expect(body).toContain("INVALID_SIGNATURE")
    expect(body.includes(wrong) || body.includes(data)).toBe(false)
    simulation.nonce = 1
    expect((await browser("broadcast", signed)).status).toBe(400)
    simulation.nonce = 0
    expect(simulation.sends).toBe(0)
    const attempts = await Promise.all([browser("broadcast", signed), browser("broadcast", signed)])
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 409])
    expect(simulation.sends).toBe(1)
    const sent = await status()
    expect(sent).toMatchObject({ status: "pending", transactionHash: keccak256(raw) })
    expect(JSON.stringify(sent).includes(raw) || JSON.stringify(sent).includes(data)).toBe(false)
    simulation.receiptVisible = true
    expect(await status()).toMatchObject({ status: "confirmed", verification: "unrequested" })
    expect(simulation.publications).toBe(0)
  } finally {
    httpSpy.mockRestore()
  }
}, 60_000)
