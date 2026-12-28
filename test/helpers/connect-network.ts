import { mock, spyOn } from "bun:test"
import { deepStrictEqual } from "node:assert/strict"
import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common"
import { createEVM } from "@ethereumjs/evm"
import { bytesToHex, createAddressFromString, hexToBytes } from "@ethereumjs/util"
import type { Address, Hex } from "viem"
import { keccak256, parseTransaction, recoverTransactionAddress, toHex, zeroAddress } from "viem"
import { generatePrivateKey } from "viem/accounts"

// Ephemeral, unfunded test identity. Transport is captured before the real
// handlers are loaded. Any unrecognized destination fails without a network call.
process.env.W3GPT_CONNECT_TESTNET_KEY = generatePrivateKey()
process.env.W3GPT_CONNECT_SEND = "testnet"
process.env.POLYGON_AMOY_RPC_URL = "https://rpc.invalid"
process.env.W3GPT_CONNECT_VERIFY = "etherscan"
process.env.ETHERSCAN_API_KEY = "mock-only"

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
  nonce: number
  balance: bigint
  sends: number
  publications: number
  receiptVisible: boolean
  ambiguous: boolean
  alteredRuntime: boolean
  alteredInput: boolean
  revert: boolean
  reorg: boolean
  verification: "pending" | "pass" | "fail" | "otherSource" | "similar"
}
export const simulation: Simulation = {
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
  alteredRuntime: false,
  alteredInput: false,
  revert: false,
  reorg: false,
  verification: "pending",
}

let deployedEvm: Awaited<ReturnType<typeof createEVM>> | undefined
let runtime: Hex = "0x"
let address = ""
let transaction: Record<string, unknown> = {}
let receipt: Record<string, unknown> = {}
let published = ""
let compilerVersion = ""
let contractName = ""

async function accept(raw: `0x02${string}`) {
  simulation.sends += 1
  const tx = parseTransaction(raw)
  const from = await recoverTransactionAddress({ serializedTransaction: raw })
  if (tx.to || tx.value || tx.chainId !== simulation.chainId || !tx.data || tx.type !== "eip1559") {
    throw new Error("Unexpected signed payload")
  }
  const caller = createAddressFromString(from)
  const common = createCustomCommon({ chainId: simulation.chainId }, Mainnet, { hardfork: Hardfork.Cancun })
  const evm = await createEVM({ common })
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
    nonce: toHex(tx.nonce ?? 0),
    value: "0x0",
    gas: toHex(tx.gas ?? 0n),
    input: tx.data,
    chainId: toHex(tx.chainId),
    maxFeePerGas: toHex(tx.maxFeePerGas ?? 0n),
    maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas ?? 0n),
  }
  receipt = {
    ...shared,
    contractAddress: address,
    transactionHash: hash,
    cumulativeGasUsed: "0x16000",
    gasUsed: "0x16000",
    effectiveGasPrice: gasPrice,
    logs: [],
    logsBloom: toHex(0, { size: 256 }),
  }
  if (simulation.ambiguous) {
    throw new Error("PRIVATE_TRANSPORT_ERROR")
  }
  return hash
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
  deepStrictEqual(tx, { to: address, data: tx.data, gas: "0x493e0", from: zeroAddress })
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

function rpc(method: string, params: Hex[]) {
  switch (method) {
    case "eth_chainId":
      return toHex(simulation.chainId)
    case "eth_getBalance":
      return toHex(simulation.balance)
    case "eth_getTransactionCount":
      return toHex(simulation.nonce)
    case "eth_maxPriorityFeePerGas":
      return toHex(simulation.priorityFeePerGas)
    case "eth_gasPrice":
      return gasPrice
    case "eth_estimateGas":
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
      if (params[0]?.toLowerCase() !== address) {
        return "0x"
      }
      return simulation.alteredRuntime ? "0xabcd" : runtime
    case "eth_sendRawTransaction":
      return accept(params[0] as `0x02${string}`)
    case "eth_getTransactionByHash":
      return simulation.alteredInput ? { ...transaction, input: "0xdead" } : transaction
    case "eth_getTransactionReceipt":
      if (!simulation.receiptVisible) {
        return null
      }
      return { ...receipt, status: simulation.revert ? "0x0" : "0x1" }
    default:
      throw new Error("Unimplemented local RPC method")
  }
}

export const localFetch = globalThis.fetch
export const httpSpy = spyOn(globalThis, "fetch").mockImplementation(
  Object.assign(
    async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.hostname !== "rpc.invalid") {
        throw new Error("Unexpected outbound network")
      }
      const { id, method, params } = JSON.parse(String(options?.body))
      if (method === "eth_getCode" && typeof params[1] === "object") {
        pinned(params[1])
        views.pinnedCode += 1
        if (views.mode === "changedCode") {
          return Response.json({ jsonrpc: "2.0", id, result: "0xabcd" })
        }
      }
      const result = method === "eth_call" ? await readValue(params) : await rpc(method, params)
      return Response.json({ jsonrpc: "2.0", id, result })
    },
    { preconnect: localFetch.preconnect }
  )
)

export const repo = {
  mode: "pending" as "pending" | "error" | "altered" | "match" | "similar" | "busy" | "wrongTx",
  submissions: 0,
  reads: 0,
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
function publication(url: URL, type: string, body?: string) {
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
