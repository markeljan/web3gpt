import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Address, Hex } from "viem"
import {
  getAddress,
  hexToBytes,
  keccak256,
  numberToHex,
  parseTransaction,
  recoverTransactionAddress,
  toHex,
} from "viem"
import { compileSolidity, readHubArtifact } from "@/contracts/build"
import { CREATE2_DEPLOYER_RUNTIME_CODE, getHubDeploymentCalldata } from "@/contracts/deployment"
import type { AgentHubDeployment } from "@/lib/agent-hub/config"
import { CREATE2_DEPLOYER } from "@/lib/agent-hub/config"
import type { TxResult } from "@/test/helpers/metis-evm"
import { MetisEvm } from "@/test/helpers/metis-evm"

// A whole Metis-like chain in memory: the EVM from metis-evm.ts plus what a node
// adds on top (transactions with hashes, receipts, blocks) behind the JSON-RPC
// methods viem uses. Server code is pointed at it through viem's `custom`
// transport, and scripts or a browser through `serveRpc`, so the same hub that
// the contract tests exercise answers the app's real reads and writes.

type RpcRequest = { method: string; params?: unknown }
type StoredTransaction = {
  blockNumber: bigint
  from: Address
  hash: Hex
  input: Hex
  nonce: bigint
  result: TxResult
  to: Address | null
  value: bigint
}
type CallParams = { data?: Hex; from?: Address; gas?: Hex; input?: Hex; to?: Address; value?: Hex }

const GAS_PRICE = 1_000_000_000n
/** The most gas an estimate tries a transaction with. */
const ESTIMATE_CEILING = 12_000_000n
/** An estimate stops when it is within 1/64th of the least gas that works, as nodes do. */
const ESTIMATE_PRECISION = 64n

/**
 * What a transaction costs before any code runs: the base cost, the cost of creating a
 * contract, and its data (Berlin prices, which Metis charges).
 */
export const intrinsicGas = (data: Hex, isCreation: boolean): bigint => {
  let gas = isCreation ? 53_000n : 21_000n
  for (const byte of hexToBytes(data)) {
    gas += byte === 0 ? 4n : 16n
  }
  return gas
}
const ZERO_HASH = `0x${"00".repeat(32)}` as Hex
const LOGS_BLOOM = `0x${"00".repeat(256)}` as Hex

/** A JSON-RPC error the way a node returns one: a code, and revert data when a call reverted. */
const rpcError = (code: number, message: string, data?: Hex) => Object.assign(new Error(message), { code, data })

const toReceipt = (transaction: StoredTransaction) => {
  const blockHash = keccak256(numberToHex(transaction.blockNumber))
  return {
    blockHash,
    blockNumber: numberToHex(transaction.blockNumber),
    contractAddress: transaction.result.created ?? null,
    cumulativeGasUsed: numberToHex(transaction.result.gasUsed),
    effectiveGasPrice: numberToHex(GAS_PRICE),
    from: transaction.from,
    gasUsed: numberToHex(transaction.result.gasUsed),
    logs: transaction.result.logs.map((log, index) => ({
      ...log,
      blockHash,
      blockNumber: numberToHex(transaction.blockNumber),
      logIndex: numberToHex(index),
      removed: false,
      transactionHash: transaction.hash,
      transactionIndex: "0x0",
    })),
    logsBloom: LOGS_BLOOM,
    status: transaction.result.ok ? "0x1" : "0x0",
    to: transaction.to,
    transactionHash: transaction.hash,
    transactionIndex: "0x0",
    type: "0x0",
  }
}

let compiledFixtures: ReturnType<typeof compileSolidity>[string] | undefined

/** The mock registries, compiled once per test file. */
const fixtures = () => {
  compiledFixtures ??= compileSolidity(
    { "AgentHubMocks.sol": readFileSync(join(import.meta.dir, "..", "fixtures", "AgentHubMocks.sol"), "utf8") },
    { allowWarnings: true }
  )["AgentHubMocks.sol"]
  return compiledFixtures
}

export class MetisChain {
  readonly chainId: number
  readonly evm: MetisEvm
  /**
   * The gas limit the stand-in wallet behind `eth_sendTransaction` picks for a request that
   * carries none. Unset, it picks plenty. Set it to make the wallet choose badly, as a real
   * one did on Metis Andromeda (38,597 for a call that needs several times that).
   */
  walletGasLimit: bigint | undefined
  private blockNumber = 1n
  private readonly transactions = new Map<Hex, StoredTransaction>()

  private constructor(evm: MetisEvm, chainId: number) {
    this.evm = evm
    this.chainId = chainId
  }

