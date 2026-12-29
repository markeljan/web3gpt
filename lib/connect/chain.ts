import "server-only"
import type { Address, Hash, Hex } from "viem"
import {
  BaseError,
  createPublicClient,
  ExecutionRevertedError,
  getAddress,
  getContractAddress,
  http,
  isAddressEqual,
  keccak256,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
} from "viem"
import { withGasHeadroom } from "@/lib/agent-hub/gas"
import { getChainById } from "@/lib/config"
import type { Expected } from "@/lib/connect/artifacts"
import { rpcFetch } from "@/lib/connect/outbound"
import { matchesRuntime } from "@/lib/connect/runtime"
import { networks } from "@/lib/connect/schema"
import { ConnectError } from "@/lib/connect/storage"
import { ETHERSCAN_V2_URLS } from "@/lib/etherscan"
import { connectDeployer, getDeployerAccount, NONCE_RESERVATION_SECONDS } from "@/lib/solidity/agent-deployer"
import { getDeploymentRpcUrls } from "@/lib/solidity/deployment-transport"

const trailingSlash = /\/$/u
const gwei = 1_000_000_000n

// What W3GPT's wallet pays for, on each testnet. `cost` is the most for one
// deployment. In gwei, `daily` is the most for all of them in a day, and `share` the
// part of it that one account can use. Creating a contract on Sepolia takes six to
// seven times more gas since the Glamsterdam upgrade (EIP-8037), so its limits cover
// about the same contracts as the ones on Amoy, where fees of over 100 gwei are normal.
type Budget = { gas: bigint; fee: bigint; cost: bigint; daily: number; share: number }
const budgets = {
  80_002: {
    gas: 3_000_000n,
    fee: 500n * gwei,
    cost: 500_000_000n * gwei,
    daily: 2_500_000_000,
    share: 1_000_000_000,
  },
  11_155_111: { gas: 20_000_000n, fee: 150n * gwei, cost: 5_000_000n * gwei, daily: 250_000_000, share: 100_000_000 },
} satisfies Record<(typeof networks)[number], Budget>

function supported(id: number) {
  const known = networks.find((candidate) => candidate === id)
  if (!known) {
    throw new ConnectError("WRONG_CHAIN")
  }
  return known
}

export function chainFor(id: number) {
  const chain = getChainById(supported(id))
  if (chain?.testnet !== true) {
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
    maxCostWei: String(budgetOf(id).cost),
  }
}

export const budgetOf = (id: number): Budget => budgets[supported(id)]
export const costInGwei = (wei: string) => Number((BigInt(wei) + gwei - 1n) / gwei)

// Whoever runs an endpoint sees what gets deployed. So when the operator chose one, no
// other is asked. Otherwise these are the app's public ones for the testnet.
function endpoints(id: number) {
  const override = id === 80_002 ? process.env.POLYGON_AMOY_RPC_URL : process.env.W3GPT_CONNECT_SEPOLIA_RPC_URL
  const urls = override ? [override] : getDeploymentRpcUrls(chainFor(id))
  return urls.filter((url) => url.startsWith("https://") && !url.includes("undefined"))
}

async function connect(id: number, url: string) {
  const client = createPublicClient({
    chain: chainFor(id),
    transport: http(url, { retryCount: 0, timeout: 6000, fetchFn: rpcFetch, maxResponseBodySize: 2 * 1024 * 1024 }),
  })
  if ((await client.getChainId()) !== id) {
    throw new ConnectError("UNAVAILABLE")
  }
  return client
}
export type Client = Awaited<ReturnType<typeof connect>>

// Three endpoints that all time out would take longer than an assistant waits.
const SWITCH_WITHIN = 12_000

/**
 * Runs an operation on one endpoint, and from the start on the next one if that endpoint
 * fails, as public ones often do. All answers of a run come from the same endpoint. Only
 * use this for what can be repeated: reads, and what happens before anything is signed.
 */
