import { Common, Hardfork, Mainnet } from "@ethereumjs/common"
import type { EVM } from "@ethereumjs/evm"
import { createEVM } from "@ethereumjs/evm"
import { Account, bytesToHex, createAddressFromString, hexToBytes } from "@ethereumjs/util"
import type { Abi, Address, Hex } from "viem"
import { decodeErrorResult, decodeFunctionResult, encodeDeployData, encodeFunctionData, getAddress } from "viem"

// An in-memory EVM set up like Metis Andromeda and Metis Sepolia, for contract tests.
//
// Metis runs a pre-Cancun EVM: Berlin rules plus PUSH0. MCOPY, transient storage and
// BASEFEE do not exist there. Running the hub on anything newer would hide exactly the
// class of bug that broke string getters in contracts compiled for cancun.
//
// `send` behaves like a transaction: the sender's nonce goes up whether or not the call
// succeeds, and a contract creation gets the address derived from that nonce.

export type EvmLog = { address: Address; data: Hex; topics: [Hex, ...Hex[]] }

export type TxResult = {
  /** Address of the contract a deployment created. */
  created?: Address
  gasUsed: bigint
  logs: EvmLog[]
  ok: boolean
  /** Return data, or the revert data when `ok` is false. */
  output: Hex
}

type SendParams = { data?: Hex; from: Address; gas?: bigint; to?: Address; value?: bigint }

const DEFAULT_GAS = 12_000_000n

export class MetisEvm {
  /** Seconds; advance it to move `block.timestamp`. */
  timestamp = 1_800_000_000n
  private readonly evm: EVM

  private constructor(evm: EVM) {
    this.evm = evm
  }

  static async create(): Promise<MetisEvm> {
    const common = new Common({ chain: Mainnet, eips: [3855], hardfork: Hardfork.Berlin })
    return new MetisEvm(await createEVM({ common }))
  }

  private block() {
    return {
      header: {
        coinbase: createAddressFromString(`0x${"00".repeat(20)}`),
        difficulty: 0n,
        gasLimit: 1_100_000_000n,
        getBlobGasPrice: () => undefined,
        number: 1n,
        prevRandao: new Uint8Array(32),
        timestamp: this.timestamp,
      },
    }
  }

  private async account(address: Address): Promise<Account> {
    return (await this.evm.stateManager.getAccount(createAddressFromString(address))) ?? new Account()
  }

  async fund(address: Address, wei: bigint): Promise<void> {
    const account = await this.account(address)
    account.balance += wei
    await this.evm.stateManager.putAccount(createAddressFromString(address), account)
  }

  async setNonce(address: Address, nonce: bigint): Promise<void> {
    const account = await this.account(address)
    account.nonce = nonce
    await this.evm.stateManager.putAccount(createAddressFromString(address), account)
  }

  async balanceOf(address: Address): Promise<bigint> {
    return (await this.account(address)).balance
  }

  async nonceOf(address: Address): Promise<bigint> {
    return (await this.account(address)).nonce
  }

  async codeOf(address: Address): Promise<Hex> {
    return bytesToHex(await this.evm.stateManager.getCode(createAddressFromString(address)))
  }

  async setCode(address: Address, code: Hex): Promise<void> {
    await this.evm.stateManager.putCode(createAddressFromString(address), hexToBytes(code))
  }

  /** Removes an account outright, as a pre-Cancun SELFDESTRUCT does at the end of its transaction. */
  async destroy(address: Address): Promise<void> {
    const target = createAddressFromString(address)
    await this.evm.stateManager.clearStorage(target)
    await this.evm.stateManager.putCode(target, new Uint8Array())
    await this.evm.stateManager.deleteAccount(target)
  }

  /** Marks the current state so `restore` can return to it. For simulating a transaction without keeping it. */
  async snapshot(): Promise<void> {
    await this.evm.journal.checkpoint()
  }

