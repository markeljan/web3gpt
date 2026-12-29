import { mock, spyOn } from "bun:test"
import { deepStrictEqual } from "node:assert/strict"
import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common"
import { createEVM } from "@ethereumjs/evm"
import { bytesToHex, createAccount, createAddressFromString, hexToBytes } from "@ethereumjs/util"
import type { Address, Hex } from "viem"
import { keccak256, parseTransaction, recoverTransactionAddress, toHex, zeroAddress } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { fakeStore } from "@/test/helpers/connect"

// Stands in for W3GPT's wallet. New for each run and unfunded. Transport is captured
// before the real handlers are loaded. Any unrecognized destination fails without a
// network call.
const signingKey = generatePrivateKey()
export const deployer = privateKeyToAccount(signingKey).address
process.env.DEPLOYER_PRIVATE_KEY = signingKey.slice(2)
process.env.W3GPT_CONNECT_AGENT = deployer
process.env.VERCEL_ENV = "production"
process.env.W3GPT_CONNECT_VERIFY = "etherscan"
process.env.ETHERSCAN_API_KEY = "mock-only"

type Endpoints = {
  /** Those that exist. */
  hosts: string[]
  asked: { host: string; method: string }[]
  /** Runs before each answer. If it returns true, that endpoint gives none. */
  refuse?: (host: string, method: string) => boolean
}
const ownEndpoint = "rpc.invalid"
export const endpoints: Endpoints = { hosts: [ownEndpoint], asked: [] }
/** One endpoint that the operator chose, or the public ones when these hosts are given. */
export function setEndpoints(hosts?: string[]) {
  Object.assign(endpoints, { hosts: hosts ?? [ownEndpoint], asked: [], refuse: undefined })
  for (const name of ["POLYGON_AMOY_RPC_URL", "W3GPT_CONNECT_SEPOLIA_RPC_URL"]) {
    if (hosts) {
      delete process.env[name]
    } else {
      process.env[name] = `https://${ownEndpoint}`
    }
  }
}
setEndpoints()

// Waiting takes no time in these tests. `onPause` can change what the network says next.
export const waiting: { count: number; onPause?: (count: number) => void } = { count: 0 }
mock.module("@/lib/pause", () => ({
  pause: (milliseconds: number) => {
    fakeStore.advance(milliseconds)
    waiting.count += 1
    waiting.onPause?.(waiting.count)
    return Promise.resolve()
  },
}))

const blockHash = keccak256("0x0123")
const blockNumber = "0x10"
const gasPrice = toHex(1_000_000_000n)
const block = {
  number: blockNumber,
  hash: blockHash,
  baseFeePerGas: gasPrice,
  timestamp: "0x1",
  transactions: [],
  gasLimit: "0x1000000",
  gasUsed: "0x1000",
}
type Simulation = {
  chainId: number
  baseFeePerGas: bigint
  priorityFeePerGas: bigint
  gas: number
  /** The next nonce, with pending transactions counted. Goes up with each one that is sent. */
  nonce: number
  balance: bigint
  sends: number
  publications: number
  receiptVisible: boolean
  /** The network takes the transaction, but its answer gets lost. */
  ambiguous: boolean
  /** The transaction never reaches the network, and neither does an answer come back. */
  lost: boolean
  /** The node that answers dropped the transaction, but others still have it waiting. */
  forgotten: boolean
  /** What comes from a node that is a block behind the one with the receipt. */
  behind?: "code" | "transaction"
  creationReverts: boolean
  alteredRuntime: boolean
  alteredInput: boolean
  revert: boolean
  reorg: boolean
  verification: "pending" | "pass" | "fail" | "otherSource" | "similar"
}
const initial: Simulation = {
  chainId: 80_002,
  baseFeePerGas: 1_000_000_000n,
  priorityFeePerGas: 1_000_000_000n,
  gas: 150_000,
  nonce: 0,
  balance: 10n ** 18n,
  sends: 0,
  publications: 0,
  receiptVisible: false,
  ambiguous: false,
  lost: false,
  forgotten: false,
  behind: undefined,
  creationReverts: false,
  alteredRuntime: false,
  alteredInput: false,
  revert: false,
  reorg: false,
  verification: "pending",
}
export const simulation: Simulation = { ...initial }

let deployedEvm: Awaited<ReturnType<typeof createEVM>> | undefined
let runtime: Hex = "0x"
let address = ""
let transaction: Record<string, unknown> = {}
type Sent = { nonce: number; transaction: typeof transaction; receipt: Record<string, unknown> }
const sent = new Map<string, Sent>()
let published = ""
let compilerVersion = ""
let contractName = ""

