import { expect, test } from "bun:test"
import { createWalletClient, custom, toHex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import { fakeStore } from "@/test/helpers/connect"

const { reserveAgentNonce, webDeploymentSigner } = await import("@/lib/solidity/agent-deployer")

test("web deployments reserve only after preflight and cannot replace a Connect nonce", async () => {
  const ephemeral = generatePrivateKey()
  const account = privateKeyToAccount(ephemeral)
  const bytecode = "0x60006000f3"
  let revert = true
  let sends = 0
  let nonce = 10
  const hash = toHex(5, { size: 32 })
  const provider = {
    request({ method }: { method: string }) {
      if (method === "eth_chainId") {
        return Promise.resolve(toHex(sepolia.id))
      }
      if (method === "eth_getTransactionCount") {
        return Promise.resolve(toHex(nonce))
      }
      if (method === "eth_estimateGas") {
        if (revert) {
          throw new Error("Constructor reverted")
        }
        return Promise.resolve(toHex(80_000))
      }
      if (method === "eth_sendRawTransaction") {
        sends += 1
        return Promise.resolve(hash)
      }
      throw new Error("Unrecognized mock method")
    },
  }
  try {
    process.env.DEPLOYER_PRIVATE_KEY = ephemeral.slice(2)
    process.env.VERCEL_ENV = "production"
    process.env.W3GPT_CONNECT_AGENT_SEPOLIA = account.address
    const client = createWalletClient({ account, chain: sepolia, transport: custom(provider, { retryCount: 0 }) })
    const deploy = () =>
      client.deployContract({
        abi: [],
        bytecode,
        account: webDeploymentSigner(account, sepolia.id, bytecode),
        type: "eip1559",
        maxPriorityFeePerGas: 1n,
        maxFeePerGas: 30n,
      })
    expect(webDeploymentSigner(account, 80_002, bytecode) === account).toBe(true)
    expect(await deploy().catch(() => "failed")).toBe("failed")
    expect(fakeStore.keys().some((key) => key.startsWith("agent:sepolia:"))).toBe(false)
    revert = false
    expect(await deploy()).toBe(hash)
    expect(await reserveAgentNonce(account.address, nonce)).toBe(false)
    nonce += 1
    expect(await reserveAgentNonce(account.address, nonce)).toBe(true)
    expect(await deploy().catch(() => "blocked")).toBe("blocked")
    expect(sends).toBe(1)
  } finally {
    delete process.env.DEPLOYER_PRIVATE_KEY
    delete process.env.VERCEL_ENV
    delete process.env.W3GPT_CONNECT_AGENT_SEPOLIA
  }
})