export async function onNetwork<T>(id: number, operation: (client: Client) => Promise<T>): Promise<T> {
  const startedAt = Date.now()
  /* eslint-disable no-await-in-loop -- the next endpoint is only for when this one fails. */
  for (const url of endpoints(id)) {
    try {
      return await operation(await connect(id, url))
    } catch (error) {
      // Every other code of ours is an answer, and the next endpoint would only repeat it.
      if (error instanceof ConnectError && error.code !== "UNAVAILABLE") {
        throw error
      }
    }
    if (Date.now() - startedAt > SWITCH_WITHIN) {
      break
    }
  }
  /* eslint-enable no-await-in-loop */
  throw new ConnectError("NETWORK_UNAVAILABLE")
}

export type Quote = {
  chainId: number
  account: Address
  nonce: number
  gas: string
  maxFeePerGas: string
  maxPriorityFeePerGas: string
  maxCostWei: string
  expectedAddress: Address
}

async function creationGas(client: Client, address: Address, data: Hex) {
  try {
    return await client.estimateGas({ account: address, data, value: 0n })
  } catch (error) {
    if (error instanceof BaseError && error.walk((cause) => cause instanceof ExecutionRevertedError)) {
      // eslint-disable-next-line preserve-caught-error -- The RPC error contains the creation bytecode and its arguments.
      throw new ConnectError("CREATION_REVERTED")
    }
    throw error
  }
}