async function accept(raw: `0x02${string}`) {
  simulation.sends += 1
  const tx = parseTransaction(raw)
  const from = await recoverTransactionAddress({ serializedTransaction: raw })
  const { nonce = 0 } = tx
  if (tx.to || tx.value || tx.chainId !== simulation.chainId || !tx.data || tx.type !== "eip1559") {
    throw new Error("Unexpected signed payload")
  }
  if (nonce < simulation.nonce) {
    throw new Error("nonce too low")
  }
  if (simulation.lost) {
    throw new Error("PRIVATE_TRANSPORT_ERROR")
  }
  const caller = createAddressFromString(from)
  const common = createCustomCommon({ chainId: simulation.chainId }, Mainnet, { hardfork: Hardfork.Cancun })
  const evm = await createEVM({ common })
  await evm.stateManager.putAccount(caller, createAccount({ nonce: BigInt(nonce) }))
  const created = await evm.runCall({ origin: caller, caller, data: hexToBytes(tx.data), gasLimit: tx.gas })
  if (!created.createdAddress || created.execResult.exceptionError) {
    throw new Error("EVM creation failed")
  }
  deployedEvm = evm
  address = created.createdAddress.toString()
  runtime = bytesToHex(await evm.stateManager.getCode(created.createdAddress))
  const hash = keccak256(raw)
  const shared = { blockHash, blockNumber, from, to: null, type: "0x2", transactionIndex: "0x0" }
  transaction = {
    ...shared,
    hash,
    nonce: toHex(nonce),
    value: "0x0",
    gas: toHex(tx.gas ?? 0n),
    input: tx.data,
    chainId: toHex(tx.chainId),
    maxFeePerGas: toHex(tx.maxFeePerGas ?? 0n),
    maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas ?? 0n),
  }
  const receipt = {
    ...shared,
    contractAddress: address,
    transactionHash: hash,
    cumulativeGasUsed: "0x16000",
    gasUsed: "0x16000",
    effectiveGasPrice: gasPrice,
    logs: [],
    logsBloom: toHex(0, { size: 256 }),
  }
  sent.set(hash, { nonce, receipt, transaction })
  simulation.nonce = nonce + 1
  if (simulation.ambiguous) {
    throw new Error("PRIVATE_TRANSPORT_ERROR")
  }
  return hash
}

/** Starts over with an empty chain, for test files with several tests. */
export function resetNetwork(chainId = initial.chainId) {
  Object.assign(simulation, initial, { chainId })
  sent.clear()
  waiting.count = 0
  waiting.onPause = undefined
  setEndpoints()
}

// Read the actual storage left by the most recent synthetic creation. No RPC
// request leaves this module, and calls cannot modify contract state.
export async function readLocalCreation(to: Address, from: Address, data: Hex) {
  if (!(deployedEvm && simulation.receiptVisible) || simulation.revert || address !== to.toLowerCase()) {
    throw new Error("No matching synthetic creation")
  }
  const caller = createAddressFromString(from)
  const { execResult } = await deployedEvm.runCall({
    to: createAddressFromString(to),
    origin: caller,
    caller,
    data: hexToBytes(data),
    isStatic: true,
    gasLimit: 500_000n,
  })
  return { reverted: Boolean(execResult.exceptionError), data: bytesToHex(execResult.returnValue) }
}

const tipHash = keccak256("0x9999")
export const views = {
  calls: 0,
  pinnedCode: 0,
  mode: "ok" as
    | "ok"
    | "changedCode"
    | "unavailable"
    | "invalidPadding"
    | "trailingData"
    | "staleBlock"
    | "reorgDuringRead",
}
type Pin = { blockHash: string; requireCanonical: boolean }
function pinned(blockId: Pin) {
  const expected = blockId.blockHash === tipHash ? tipHash : blockHash
  deepStrictEqual(blockId, { blockHash: expected, requireCanonical: true })
}
async function readValue(params: [{ to: Address; data: Hex }, Pin]) {
  const [tx, id] = params
  pinned(id)
  deepStrictEqual({ ...tx, to: tx.to.toLowerCase() }, { to: address, data: tx.data, gas: "0x493e0", from: zeroAddress })
  views.calls += 1
  if (views.mode === "unavailable") {
    throw new Error("PRIVATE_RPC_FAILURE")
  }
  const value = await readLocalCreation(tx.to, zeroAddress, tx.data)
  if (value.reverted) {
    throw new Error("PRIVATE_REVERT_DATA")
  }
  if (views.mode === "reorgDuringRead") {
    simulation.reorg = true
  }
  if (views.mode === "invalidPadding") {
    return toHex(2, { size: 32 })
  }
  return views.mode === "trailingData" ? `${value.data}ff` : value.data
}