  /** Throws away every change made since the last `snapshot`, nonces included. */
  async restore(): Promise<void> {
    await this.evm.journal.revert()
  }

  /** Runs a transaction. Without `to`, `data` is deployed as a new contract. */
  async send({ data = "0x", from, gas = DEFAULT_GAS, to, value = 0n }: SendParams): Promise<TxResult> {
    const caller = createAddressFromString(from)
    const { createdAddress, execResult } = await this.evm.runCall({
      block: this.block(),
      caller,
      data: hexToBytes(data),
      gasLimit: gas,
      origin: caller,
      to: to ? createAddressFromString(to) : undefined,
      value,
    })
    const ok = execResult.exceptionError === undefined
    return {
      created: ok && createdAddress ? getAddress(createdAddress.toString()) : undefined,
      gasUsed: execResult.executionGasUsed,
      logs: (execResult.logs ?? []).map(([address, topics, logData]) => ({
        address: getAddress(bytesToHex(address)),
        data: bytesToHex(logData),
        topics: topics.map((topic) => bytesToHex(topic)) as [Hex, ...Hex[]],
      })),
      ok,
      output: bytesToHex(execResult.returnValue),
    }
  }

  /** Runs a read-only call that changes nothing, not even the caller's nonce. */
  async call({ data, from, to }: { data: Hex; from?: Address; to: Address }): Promise<TxResult> {
    const caller = createAddressFromString(from ?? `0x${"00".repeat(20)}`)
    const { execResult } = await this.evm.runCall({
      block: this.block(),
      caller,
      data: hexToBytes(data),
      gasLimit: DEFAULT_GAS,
      isStatic: true,
      origin: caller,
      skipNonceIncrement: true,
      to: createAddressFromString(to),
    })
    return {
      gasUsed: execResult.executionGasUsed,
      logs: [],
      ok: execResult.exceptionError === undefined,
      output: bytesToHex(execResult.returnValue),
    }
  }

  /** Deploys a compiled contract and returns its address. Throws if the constructor reverts. */
  async deploy(from: Address, { abi, bytecode }: { abi: Abi; bytecode: Hex }, args: unknown[] = []): Promise<Address> {
    const result = await this.send({ data: encodeDeployData({ abi, args, bytecode }), from })
    if (!result.created) {
      throw new Error(`Deployment reverted: ${describeRevert(abi, result.output)}`)
    }
    return result.created
  }
}

/** The name of the custom error in `output`, with its arguments, or the raw data. */
export const describeRevert = (abi: Abi, output: Hex): string => {
  try {
    const { args, errorName } = decodeErrorResult({ abi, data: output })
    return args && args.length > 0 ? `${errorName}(${args.join(", ")})` : errorName
  } catch {
    return output
  }
}

/** A handle on one deployed contract: `write` sends transactions, `read` makes static calls. */
export const contractAt = (evm: MetisEvm, address: Address, abi: Abi) => ({
  abi,
  address,
  /** Static call. Throws with the decoded error if it reverts. */
  read: async <T = unknown>(functionName: string, args: unknown[] = [], from?: Address): Promise<T> => {
    const result = await evm.call({ data: encodeFunctionData({ abi, args, functionName }), from, to: address })
    if (!result.ok) {
      throw new Error(describeRevert(abi, result.output))
    }
    return decodeFunctionResult({ abi, data: result.output, functionName }) as T
  },
  /** Transaction. Never throws on revert: check `ok` and `error`. */
  write: async (
    from: Address,
    functionName: string,
    args: unknown[] = [],
    options: { gas?: bigint; value?: bigint } = {}
  ): Promise<TxResult & { error?: string }> => {
    const result = await evm.send({
      data: encodeFunctionData({ abi, args, functionName }),
      from,
      to: address,
      ...options,
    })
    return result.ok ? result : { ...result, error: describeRevert(abi, result.output) }
  },
})

export type TestContract = ReturnType<typeof contractAt>
