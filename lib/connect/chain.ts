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
import type { Expected } from "@/lib/connect/artifacts"
import { rpcFetch } from "@/lib/connect/outbound"
import { matchesRuntime } from "@/lib/connect/runtime"
import { networks } from "@/lib/connect/schema"
import { ConnectError } from "@/lib/connect/storage"
import { checkedSignature, matchesQuote, unsigned } from "@/lib/connect/transaction"
import { ETHERSCAN_V2_URLS } from "@/lib/etherscan"
import { agentSepolia, agentSponsorAddress, getDeployerAccount } from "@/lib/solidity/agent-deployer"
import { getDeploymentRpcUrls } from "@/lib/solidity/deployment-transport"

const trailingSlash = /\/$/u
const prefix = /^0x/iu
const testKey = /^0x[0-9a-f]{64}$/iu
// Creating a contract on Sepolia takes six to seven times more gas since the
// Glamsterdam upgrade (EIP-8037). Its limit covers about the same contracts as
// before. What a deployment may cost is bounded by the budgets below, not by this.
const maxGas = (chainId: number) => (chainId === agentSepolia ? 20000000n : 3000000n)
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

export const agentCostCap = 1_000_000_000_000_000n
// The existing dedicated testnet key remains independent. This key must only
// ever own disposable test funds. No connector route accepts a private key or an RPC URL.
function account() {
  const key = process.env.W3GPT_CONNECT_TESTNET_KEY
  if (process.env.VERCEL_ENV === "preview" || !(key && testKey.test(key))) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  for (const existing of [process.env.DEPLOYER_PRIVATE_KEY, process.env.HUB_DEPLOYER_PRIVATE_KEY]) {
    if (existing && key.slice(2).toLowerCase() === existing.trim().replace(prefix, "").toLowerCase()) {
      throw new ConnectError("DEPLOY_DISABLED")
    }
  }
  try {
    return privateKeyToAccount(key as Hex)
  } catch {
    // biome-ignore lint/style/useErrorCause: Never retain a signing exception that may contain a private key.
    throw new ConnectError("DEPLOY_DISABLED")
  }
}
export function estimationEnabled() {
  try {
    account()
    return true
  } catch {
    return false
  }
}
export const walletEnabled = () =>
  process.env.VERCEL_ENV !== "preview" && process.env.W3GPT_CONNECT_WALLET === "testnet"
export const signingEnabled = () => process.env.W3GPT_CONNECT_SEND === "testnet" && estimationEnabled()