  static async create(chainId: number): Promise<MetisChain> {
    return new MetisChain(await MetisEvm.create(), chainId)
  }

  /**
   * Puts what the hub needs at the addresses it has on the real chain: the
   * deterministic deployment proxy, and registries that behave like the
   * ERC-8004 reference ones. The hub then deploys to its production address.
   */
  async installHubPrerequisites(deployment: AgentHubDeployment, funder: Address): Promise<void> {
    const { MockIdentityRegistry, MockReputationRegistry } = fixtures()
    await this.evm.setCode(CREATE2_DEPLOYER, CREATE2_DEPLOYER_RUNTIME_CODE)
    const identity = await this.evm.deploy(funder, MockIdentityRegistry)
    await this.evm.setCode(deployment.identityRegistry, await this.evm.codeOf(identity))
    // The reputation mock keeps the identity registry as an immutable, so it is built for the final address.
    const reputation = await this.evm.deploy(funder, MockReputationRegistry, [deployment.identityRegistry])
    await this.evm.setCode(deployment.reputationRegistry, await this.evm.codeOf(reputation))
  }

  /** Deploys the committed hub build the way scripts/deploy-agent-hub.ts does. */
  async deployHub(deployment: AgentHubDeployment, from: Address): Promise<StoredTransaction> {
    return await this.transact({
      data: getHubDeploymentCalldata(readHubArtifact(), deployment),
      from,
      to: CREATE2_DEPLOYER,
    })
  }

  /**
   * Runs a transaction, mines it into its own block and remembers it by hash. `gas` is the
   * transaction's gas limit as a wallet sets it, so what the code gets to run with is that
   * minus the intrinsic cost. Without it the transaction gets plenty.
   */
  async transact({
    data = "0x",
    from,
    gas,
    hash,
    to,
    value = 0n,
  }: {
    data?: Hex
    from: Address
    gas?: bigint
    hash?: Hex
    to?: Address
    value?: bigint
  }): Promise<StoredTransaction> {
    const executionGas = gas === undefined ? undefined : gas - intrinsicGas(data, !to)
    if (executionGas !== undefined && executionGas < 0n) {
      throw rpcError(-32_000, "intrinsic gas too low")
    }
    const nonce = await this.evm.nonceOf(from)
    this.blockNumber += 1n
    this.evm.timestamp += 2n
    const result = await this.evm.send({ data, from, gas: executionGas, to, value })
    const transaction: StoredTransaction = {
      blockNumber: this.blockNumber,
      from,
      hash: hash ?? keccak256(toHex(`${from}:${nonce}:${this.blockNumber}`)),
      input: data,
      nonce,
      result,
      to: to ?? null,
      value,
    }
    this.transactions.set(transaction.hash, transaction)
    return transaction
  }

  /** Runs a call against the current state and throws the changes away. */
  private async simulate({ data, from, input, to, value }: CallParams, executionGas?: bigint): Promise<TxResult> {
    const sender = from ?? getAddress(`0x${"00".repeat(20)}`)
    await this.evm.snapshot()
    try {
      return await this.evm.send({
        data: data ?? input ?? "0x",
        from: sender,
        gas: executionGas,
        to,
        value: value ? BigInt(value) : 0n,
      })
    } finally {
      await this.evm.restore()
    }
  }

  /**
   * What a node answers to `eth_estimateGas`: the least gas limit the transaction succeeds
   * with, found by trying. A call into another contract keeps 1/64th of its gas back at
   * every level, so this is more than the gas the transaction ends up using. That gap is
   * why a limit taken from the gas used, or guessed by a wallet, runs out.
   */
  private async estimateGas(params: CallParams): Promise<bigint> {
    const generous = await this.simulate(params, ESTIMATE_CEILING)
    if (!generous.ok) {
      throw rpcError(3, "execution reverted", generous.output)
    }
    // It cannot succeed with less than it uses, and it does succeed with the ceiling.
    const likely = generous.gasUsed + generous.gasUsed / 2n
    const ceiling = likely < ESTIMATE_CEILING && (await this.simulate(params, likely)).ok ? likely : ESTIMATE_CEILING
    const narrow = async (tooLittle: bigint, enough: bigint): Promise<bigint> => {
      if (enough - tooLittle <= enough / ESTIMATE_PRECISION) {
        return enough
      }
      const middle = (enough + tooLittle) / 2n
      return (await this.simulate(params, middle)).ok ? narrow(tooLittle, middle) : narrow(middle, enough)
    }
    const executionGas = await narrow(generous.gasUsed - 1n, ceiling)
    return intrinsicGas(params.data ?? params.input ?? "0x", !params.to) + executionGas
  }

