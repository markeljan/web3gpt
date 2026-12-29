import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { Address, Hash } from "viem"
import { sepolia } from "viem/chains"

// What a person learns about a deployment from their own wallet. Nothing takes a sent
// transaction back, so each later step can fail without hiding what is already known.

const account: Address = "0x1111111111111111111111111111111111111111"
const contract: Address = "0x2222222222222222222222222222222222222222"
const hub: Address = "0x3333333333333333333333333333333333333333"
const sentHash: Hash = `0x${"ab".repeat(32)}`
const minedHash: Hash = `0x${"cd".repeat(32)}`

type Receipt = { contractAddress: Address | null; status: string; to: Address | null; transactionHash: Hash }
const created: Receipt = { contractAddress: contract, status: "success", to: null, transactionHash: sentHash }
const chain = {
  sends: 0,
  receipt: () => Promise.resolve(created),
}
const client = {
  deployContract: () => {
    chain.sends += 1
    return Promise.resolve(sentHash)
  },
  estimateContractGas: () => Promise.resolve(100_000n),
  estimateGas: () => Promise.resolve(100_000n),
  waitForTransactionReceipt: () => chain.receipt(),
  writeContract: () => {
    chain.sends += 1
    return Promise.resolve(sentHash)
  },
}
mock.module("wagmi", () => ({
  useAccount: () => ({ address: account, chain: sepolia, chainId: sepolia.id }),
  usePublicClient: () => client,
  useWalletClient: () => ({ data: { extend: () => client } }),
}))
const errors: string[] = []
mock.module("sonner", () => ({
  toast: {
    dismiss: () => undefined,
    error: (message: string) => errors.push(message),
    info: () => undefined,
    loading: () => 1,
    success: () => undefined,
  },
}))

const server = { agentHub: null as object | null, finalize: () => new Response(), finalized: [] as string[] }
const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
  Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/prepare")) {
        const artifact = { abi: [], artifactId: "1", bytecode: "0x6000", standardJsonInput: "{}" }
        return Promise.resolve(Response.json({ ...artifact, agentHub: server.agentHub }))
      }
      server.finalized.push(JSON.parse(String(init?.body)).deployHash)
      return Promise.resolve(server.finalize())
    },
    { preconnect: globalThis.fetch.preconnect }
  )
)
afterAll(() => fetchSpy.mockRestore())

const { useWalletDeploy } = await import("@/lib/hooks/use-wallet-deploy")
const { DeployResult } = await import("@/components/deploy-link/deploy-result")

beforeEach(() => {
  Object.assign(chain, { receipt: () => Promise.resolve(created), sends: 0 })
  Object.assign(server, {
    agentHub: null,
    finalize: () => Response.json({ ipfsUrl: "https://ipfs.example/ipfs/cid", verifyContractConfig: {} }),
    finalized: [],
  })
  errors.length = 0
})

type Deploy = ReturnType<typeof useWalletDeploy>["deploy"]
const hook: { deploy?: Deploy } = {}
const keep = (current: Deploy) => {
  hook.deploy = current
}
function Probe() {
  keep(useWalletDeploy().deploy)
  return null
}

/** Deploys the way the page does, and returns what the hook answers and what the page then shows. */
async function deploy() {
  renderToStaticMarkup(<Probe />)
  const contractFile = { contractName: "Vault", exact: true, sourceCode: "contract Vault {}" }
  const result = await hook.deploy?.({ ...contractFile, args: () => [] })
  return { page: result ? renderToStaticMarkup(<DeployResult deployed={result} name="Vault" />) : "", result }
}

test("a recorded deployment shows its address and all three links", async () => {
  const { page, result } = await deploy()
  expect(result).toMatchObject({ chainId: sepolia.id, contractAddress: contract, transactionHash: sentHash })
  expect(page).toContain("Vault is deployed on Sepolia")
  expect(page).toContain(contract)
  expect(page.match(/<a /gu)).toHaveLength(3)
  expect(page).not.toContain("could not record")
  expect(errors).toEqual([])
})

test("a contract that W3GPT could not record still shows its address", async () => {
  server.finalize = () => Response.json({ error: "Failed to upload contract artifacts to IPFS" }, { status: 500 })
  const { page, result } = await deploy()
  expect(result).toMatchObject({ contractAddress: contract, transactionHash: sentHash })
  expect(result).not.toHaveProperty("ipfsUrl")
  expect(page).toContain("Vault is deployed on Sepolia")
  expect(page).toContain(contract)
  expect(page).toContain("could not record this deployment")
  expect(page.match(/<a /gu)).toHaveLength(2)
  expect(errors).toEqual(["Failed to upload contract artifacts to IPFS"])
  expect(chain.sends).toBe(1)
})

test("a transaction without a receipt is shown, with the advice to look at it first", async () => {
  chain.receipt = () => Promise.reject(new Error("Timed out while waiting for the transaction"))
  const { page, result } = await deploy()
  expect(result).toMatchObject({ transactionHash: sentHash })
  expect(page).toContain("Look at the transaction before you deploy again")
  expect(page).toContain(`/tx/${sentHash}`)
  expect(page).not.toContain("is deployed on")
  expect(server.finalized).toEqual([])
})

test("a failed transaction leaves nothing to show", async () => {
  chain.receipt = () => Promise.resolve({ ...created, status: "reverted" })
  expect((await deploy()).result).toBeUndefined()
  expect(errors).toEqual([expect.stringContaining("there is no contract")])
})

test("a transaction that the wallet sped up is recorded under the hash that was mined", async () => {
  chain.receipt = () => Promise.resolve({ ...created, transactionHash: minedHash })
  const { page, result } = await deploy()
  expect(result).toMatchObject({ contractAddress: contract, transactionHash: minedHash })
  expect(page).toContain(`/tx/${minedHash}`)
  expect(server.finalized).toEqual([minedHash])
})

test("a launch counts only if the hub got the transaction, not when the wallet cancelled it", async () => {
  server.agentHub = { address: hub, agentId: null, launchPath: "factory" }
  chain.receipt = () => Promise.resolve({ ...created, contractAddress: null, to: hub })
  const launched = await deploy()
  expect(launched.result?.contractAddress).toStartWith("0x")
  expect(launched.page).toContain("Vault is deployed on Sepolia")

  chain.receipt = () => Promise.resolve({ ...created, contractAddress: null, to: account, transactionHash: minedHash })
  const cancelled = await deploy()
  expect(cancelled.result).toMatchObject({ transactionHash: minedHash })
  expect(cancelled.result).not.toHaveProperty("contractAddress")
  expect(cancelled.page).not.toContain("is deployed on")
  expect(server.finalized).toEqual([sentHash])
})