// Without receipts nothing is mined, so the oldest sent transaction is still the next one.
const minedCount = () =>
  simulation.receiptVisible
    ? simulation.nonce
    : Math.min(simulation.nonce, ...Array.from(sent.values(), (s) => s.nonce))

function lookup(hash: Hex) {
  const found = sent.get(hash)?.transaction
  if (!found || simulation.forgotten) {
    return null
  }
  return {
    ...found,
    ...(simulation.behind === "transaction" ? { blockHash: null, blockNumber: null, transactionIndex: null } : {}),
    ...(simulation.alteredInput ? { input: "0xdead" } : {}),
  }
}

class RpcRefusal extends Error {}

function rpc(method: string, params: Hex[]) {
  switch (method) {
    case "eth_chainId":
      return toHex(simulation.chainId)
    case "eth_getBalance":
      return toHex(simulation.balance)
    case "eth_getTransactionCount":
      return toHex(String(params[1]) === "latest" ? minedCount() : simulation.nonce)
    case "eth_maxPriorityFeePerGas":
      return toHex(simulation.priorityFeePerGas)
    case "eth_gasPrice":
      return gasPrice
    case "eth_estimateGas":
      if (simulation.creationReverts) {
        throw new RpcRefusal("execution reverted: PRIVATE_REASON")
      }
      return toHex(simulation.gas)
    case "eth_blockNumber":
      return "0x11"
    case "eth_getBlockByNumber":
      return {
        ...block,
        baseFeePerGas: toHex(simulation.baseFeePerGas),
        hash: simulation.reorg ? keccak256("0x1111") : block.hash,
        ...(String(params[0]) === "latest"
          ? { hash: tipHash, number: views.mode === "staleBlock" ? "0x0f" : "0x11" }
          : {}),
      }
    case "eth_getCode":
      if (params[0]?.toLowerCase() !== address || simulation.behind === "code") {
        return "0x"
      }
      return simulation.alteredRuntime ? "0xabcd" : runtime
    case "eth_sendRawTransaction":
      return accept(params[0] as `0x02${string}`)
    case "eth_getTransactionByHash":
      return lookup(params[0])
    case "eth_getTransactionReceipt": {
      const receipt = simulation.receiptVisible && sent.get(params[0])?.receipt
      return receipt ? { ...receipt, status: simulation.revert ? "0x0" : "0x1" } : null
    }
    default:
      throw new Error("Unimplemented local RPC method")
  }
}

export const localFetch = globalThis.fetch
export const httpSpy = spyOn(globalThis, "fetch").mockImplementation(
  Object.assign(
    async (input: RequestInfo | URL, options?: RequestInit) => {
      const { hostname: host } = new URL(input instanceof Request ? input.url : String(input))
      const { id, method, params } = JSON.parse(String(options?.body))
      endpoints.asked.push({ host, method })
      if (!endpoints.hosts.includes(host)) {
        throw new Error("Unexpected outbound network")
      }
      if (endpoints.refuse?.(host, method)) {
        throw new Error("PRIVATE_TRANSPORT_ERROR")
      }
      if (method === "eth_getCode" && typeof params[1] === "object") {
        pinned(params[1])
        views.pinnedCode += 1
        if (views.mode === "changedCode") {
          return Response.json({ jsonrpc: "2.0", id, result: "0xabcd" })
        }
      }
      try {
        const result = method === "eth_call" ? await readValue(params) : await rpc(method, params)
        return Response.json({ jsonrpc: "2.0", id, result })
      } catch (error) {
        if (error instanceof RpcRefusal) {
          return Response.json({ jsonrpc: "2.0", id, error: { code: 3, message: error.message } })
        }
        throw error
      }
    },
    { preconnect: localFetch.preconnect }
  )
)

export const repo = {
  /** "absent" has no public record yet. With "silent" the answer to a submission gets lost as well. */
  mode: "pending" as "pending" | "error" | "altered" | "match" | "similar" | "busy" | "wrongTx" | "absent" | "silent",
  submissions: 0,
  reads: 0,
  /** Holds the answer to a submission back until it is done. */
  onSubmit: undefined as (() => Promise<void>) | undefined,
}
const verificationId = crypto.randomUUID()
let submitted:
  | {
      stdJsonInput: { sources: Record<string, { content: string }> }
      compilerVersion: string
      contractIdentifier: string
    }
  | undefined