  private block() {
    return {
      difficulty: "0x0",
      extraData: "0x",
      gasLimit: numberToHex(1_100_000_000n),
      gasUsed: "0x0",
      hash: keccak256(numberToHex(this.blockNumber)),
      logsBloom: LOGS_BLOOM,
      miner: getAddress(`0x${"00".repeat(20)}`),
      nonce: "0x0000000000000000",
      number: numberToHex(this.blockNumber),
      parentHash: ZERO_HASH,
      receiptsRoot: ZERO_HASH,
      sha3Uncles: ZERO_HASH,
      size: "0x0",
      stateRoot: ZERO_HASH,
      timestamp: numberToHex(this.evm.timestamp),
      totalDifficulty: "0x0",
      transactions: [],
      transactionsRoot: ZERO_HASH,
      uncles: [],
    }
  }

  private transactionByHash(transaction: StoredTransaction) {
    return {
      blockHash: keccak256(numberToHex(transaction.blockNumber)),
      blockNumber: numberToHex(transaction.blockNumber),
      chainId: numberToHex(this.chainId),
      from: transaction.from,
      gas: numberToHex(12_000_000n),
      gasPrice: numberToHex(GAS_PRICE),
      hash: transaction.hash,
      input: transaction.input,
      nonce: numberToHex(transaction.nonce),
      r: "0x1",
      s: "0x1",
      to: transaction.to,
      transactionIndex: "0x0",
      type: "0x0",
      v: "0x1b",
      value: numberToHex(transaction.value),
    }
  }

  private async sendRaw(serialized: Hex): Promise<Hex> {
    const parsed = parseTransaction(serialized)
    const from = await recoverTransactionAddress({ serializedTransaction: serialized as `0x02${string}` })
    const transaction = await this.transact({
      data: parsed.data,
      from,
      gas: parsed.gas,
      hash: keccak256(serialized),
      to: parsed.to ?? undefined,
      value: parsed.value,
    })
    return transaction.hash
  }

  /** The JSON-RPC methods viem and wallets call. Anything else is "method not found". */
  readonly request = async ({ method, params }: RpcRequest): Promise<unknown> => {
    const args = (Array.isArray(params) ? params : []) as unknown[]
    switch (method) {
      case "eth_chainId":
        return numberToHex(this.chainId)
      case "net_version":
        return String(this.chainId)
      case "eth_blockNumber":
        return numberToHex(this.blockNumber)
      case "eth_gasPrice":
        return numberToHex(GAS_PRICE)
      case "eth_getBlockByNumber":
        return this.block()
      case "eth_getCode":
        return await this.evm.codeOf(args[0] as Address)
      case "eth_getBalance":
        return numberToHex(await this.evm.balanceOf(args[0] as Address))
      case "eth_getTransactionCount":
        return numberToHex(await this.evm.nonceOf(args[0] as Address))
      case "eth_call": {
        const { data, from, input, to } = args[0] as CallParams
        if (!to) {
          throw rpcError(-32_602, "eth_call needs a to address")
        }
        const result = await this.evm.call({ data: data ?? input ?? "0x", from, to })
        if (!result.ok) {
          throw rpcError(3, "execution reverted", result.output)
        }
        return result.output
      }
      case "eth_estimateGas":
        return numberToHex(await this.estimateGas(args[0] as CallParams))
      case "eth_sendRawTransaction":
        return await this.sendRaw(args[0] as Hex)
      case "eth_sendTransaction": {
        // What a wallet does with a request from a page: sign as `from` and send. It keeps
        // the gas limit the page asked for, and picks its own only when there is none.
        const { data, from, gas, input, to, value } = args[0] as CallParams
        if (!from) {
          throw rpcError(-32_602, "eth_sendTransaction needs a from address")
        }
        const transaction = await this.transact({
          data: data ?? input ?? "0x",
          from: getAddress(from),
          gas: gas ? BigInt(gas) : this.walletGasLimit,
          to: to ?? undefined,
          value: value ? BigInt(value) : 0n,
        })
        return transaction.hash
      }
      case "eth_getTransactionReceipt": {
        const transaction = this.transactions.get(args[0] as Hex)
        return transaction ? toReceipt(transaction) : null
      }
      case "eth_getTransactionByHash": {
        const transaction = this.transactions.get(args[0] as Hex)
        return transaction ? this.transactionByHash(transaction) : null
      }
      default:
        throw rpcError(-32_601, `the method ${method} does not exist/is not available`)
    }
  }
}
