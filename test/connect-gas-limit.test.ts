import { afterAll, expect, test } from "bun:test"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import "@/test/helpers/connect"
import { httpSpy, simulation } from "@/test/helpers/connect-network"

const { agentCostCap, estimate } = await import("@/lib/connect/chain")
const { failure } = await import("@/lib/connect/storage")
const { agentSepolia } = await import("@/lib/solidity/agent-deployer")

// Sepolia's own estimate for creating an OpenZeppelin ERC-20 after the Glamsterdam
// upgrade. The same bytecode takes 552,349 gas under the rules from before it.
const token = 3_428_129
const amoy = 80_002
const key = generatePrivateKey()
const { address } = privateKeyToAccount(key)

process.env.W3GPT_CONNECT_WALLET = "testnet"
process.env.W3GPT_CONNECT_SEPOLIA_RPC_URL = "https://rpc.invalid"
process.env.W3GPT_CONNECT_AGENT_SEPOLIA = address
process.env.DEPLOYER_PRIVATE_KEY = key.slice(2)
process.env.VERCEL_ENV = "production"

function preview(chainId: number, gas: number, sponsor?: "w3gpt") {
  simulation.chainId = chainId
  simulation.gas = gas
  return estimate(chainId, "0x00", sponsor ? undefined : address, sponsor).catch(failure)
}
function price(baseFeePerGas: bigint) {
  simulation.baseFeePerGas = baseFeePerGas
  simulation.priorityFeePerGas = 2n
}

afterAll(() => {
  httpSpy.mockRestore()
  for (const name of ["W3GPT_CONNECT_WALLET", "W3GPT_CONNECT_AGENT_SEPOLIA", "DEPLOYER_PRIVATE_KEY", "VERCEL_ENV"]) {
    delete process.env[name]
  }
})

test("the gas limit fits a token on Sepolia and stays at 3,000,000 on Amoy", async () => {
  price(3_500_000n)
  expect(await preview(agentSepolia, token)).toMatchObject({ gas: "4285161" })
  expect(await preview(agentSepolia, 16_000_000)).toMatchObject({ gas: "20000000" })
  expect(await preview(agentSepolia, 16_000_001)).toMatchObject({ code: "COST_LIMIT" })
  expect(await preview(amoy, 2_400_000)).toMatchObject({ gas: "3000000" })
  expect(await preview(amoy, 2_400_001)).toMatchObject({ code: "COST_LIMIT" })
})

test("W3GPT's ceiling per deployment holds however much gas a contract needs", async () => {
  price(3_500_000n)
  expect(await preview(agentSepolia, token, "w3gpt")).toMatchObject({ gas: "4285161" })
  // At 0.2 gwei the token could cost 0.00103 test ETH. W3GPT refuses, the person's own wallet may pay it.
  price(200_000_000n)
  expect(await preview(agentSepolia, token, "w3gpt")).toMatchObject({ code: "COST_LIMIT" })
  expect(await preview(agentSepolia, token)).toMatchObject({ gas: "4285161" })
  // The largest deployment gets less room for fee movement instead of a higher ceiling.
  price(40_000_000n)
  expect(await preview(agentSepolia, 16_000_000, "w3gpt")).toMatchObject({
    gas: "20000000",
    maxCostWei: String(agentCostCap),
  })
})