async function conditions(client: Client, address: Address, data: Hex) {
  const [nonce, balance, gas, fees, code] = await Promise.all([
    client.getTransactionCount({ address, blockTag: "pending" }),
    client.getBalance({ address, blockTag: "pending" }),
    creationGas(client, address, data),
    client.estimateFeesPerGas({ type: "eip1559" }),
    client.getCode({ address }),
  ])
  if (code && code !== "0x") {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  const { maxFeePerGas: fee, maxPriorityFeePerGas: tip } = fees
  if (!Number.isSafeInteger(nonce) || nonce < 0 || gas < 53_000n || fee <= 0n || tip < 0n || tip > fee) {
    throw new ConnectError("UNAVAILABLE")
  }
  return { nonce, balance, gas: withGasHeadroom(gas), fee, tip }
}

// Math.min cannot compare bigint amounts.
const smaller = (a: bigint, b: bigint) => (a < b ? a : b)

/**
 * Estimates a creation by W3GPT's wallet and returns what signs exactly that
 * transaction. Nothing is signed here, and nothing after it can change a field.
 */
export async function prepareCreation(chainId: number, data: Hex) {
  const account = connectDeployer()
  if (!account) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  return await onNetwork(chainId, (client) => creationBy(account, client, chainId, data))
}

async function creationBy(account: Address, client: Client, chainId: number, data: Hex) {
  const budget = budgetOf(chainId)
  const { nonce, balance, gas, fee: estimated, tip } = await conditions(client, account, data)
  if (gas > budget.gas || estimated > budget.fee || gas * estimated > budget.cost) {
    throw new ConnectError("COST_LIMIT")
  }
  if (gas * estimated > balance) {
    throw new ConnectError("WALLET_EMPTY")
  }
  // The base fee can rise before the transaction is mined. Offer twice the estimated one
  // where the budget has room. The network charges only what the block asks for.
  const fee = smaller(estimated + (estimated - tip), smaller(balance, budget.cost) / gas)
  const quote: Quote = {
    account,
    chainId,
    nonce,
    gas: String(gas),
    maxFeePerGas: String(fee),
    maxPriorityFeePerGas: String(tip),
    maxCostWei: String(gas * fee),
    expectedAddress: getContractAddress({ from: account, nonce: BigInt(nonce) }),
  }
  return {
    quote,
    sign: async () => {
      const signer = getDeployerAccount()
      if (!isAddressEqual(signer.address, account) || connectDeployer() !== account) {
        throw new ConnectError("DEPLOY_DISABLED")
      }
      const signed = await signer.signTransaction({
        type: "eip1559",
        chainId,
        nonce,
        gas,
        maxFeePerGas: fee,
        maxPriorityFeePerGas: tip,
        value: 0n,
        data,
      })
      const txHash = keccak256(signed)
      return {
        txHash,
        // Once, and only to the endpoint that everything above came from.
        broadcast: async () => {
          if ((await client.sendRawTransaction({ serializedTransaction: signed })) !== txHash) {
            throw new ConnectError("AMBIGUOUS")
          }
        },
      }
    },
  }
}

const receiptOf = (client: Client, hash: Hash) =>
  client.getTransactionReceipt({ hash }).catch((error) => {
    if (error instanceof TransactionReceiptNotFoundError) {
      return null
    }
    throw error
  })

// A transaction without a receipt can still be mined, unless another one used its nonce or
// the network lost it. Neither is judged while the nonce is reserved. The answers can come
// from different nodes, so a single one that doesn't know the transaction proves nothing.
async function isGone(client: Client, { account: address, nonce }: Quote, hash: Hash, createdAt: number) {
  if (Date.now() - createdAt < NONCE_RESERVATION_SECONDS * 1000) {
    return false
  }
  const [known, mined, waiting] = await Promise.all([
    client.getTransaction({ hash }).then(
      () => true,
      (error) => {
        if (error instanceof TransactionNotFoundError) {
          return false
        }
        throw error
      }
    ),
    client.getTransactionCount({ address, blockTag: "latest" }),
    client.getTransactionCount({ address, blockTag: "pending" }),
  ])
  // What still waits with this nonce can be this transaction. When nothing does, the next
  // deployment gets the same nonce, and the chain accepts each one only once.
  if (known || (mined <= nonce && waiting > nonce)) {
    return false
  }
  return !(await receiptOf(client, hash))
}

type Sent = Expected & { quote: Quote; createdAt?: number }
export const evidence = (sent: Sent, txHash: Hash) =>
  onNetwork(sent.quote.chainId, (client) => evidenceFrom(client, sent, txHash))

async function evidenceFrom(
  client: Client,
  { quote, metadata, immutableReferences, createdAt = 0 }: Sent,
  txHash: Hash
) {
  const receipt = await receiptOf(client, txHash)
  if (!receipt) {
    const gone = await isGone(client, quote, txHash, createdAt)
    return gone ? ({ status: "dropped", costWei: "0" } as const) : ({ status: "pending" } as const)
  }
  if (receipt.transactionHash !== txHash || receipt.to !== null || !isAddressEqual(receipt.from, quote.account)) {
    return { status: "mismatch" } as const
  }
  const costWei = String(receipt.gasUsed * receipt.effectiveGasPrice)
  if (receipt.status === "reverted") {
    return { status: "reverted", costWei } as const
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
  // A node that is behind has no code yet and names no block for the transaction, or an
  // orphaned one. That says nothing about the contract, so ask again.
  if (confirmations < 2n || [block.hash, tx.blockHash].some((hash) => hash !== receipt.blockHash) || !code) {
    return { status: "pending" } as const
  }
  if (
    tx.hash !== txHash ||
    tx.to !== null ||
    tx.chainId !== quote.chainId ||
    !isAddressEqual(tx.from, quote.account) ||
    tx.nonce !== quote.nonce ||
    tx.value !== 0n ||
    tx.gas !== BigInt(quote.gas) ||
    tx.maxFeePerGas !== BigInt(quote.maxFeePerGas) ||
    tx.maxPriorityFeePerGas !== BigInt(quote.maxPriorityFeePerGas) ||
    keccak256(tx.input) !== metadata.initCodeHash ||
    !matchesRuntime(code, metadata.runtimeBytecodeHash, immutableReferences)
  ) {
    return { status: "mismatch" } as const
  }
  return {
    status: "confirmed",
    address: getAddress(address),
    blockNumber: String(receipt.blockNumber),
    blockHash: receipt.blockHash,
    confirmations: String(confirmations),
    costWei,
  } as const
}
