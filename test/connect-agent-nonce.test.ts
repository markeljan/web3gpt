import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { createWalletClient, custom, toHex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { metis, polygonAmoy, sepolia } from "viem/chains"
import { fakeStore } from "@/test/helpers/connect"

const waiting: { onPause?: () => void } = {}
mock.module("@/lib/pause", () => ({ pause: () => Promise.resolve(waiting.onPause?.()) }))
const { connectDeployer, reserveAgentNonce, sendInTurn, webDeploymentSigner } = await import(
  "@/lib/solidity/agent-deployer"
)

const bytecode = "0x60006000f3"
const names = ["DEPLOYER_PRIVATE_KEY", "VERCEL_ENV", "W3GPT_CONNECT_AGENT", "W3GPT_CONNECT_AGENT_SEPOLIA"]
const account = privateKeyToAccount(generatePrivateKey())
const ephemeral = generatePrivateKey()
const deployer = privateKeyToAccount(ephemeral)

beforeEach(() => {
  fakeStore.clear()
  waiting.onPause = undefined
  process.env.DEPLOYER_PRIVATE_KEY = ephemeral.slice(2)
  process.env.VERCEL_ENV = "production"
  process.env.W3GPT_CONNECT_AGENT = deployer.address
})
afterEach(() => {
  for (const name of names) {
    delete process.env[name]
  }
})

function network(chain: typeof sepolia | typeof polygonAmoy) {
  const state = { nonce: 10, reverts: false as boolean, sends: 0 }
  const hash = toHex(5, { size: 32 })
  const provider = {
    request({ method }: { method: string }) {
      switch (method) {
        case "eth_chainId":
          return Promise.resolve(toHex(chain.id))
        case "eth_getTransactionCount":
          return Promise.resolve(toHex(state.nonce))
        case "eth_estimateGas":
          return state.reverts ? Promise.reject(new Error("Constructor reverted")) : Promise.resolve(toHex(80_000))
        case "eth_sendRawTransaction":
          state.sends += 1
          return Promise.resolve(hash)
        default:
          throw new Error("Unrecognized mock method")
      }
    },
  }
  const client = createWalletClient({ account: deployer, chain, transport: custom(provider, { retryCount: 0 }) })
  const deploy = () =>
    client.deployContract({
      abi: [],
      bytecode,
      account: webDeploymentSigner(deployer, chain.id, bytecode),
      type: "eip1559",
      maxPriorityFeePerGas: 1n,
      maxFeePerGas: 30n,
    })
  return { deploy, hash, state }
}
const reservations = () => fakeStore.keys().filter((key) => key.startsWith("agent:"))

test.each([
  ["Sepolia", sepolia],
  ["Polygon Amoy", polygonAmoy],
] as const)(
  "a web deployment on %s reserves its nonce after the estimate and never one that Connect holds",
  async (_name, chain) => {
    const { deploy, hash, state } = network(chain)
    state.reverts = true
    await expect(deploy()).rejects.toThrow()
    expect(reservations()).toEqual([])
    state.reverts = false
    expect(await deploy()).toBe(hash)
    expect(await reserveAgentNonce(chain.id, deployer.address, 10)).toBe(false)
    state.nonce = 11
    expect(await reserveAgentNonce(chain.id, deployer.address, 11)).toBe(true)
    await expect(deploy()).rejects.toThrow("Nothing was sent")
    expect(state.sends).toBe(1)
  }
)

test("a web deployment waits for its turn, and gives up without sending", async () => {
  const { deploy, hash, state } = network(sepolia)
  await reserveAgentNonce(sepolia.id, deployer.address, 10)
  await expect(sendInTurn(deploy)).rejects.toThrow("Nothing was sent")
  expect(state.sends).toBe(0)
  // The other deployment arrives while this one waits.
  waiting.onPause = () => {
    state.nonce = 11
  }
  expect(await sendInTurn(deploy)).toBe(hash)
  expect(state.sends).toBe(1)
  // Any other failure is final. The transaction could already be on its way.
  let attempts = 0
  const failing = () => {
    attempts += 1
    return Promise.reject(new Error("The network did not answer"))
  }
  await expect(sendInTurn(failing)).rejects.toThrow("did not answer")
  expect(attempts).toBe(1)
})

test("only the pinned account on a shared network takes part", async () => {
  // Other networks have no second sender, and other accounts no shared nonce.
  expect(webDeploymentSigner(deployer, metis.id, bytecode)).toBe(deployer)
  expect(webDeploymentSigner(account, sepolia.id, bytecode)).toBe(account)
  expect(await reserveAgentNonce(metis.id, deployer.address, 1)).toBe(false)
  expect(await reserveAgentNonce(sepolia.id, account.address, 1)).toBe(false)
  expect(await reserveAgentNonce(sepolia.id, deployer.address, -1)).toBe(false)
  expect(connectDeployer()).toBe(deployer.address)
  // The name from when only Sepolia was sponsored keeps working.
  delete process.env.W3GPT_CONNECT_AGENT
  expect(connectDeployer()).toBeNull()
  expect(webDeploymentSigner(deployer, sepolia.id, bytecode)).toBe(deployer)
  process.env.W3GPT_CONNECT_AGENT_SEPOLIA = deployer.address.toLowerCase()
  expect(connectDeployer()).toBe(deployer.address)
  process.env.W3GPT_CONNECT_AGENT_SEPOLIA = account.address
  expect(connectDeployer()).toBeNull()
})