// Synthetic Sourcify V2 boundary. Fail on an unexpected destination before any
// transport. Never print the submitted Standard JSON, signed bytes or ticket.
async function publication(url: URL, type: string, body?: string) {
  if (url.origin !== "https://sourcify.dev" || type !== "sourcify") {
    throw new Error("Wrong verification service")
  }
  const path = `/server/v2/${body ? "verify" : "contract"}/${simulation.chainId}/${address}`
  if (body) {
    repo.submissions += 1
    const input = JSON.parse(body)
    if (
      url.pathname.toLowerCase() !== path ||
      input.creationTransactionHash !== transaction.hash ||
      input.stdJsonInput.language !== "Solidity" ||
      input.compilerVersion !== "0.8.39+commit.ce47f2c8" ||
      input.contractIdentifier !== "Proof.sol:Proof"
    ) {
      throw new Error("Wrong artifact")
    }
    submitted = input
    await repo.onSubmit?.()
    if (repo.mode === "silent") {
      throw new Error("PRIVATE_TRANSPORT_ERROR")
    }
    return { status: 202, text: JSON.stringify({ verificationId }) }
  }
  repo.reads += 1
  if (repo.mode === "busy") {
    return { status: 429, retryAfter: "90", text: "PRIVATE_PROVIDER" }
  }
  if (url.pathname === `/server/v2/verify/${verificationId}`) {
    return {
      status: 200,
      text: JSON.stringify({
        verificationId,
        isJobCompleted: repo.mode !== "pending",
        ...(repo.mode === "error" ? { error: { message: "PRIVATE_PROVIDER" } } : {}),
      }),
    }
  }
  if (!submitted || url.pathname.toLowerCase() !== path || !url.searchParams.get("fields")?.includes("stdJsonInput")) {
    throw new Error("Wrong readback")
  }
  if (repo.mode === "absent" || repo.mode === "silent") {
    return { status: 404, text: "PRIVATE_PROVIDER" }
  }
  const stdJsonInput = structuredClone(submitted.stdJsonInput)
  if (repo.mode === "altered") {
    stdJsonInput.sources["lib/Value.sol"].content = "PRIVATE_OTHER"
  }
  const transactionHash = repo.mode === "wrongTx" ? toHex(0, { size: 32 }) : transaction.hash
  return {
    status: 200,
    text: JSON.stringify({
      chainId: String(simulation.chainId),
      address,
      creationMatch: "exact_match",
      runtimeMatch: repo.mode === "similar" ? "match" : "exact_match",
      deployment: { transactionHash },
      compilation: {
        compilerVersion: submitted.compilerVersion,
        language: "Solidity",
        fullyQualifiedName: submitted.contractIdentifier,
      },
      stdJsonInput,
      runtimeBytecode: { onchainBytecode: runtime },
    }),
  }
}
mock.module("@/lib/connect/outbound", () => ({ rpcFetch: globalThis.fetch, boundedRequest: publication }))

function explorerRequest(chainId: number, params: URLSearchParams) {
  if (chainId !== simulation.chainId) {
    throw new Error("Wrong explorer chain")
  }
  const state = simulation.verification
  switch (params.get("action")) {
    case "verifysourcecode":
      simulation.publications += 1
      published = params.get("sourceCode") ?? ""
      compilerVersion = params.get("compilerversion") ?? ""
      contractName = params.get("contractname")?.split(":")[1] ?? ""
      if (params.get("contractaddress")?.toLowerCase() !== address || JSON.parse(published).language !== "Solidity") {
        throw new Error("Wrong verification input")
      }
      return { status: "1", result: "mock-guid-123" }
    case "checkverifystatus":
      if (state === "fail") {
        return { status: "0", result: "Fail - Unable to verify: PRIVATE_SOURCE" }
      }
      if (state === "pending") {
        return { status: "0", result: "Pending in queue" }
      }
      return { status: "1", result: "Pass - Verified" }
    case "getsourcecode":
      return {
        status: "1",
        result: [
          {
            ContractName: contractName,
            CompilerVersion: compilerVersion,
            SourceCode: state === "otherSource" ? "different" : `{${published}}`,
            SimilarMatch: state === "similar" ? address : "",
          },
        ],
      }
    default:
      throw new Error("Unexpected explorer operation")
  }
}
mock.module("@/lib/connect/explorer-http", () => ({ explorerRequest }))
