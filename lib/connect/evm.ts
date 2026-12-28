import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common"
import type { EVMOpts, EVMRunCallOpts } from "@ethereumjs/evm"
import { createEVM, EVMError } from "@ethereumjs/evm"
import type { Address } from "@ethereumjs/util"
import {
  bigIntToBytes,
  bytesToBigInt,
  createAddressFromString,
  createZeroAddress,
  setLengthLeft,
} from "@ethereumjs/util"
import { bytesToHex, concatHex, hexToBytes } from "viem"
import type { ConstructorProblem } from "@/lib/connect/diagnostics"
import { runtimeTemplate } from "@/lib/connect/runtime"
import type { Build } from "@/lib/connect/schema"

// The disposable chain inside the restricted worker. It follows the gas rules of
// the testnet a build is for, so that gasUsed and maxGas mean the same there.
// Both testnets left Ethereum's 2024 prices behind: new state costs several times
// more on Sepolia since Glamsterdam (EIP-8037), and Amoy charges its own prices
// for cold storage and precompiles since Chicago (PIP-88).

const slot = (key: bigint) => setLengthLeft(bigIntToBytes(key), 32)

// EthereumJS has one price for a cold slot. PIP-88 has two, so reads get their own.
const sload: NonNullable<EVMOpts["customOpcodes"]>[number] = {
  opcode: 0x54,
  opcodeName: "SLOAD",
  baseFee: 0,
  gasFunction: ({ interpreter, stack }, gas) => {
    const key = slot(stack.peek()[0])
    const { bytes } = interpreter.getAddress()
    const warm = interpreter.journal.isWarmedStorage(bytes, key)
    interpreter.journal.addWarmedStorage(bytes, key)
    return Promise.resolve(gas + (warm ? 100n : 5460n))
  },
  logicFunction: async ({ interpreter, stack }) => {
    stack.push(bytesToBigInt(await interpreter.storageLoad(slot(stack.pop()))))
  },
}
const pip88 = {
  1679: {
    blake2RoundGas: 22,
    bn254AddGas: 540,
    bn254MulGas: 12_600,
    bn254PairingGas: 67_500,
    bn254PairingWordGas: 51_000,
  },
  2537: {
    bls12381G1AddGas: 1050,
    bls12381G1MulGas: 73_200,
    bls12381G2AddGas: 1620,
    bls12381G2MulGas: 144_000,
    bls12381MapG1Gas: 15_400,
    bls12381MapG2Gas: 66_640,
    bls12381PairingBaseGas: 109_330,
    bls12381PairingPerPairGas: 94_540,
  },
  2929: { coldsloadGas: 2940, sstoreCleanEIP2200Gas: 2060 },
}

export async function createTestnet(chainId: number) {
  const sepolia = chainId === 11_155_111
  const common = createCustomCommon({ chainId }, Mainnet, { hardfork: sepolia ? Hardfork.Amsterdam : Hardfork.Osaka })
  const evm = await createEVM({ common, ...(sepolia ? {} : { customOpcodes: [sload] }) })
  if (!sepolia) {
    common.updateParams(pip88)
  }
  return evm
}
type Testnet = Awaited<ReturnType<typeof createTestnet>>

export const defaultCaller = createAddressFromString("0x1000000000000000000000000000000000000001")

// runCall is a message-level API. Accounts and contract state persist between
// calls, while access warmth, original SSTORE values, transient state and the
// reservoir that pays for new state first belong to one transaction.
export async function transaction(evm: Testnet, options: EVMRunCallOpts, reservoir = 0n) {
  const { caller = defaultCaller, to } = options
  await evm.journal.cleanup()
  evm.stateManager.originalStorageCache.clear()
  evm.transientStorage.clear()
  evm.stateGasReservoir = reservoir
  for (const address of evm.precompiles.keys()) {
    evm.journal.addAlwaysWarmAddress(address)
  }
  for (const address of [createZeroAddress(), caller, to]) {
    if (address) {
      evm.journal.addAlwaysWarmAddress(address.toString())
    }
  }
  const result = await evm.runCall({ ...options, caller, origin: caller })
  return { ...result, gasUsed: result.execResult.executionGasUsed + reservoir - evm.stateGasReservoir }
}

const { CODESIZE_EXCEEDS_MAXIMUM, OUT_OF_GAS, REVERT } = EVMError.errorMessages
const problems: Record<string, ConstructorProblem> = {
  [CODESIZE_EXCEEDS_MAXIMUM]: "CONSTRUCTOR_CODE_TOO_LARGE",
  [OUT_OF_GAS]: "CONSTRUCTOR_OUT_OF_GAS",
  [REVERT]: "CONSTRUCTOR_REVERTED",
}

// Enough for the largest contract either network accepts. Sepolia takes the gas
// for new state, code included, from a budget of its own.
const creationGas = 10_000_000n
const creationStateGas = 50_000_000n

// Runs the constructor and compares what it installed with what solc compiled.
// Inline assembly in a constructor can return any code, even a single STOP, and
// every assertion would then run against the wrong program.
export async function createContract(
  evm: Testnet,
  {
    creation,
    constructorData,
    runtime,
    immutableReferences,
  }: Pick<Build, "creation" | "constructorData" | "runtime" | "immutableReferences">
): Promise<{ problem: ConstructorProblem } | { problem?: undefined; address: Address; gasUsed: bigint }> {
  const { createdAddress, execResult, gasUsed } = await transaction(
    evm,
    { data: hexToBytes(concatHex([creation, constructorData])), gasLimit: creationGas },
    evm.common.isActivatedEIP(8037) ? creationStateGas : 0n
  )
  const failure = execResult.exceptionError?.error
  if (failure) {
    return { problem: problems[failure] ?? "CONSTRUCTOR_HALTED" }
  }
  const code = createdAddress && bytesToHex(await evm.stateManager.getCode(createdAddress))
  if (!(createdAddress && code && runtimeTemplate(code, immutableReferences) === runtime)) {
    return { problem: "CONSTRUCTOR_OTHER_CODE" }
  }
  return { address: createdAddress, gasUsed }
}