// Use one transport per operation. Never retry a broadcast or switch providers
// between checking chain identity and broadcasting the signed bytes.
export async function rpc(id: number) {
  const chain = chainFor(id)
  const override = id === 80_002 ? process.env.POLYGON_AMOY_RPC_URL : process.env.W3GPT_CONNECT_SEPOLIA_RPC_URL
  const url = getDeploymentRpcUrls(chain, override).find(
    (endpoint) => endpoint.startsWith("https://") && !endpoint.includes("undefined")
  )
  if (!url || (override && url !== override)) {
    throw new ConnectError("UNAVAILABLE")
  }
  const client = createPublicClient({
    chain,
    transport: http(url, { retryCount: 0, timeout: 6000, fetchFn: rpcFetch, maxResponseBodySize: 2 * 1024 * 1024 }),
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

function checkCost(gas: bigint, fee: bigint, tip: bigint, balance: bigint, chainId: number) {
  if (
    gas < 53000n ||
    gas > maxGas(chainId) ||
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

function agentAddress(chainId: number) {
  if (chainId !== agentSepolia) {
    throw new ConnectError("WRONG_CHAIN")
  }
  const address = agentSponsorAddress()
  if (!address) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  return address
}

function agentCost(cost: bigint) {
  if (cost > agentCostCap) {
    throw new ConnectError("COST_LIMIT")
  }
}

export async function estimate(chainId: number, data: Hex, walletAddress?: Address, sponsor?: "w3gpt"): Promise<Quote> {
  if (sponsor && walletAddress) {
    throw new ConnectError("INVALID_REQUEST")
  }
  if (walletAddress && !walletEnabled()) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  const address = sponsor ? agentAddress(chainId) : (walletAddress ?? account().address)
  const client = await rpc(chainId)
  const { nonce, balance, gas, fees } = await conditions(client, address, data)
  const gasLimit = withGasHeadroom(gas)
  const { maxFeePerGas: estimateFee, maxPriorityFeePerGas: tip } = fees
  checkCost(gasLimit, estimateFee, tip, balance, chainId)
  let fee = estimateFee
  if (sponsor) {
    agentCost(gasLimit * estimateFee)
    // A review can span several blocks. Budget up to twice the estimated
    // base component in the preview only. Never raise a tip or a signed cap.
    const budget = balance < agentCostCap ? balance : agentCostCap
    const available = budget / gasLimit
    const padded = estimateFee + (estimateFee - tip)
    // biome-ignore lint/complexity/useMathMinMax: Math.min cannot compare bigint amounts.
    fee = padded < available ? padded : available
    checkCost(gasLimit, fee, tip, balance, chainId)
    agentCost(gasLimit * fee)
  }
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

// Only these three observations come from a successful RPC preflight before
// signing. Keep timeouts, grant failures and payload mismatches separate.
export class QuoteChanged extends ConnectError {
  readonly reason: "nonce_changed" | "gas_limit_exceeded" | "fee_cap_exceeded"

  constructor(reason: QuoteChanged["reason"]) {
    super("STALE_PLAN")
    this.reason = reason
  }
}

async function recheck(quote: Quote, data: Hex) {
  if (!matchesQuote(quote, data)) {
    throw new ConnectError("STALE_PLAN")
  }
  const tx = unsigned(quote, data)
  const client = await rpc(quote.chainId)
  const { nonce, balance, gas, fees } = await conditions(client, quote.account, data)
  if (nonce !== quote.nonce) {
    throw new QuoteChanged("nonce_changed")
  }
  if (gas > tx.gas) {
    throw new QuoteChanged("gas_limit_exceeded")
  }
  if (fees.maxFeePerGas > tx.maxFeePerGas) {
    throw new QuoteChanged("fee_cap_exceeded")
  }
  checkCost(tx.gas, tx.maxFeePerGas, tx.maxPriorityFeePerGas, balance, quote.chainId)
  return client
}

function transport(client: Awaited<ReturnType<typeof rpc>>, quote: Quote, signed: Hex) {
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

function deploymentSigner(quote: Quote, sponsor?: "w3gpt") {
  if (sponsor) {
    if (!isAddressEqual(agentAddress(quote.chainId), quote.account)) {
      throw new ConnectError("STALE_PLAN")
    }
    agentCost(BigInt(quote.maxCostWei))
    return getDeployerAccount()
  }
  if (!signingEnabled()) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  const signer = account()
  if (!isAddressEqual(quote.account, signer.address)) {
    throw new ConnectError("STALE_PLAN")
  }
  return signer
}

export async function prepareSend(quote: Quote, data: Hex, sponsor?: "w3gpt") {
  deploymentSigner(quote, sponsor)
  const client = await recheck(quote, data)
  return async () => {
    const signer = deploymentSigner(quote, sponsor)
    const signed = await signer.signTransaction(unsigned(quote, data))
    return transport(client, quote, signed)
  }
}

export async function checkWalletRequest(quote: Quote, data: Hex) {
  if (!walletEnabled()) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  await recheck(quote, data)
}
export async function prepareWalletSend(quote: Quote, data: Hex, signed: string) {
  if (!walletEnabled()) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  const canonical = await checkedSignature(quote, data, signed)
  if (!canonical) {
    throw new ConnectError("INVALID_SIGNATURE")
  }
  const client = await recheck(quote, data)
  return transport(client, quote, canonical)
}

export async function evidence({ quote, metadata, immutableReferences }: Expected & { quote: Quote }, txHash: Hash) {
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
    !(code && matchesRuntime(code, metadata.runtimeBytecodeHash, immutableReferences))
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
