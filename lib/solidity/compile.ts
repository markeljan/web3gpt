import "server-only"
import type { SolcInput, SolcInputSources, SolcOutput } from "solc"
import type { Abi, Hash } from "viem"
import {
  explainEvmTargetError,
  getChainEvmTarget,
  getEvmVersion,
  getPackagePins,
} from "@/lib/solidity/compiler-version"
import { constructorReadsCaller } from "@/lib/solidity/constructor-caller"
import { getCompiler, resolveCompilerRelease } from "@/lib/solidity/solc-loader"
import { exactContractSources, getContractFileName, prepareContractSources } from "@/lib/solidity/utils"
import { ensureHashPrefix } from "@/lib/utils"

export type CompiledContract = {
  abi: Abi
  bytecode: Hash
  standardJsonInput: string
  sources: SolcInputSources
  /** Full solc version used, e.g. "v0.8.24+commit.e11b9ed9". Explorer verification must use the same one. */
  compilerVersion: string
  /**
   * True unless the constructor provably never reads `msg.sender` or
   * `tx.origin`. Only a constructor that ignores its caller behaves the same
   * when a factory creates the contract (see lib/solidity/constructor-caller.ts).
   */
  constructorReadsCaller: boolean
  /** The `evmVersion` the compiler was given, or undefined when an older compiler kept its own default. */
  evmVersion?: string
}

export async function compileContractSource({
  chainId,
  contractName,
  exact = false,
  sourceCode,
  sources: additionalSources,
  signal,
}: {
  /**
   * The chain the contract is for. It decides the EVM target: Metis runs a
   * pre-Cancun EVM and gets shanghai, everything else cancun. Omitted, the
   * default (cancun) is used.
   */
  chainId?: number
  contractName: string
  /** Compile only the given files, under the names they were given. */
  exact?: boolean
  sourceCode: string
  sources?: Record<string, string>
  /** Aborts fetching remote imports. */
  signal?: AbortSignal
}): Promise<CompiledContract> {
  const evmTarget = getChainEvmTarget(chainId)
  const sources = exact
    ? exactContractSources(contractName, sourceCode, additionalSources)
    : await prepareContractSources(contractName, sourceCode, additionalSources, {
        packagePins: getPackagePins(evmTarget),
        signal,
      })
  const release = await resolveCompilerRelease(sources)
  const solc = await getCompiler(release)
  const evmVersion = getEvmVersion(release, evmTarget)
  const standardJsonInput = JSON.stringify({
    language: "Solidity",
    settings: {
      ...(evmVersion ? { evmVersion } : {}),
      optimizer: {
        enabled: true,
        runs: 200,
      },
      outputSelection: {
        "*": {
          "*": ["*"],
        },
      },
    },
    sources,
  } satisfies SolcInput)

  const fileName = getContractFileName(contractName)
  const compileOutput: SolcOutput = JSON.parse(solc.compile(standardJsonInput))

  if (compileOutput.errors) {
    const errors = compileOutput.errors.filter((error) => error.severity === "error")
    if (errors.length > 0) {
      throw new Error(explainEvmTargetError(errors[0].formattedMessage, evmTarget))
    }
  }

  const contract = compileOutput.contracts[fileName]?.[contractName]
  if (!contract) {
    throw new Error(`Compiled contract ${contractName} was not found in ${fileName}`)
  }

  const bytecode = ensureHashPrefix(contract.evm.bytecode.object)
  // Typed as always present, but the output is whatever the selected compiler emitted.
  const runtimeBytecode = (contract.evm as { deployedBytecode?: { object?: string } }).deployedBytecode?.object
  return {
    abi: contract.abi,
    bytecode,
    compilerVersion: release.longVersion,
    constructorReadsCaller: constructorReadsCaller(bytecode, runtimeBytecode),
    evmVersion,
    sources,
    standardJsonInput,
  }
}
