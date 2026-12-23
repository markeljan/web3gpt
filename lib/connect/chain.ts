import "server-only"
import type { Address, Hash, Hex } from "viem"
import {
  createPublicClient,
  getContractAddress,
  http,
  isAddressEqual,
  keccak256,
  serializeTransaction,
  TransactionReceiptNotFoundError,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { withGasHeadroom } from "@/lib/agent-hub/gas"
import { getChainById } from "@/lib/config"
import type { Metadata } from "@/lib/connect/artifacts"
import { networks } from "@/lib/connect/schema"
import { ConnectError } from "@/lib/connect/storage"
import { ETHERSCAN_V2_URLS } from "@/lib/etherscan"
import { getDeploymentRpcUrls } from "@/lib/solidity/deployment-transport"

const trailingSlash = /\/$/u
const prefix = /^0x/iu
const testKey = /^0x[0-9a-f]{64}$/iu
const maxGas = 3000000n
const maxFee = 150000000000n
const totalBudget = (chainId: number) => (chainId === 80_002 ? 100000000000000000n : 30000000000000000n)

export function chainFor(id: number) {
  const chain = getChainById(id)
  if (!(networks.some((n) => n === id) && chain?.testnet === true)) {
    throw new ConnectError("WRONG_CHAIN")
  }
  return chain
}

export function network(id: number) {
  const { name, nativeCurrency } = chainFor(id)
  return {
    chainId: id,
    name,
    symbol: nativeCurrency.symbol,
    explorer: ETHERSCAN_V2_URLS[id].explorerUrl.replace(trailingSlash, ""),
    maxCostWei: String(totalBudget(id)),
  }
}

// Deliberately separate from the existing chat deployer. This key must only
// ever own disposable test funds. No connector route accepts a signer or RPC.
function account() {
  const key = process.env.W3GPT_CONNECT_TESTNET_KEY
  if (
    !(key && testKey.test(key)) ||
    key.slice(2).toLowerCase() === process.env.DEPLOYER_PRIVATE_KEY?.replace(prefix, "").toLowerCase()
  ) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  return privateKeyToAccount(key as Hex)
}
export const signingEnabled = () =>
  process.env.VERCEL_ENV !== "preview" &&
  Boolean(process.env.W3GPT_CONNECT_TESTNET_KEY) &&
  process.env.W3GPT_CONNECT_SEND === "testnet"

// Use one transport per operation. Never retry a broadcast or switch providers
// between checking chain identity and broadcasting the signed bytes.
async function rpc(id: number) {
  const chain = chainFor(id)
  const override = id === 80_002 ? process.env.POLYGON_AMOY_RPC_URL : process.env.W3GPT_CONNECT_SEPOLIA_RPC_URL
  const url = getDeploymentRpcUrls(chain, override).find(
    (endpoint) => endpoint.startsWith("https://") && !endpoint.includes("undefined")
  )
  if (!url) {
    throw new ConnectError("UNAVAILABLE")
  }
  const client = createPublicClient({
    chain,
    transport: http(url, { retryCount: 0, timeout: 6000, fetchOptions: { redirect: "error", cache: "no-store" } }),
  })
  if ((await client.getChainId()) !== id) {
    throw new ConnectError("WRONG_CHAIN")
  }
  return client
}

export type Quote = {
  chainId: number
  account: Address
  nonce: number
  gas: string
  maxFeePerGas: string
  maxPriorityFeePerGas: string
  maxCostWei: string
  valueWei: "0"
  to: null
  dataHash: Hash
  expectedAddress: Address
  unsignedTxHash: Hash
}

function unsigned(quote: Omit<Quote, "unsignedTxHash">, data: Hex) {
  return {
    chainId: quote.chainId,
    nonce: quote.nonce,
    gas: BigInt(quote.gas),
    maxFeePerGas: BigInt(quote.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(quote.maxPriorityFeePerGas),
    type: "eip1559" as const,
    value: 0n,
    data,
  }
}

function checkCost(gas: bigint, fee: bigint, tip: bigint, balance: bigint, chainId: number) {
  if (
    gas < 53000n ||
    gas > maxGas ||
    fee <= 0n ||
    fee > maxFee ||
    tip < 0n ||
    tip > fee ||
    gas * fee > totalBudget(chainId) ||
    gas * fee > balance
  ) {
    throw new ConnectError("COST_LIMIT")
  }
}

async function conditions(client: Awaited<ReturnType<typeof rpc>>, address: Address, data: Hex) {
  const [nonce, balance, gas, fees, code] = await Promise.all([
    client.getTransactionCount({ address, blockTag: "pending" }),
    client.getBalance({ address, blockTag: "pending" }),
    client.estimateGas({ account: address, data, value: 0n }),
    client.estimateFeesPerGas({ type: "eip1559" }),
    client.getCode({ address }),
  ])
  if (code && code !== "0x") {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  if (!Number.isSafeInteger(nonce) || nonce < 0) {
    throw new ConnectError("UNAVAILABLE")
  }
  return { nonce, balance, gas, fees }
}

export async function estimate(chainId: number, data: Hex): Promise<Quote> {
  const { address } = account()
  const client = await rpc(chainId)
  const { nonce, balance, gas, fees } = await conditions(client, address, data)
  const gasLimit = withGasHeadroom(gas)
  const { maxFeePerGas: fee, maxPriorityFeePerGas: tip } = fees
  checkCost(gasLimit, fee, tip, balance, chainId)
  const quote = {
    account: address,
    chainId,
    nonce,
    gas: String(gasLimit),
    maxFeePerGas: String(fee),
    maxPriorityFeePerGas: String(tip),
    maxCostWei: String(gasLimit * fee),
    valueWei: "0",
    to: null,
    dataHash: keccak256(data),
    expectedAddress: getContractAddress({ from: address, nonce: BigInt(nonce) }),
  } as const
  return { ...quote, unsignedTxHash: keccak256(serializeTransaction(unsigned(quote, data))) }
}

export async function prepareSend(quote: Quote, data: Hex) {
  if (!signingEnabled()) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  const signer = account()
  const tx = unsigned(quote, data)
  if (
    !isAddressEqual(quote.account, signer.address) ||
    quote.dataHash !== keccak256(data) ||
    quote.unsignedTxHash !== keccak256(serializeTransaction(tx)) ||
    quote.maxCostWei !== String(tx.gas * tx.maxFeePerGas) ||
    quote.valueWei !== "0" ||
    quote.to !== null
  ) {
    throw new ConnectError("STALE_PLAN")
  }
  const client = await rpc(quote.chainId)
  const { nonce, balance, gas, fees } = await conditions(client, quote.account, data)
  if (nonce !== quote.nonce || gas > tx.gas || fees.maxFeePerGas > tx.maxFeePerGas) {
    throw new ConnectError("STALE_PLAN")
  }
  checkCost(tx.gas, tx.maxFeePerGas, tx.maxPriorityFeePerGas, balance, quote.chainId)
  return async () => {
    const signed = await signer.signTransaction(tx)
    const txHash = keccak256(signed)
    return {
      txHash,
      broadcast: async () => {
        if ((await client.getChainId()) !== quote.chainId) {
          throw new ConnectError("WRONG_CHAIN")
        }
        const result = await client.sendRawTransaction({ serializedTransaction: signed })
        if (result !== txHash) {
          throw new ConnectError("AMBIGUOUS")
        }
      },
    }
  }
}

export async function evidence(quote: Quote, metadata: Metadata, txHash: Hash) {
  const client = await rpc(quote.chainId)
  const receipt = await client.getTransactionReceipt({ hash: txHash }).catch((error) => {
    if (error instanceof TransactionReceiptNotFoundError) {
      return null
    }
    throw error
  })
  if (!receipt) {
    return { status: "pending" } as const
  }
  if (receipt.transactionHash !== txHash || receipt.to !== null || !isAddressEqual(receipt.from, quote.account)) {
    return { status: "mismatch" } as const
  }
  if (receipt.status === "reverted") {
    return { status: "reverted" } as const
  }
  const address = receipt.contractAddress
  if (receipt.status !== "success" || !address || !isAddressEqual(address, quote.expectedAddress)) {
    return { status: "mismatch" } as const
  }
  const [tx, code, height, block] = await Promise.all([
    client.getTransaction({ hash: txHash }),
    client.getCode({ address }),
    client.getBlockNumber({ cacheTime: 0 }),
    client.getBlock({ blockNumber: receipt.blockNumber }),
  ])
  const confirmations = height - receipt.blockNumber + 1n
  if (confirmations < 2n || block.hash !== receipt.blockHash) {
    return { status: "pending" } as const
  }
  if (
    tx.hash !== txHash ||
    tx.blockHash !== receipt.blockHash ||
    tx.to !== null ||
    tx.chainId !== quote.chainId ||
    !isAddressEqual(tx.from, quote.account) ||
    tx.nonce !== quote.nonce ||
    tx.value !== 0n ||
    tx.gas !== BigInt(quote.gas) ||
    tx.maxFeePerGas !== BigInt(quote.maxFeePerGas) ||
    tx.maxPriorityFeePerGas !== BigInt(quote.maxPriorityFeePerGas) ||
    keccak256(tx.input) !== metadata.initCodeHash ||
    !code ||
    keccak256(code) !== metadata.runtimeBytecodeHash
  ) {
    return { status: "mismatch" } as const
  }
  return {
    status: "confirmed",
    address,
    blockNumber: String(receipt.blockNumber),
    blockHash: receipt.blockHash,
    confirmations: String(confirmations),
    costWei: String(receipt.gasUsed * receipt.effectiveGasPrice),
  } as const
}
