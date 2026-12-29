import { afterAll, beforeEach, expect, test } from "bun:test"
import { fakeStore } from "@/test/helpers/connect"
import { httpSpy, resetNetwork, simulation } from "@/test/helpers/connect-network"

const { budgetOf, costInGwei, network, prepareCreation } = await import("@/lib/connect/chain")
const { failure } = await import("@/lib/connect/storage")

// Sepolia's own estimate for creating an OpenZeppelin ERC-20 after the Glamsterdam
// upgrade. The same bytecode takes 552,349 gas under the rules from before it.
const token = 3_428_129
const sepolia = 11_155_111
const amoy = 80_002
const gwei = 1_000_000_000n

beforeEach(() => fakeStore.clear())
afterAll(() => httpSpy.mockRestore())

/** What W3GPT's wallet would offer for a creation, with fees in gwei. */
function quote(chainId: number, gas: number, base: number, tip = 0) {
  resetNetwork(chainId)
  simulation.gas = gas
  simulation.baseFeePerGas = BigInt(Math.round(base * 1e9))
  simulation.priorityFeePerGas = BigInt(Math.round(tip * 1e9))
  return prepareCreation(chainId, "0x00").then(({ quote: offer }) => offer, failure)
}

test("the gas limit fits a token on Sepolia and stays at 3,000,000 on Amoy", async () => {
  expect(await quote(sepolia, token, 0.0035)).toMatchObject({ gas: "4285161" })
  expect(await quote(sepolia, 16_000_000, 0.0035)).toMatchObject({ gas: "20000000" })
  expect(await quote(sepolia, 16_000_001, 0.0035)).toMatchObject({ code: "COST_LIMIT" })
  expect(await quote(amoy, 2_400_000, 1)).toMatchObject({ gas: "3000000" })
  expect(await quote(amoy, 2_400_001, 1)).toMatchObject({ code: "COST_LIMIT" })
})

test("the ceilings leave room for the fees measured on both testnets", async () => {
  // Sepolia's base fee moved up to 0.27 gwei in the two days before 2026-12-28, and Amoy
  // asked for a tip of 94 gwei.
  expect(await quote(sepolia, token, 0.27)).toMatchObject({ gas: "4285161", maxFeePerGas: "648000000" })
  expect(await quote(amoy, 379_868, 30, 94.4)).toMatchObject({ gas: "474835", maxFeePerGas: "166400000000" })
  // A larger contract on Amoy at the same fees, close to the ceiling of 0.5 POL.
  expect(await quote(amoy, 2_400_000, 30, 94.4)).toMatchObject({ gas: "3000000", maxCostWei: "499200000000000000" })
  expect(await quote(amoy, 2_400_000, 60, 120)).toMatchObject({ code: "COST_LIMIT" })
})

test("no deployment can cost more than its ceiling, whatever happens to the fee", async () => {
  const ceiling = BigInt(network(sepolia).maxCostWei)
  expect(ceiling).toBe(5_000_000n * gwei)
  // The largest contract gets less room for fee changes instead of a higher ceiling.
  expect(await quote(sepolia, 16_000_000, 0.2)).toMatchObject({ gas: "20000000", maxCostWei: String(ceiling) })
  expect(await quote(sepolia, 16_000_000, 0.21)).toMatchObject({ code: "COST_LIMIT" })
  expect(await quote(sepolia, 60_000, 150)).toMatchObject({ code: "COST_LIMIT" })
})

test("an almost empty wallet offers what it has, and less than the estimate is refused", async () => {
  resetNetwork(sepolia)
  simulation.balance = 187_500n * 3n * gwei
  const { quote: offer } = await prepareCreation(sepolia, "0x00")
  // 2.2 gwei are needed and 3.4 would be the usual offer.
  expect(offer).toMatchObject({ gas: "187500", maxFeePerGas: "3000000000", maxCostWei: String(simulation.balance) })
  simulation.balance = 187_500n * 2n * gwei
  expect(await prepareCreation(sepolia, "0x00").catch(failure)).toMatchObject({ code: "WALLET_EMPTY" })
})

test("a day holds 50 of the most expensive deployments on Sepolia and five on Amoy, for one account 20 and two", () => {
  const largest = (chainId: number) => costInGwei(network(chainId).maxCostWei)
  const inOneDay = (chainId: number) => {
    const { daily, share } = budgetOf(chainId)
    return [daily / largest(chainId), share / largest(chainId)]
  }
  expect(inOneDay(sepolia)).toEqual([50, 20])
  expect(inOneDay(amoy)).toEqual([5, 2])
})
