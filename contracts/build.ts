import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { SolcInput, SolcOutput } from "solc"
import solc from "solc"
import type { Abi, Hex } from "viem"

// Compiles the W3GPT Agent Hub exactly as it is deployed. The hub's address is
// derived from its creation bytecode (CREATE2), and the bytecode ends in a hash
// of the compiler's metadata, which covers the source text, the source file
// name and these settings. Changing any of them changes the address, so the
// build is pinned here and its output is committed under contracts/artifacts.
//
// Used by scripts/build-agent-hub.ts and the tests only. Application code
// imports the generated ABI from lib/agent-hub/abi.ts.

export const HUB_CONTRACT_NAME = "W3GPTAgentHub"
export const HUB_SOURCE_NAME = "W3GPTAgentHub.sol"
/** Metis runs a pre-Cancun EVM; shanghai is the newest target it executes. */
export const HUB_EVM_VERSION = "shanghai"
export const HUB_OPTIMIZER_RUNS = 200

export const CONTRACTS_DIR = import.meta.dir
export const HUB_SOURCE_PATH = join(CONTRACTS_DIR, HUB_SOURCE_NAME)
export const HUB_ARTIFACT_PATH = join(CONTRACTS_DIR, "artifacts", `${HUB_CONTRACT_NAME}.json`)
export const HUB_STANDARD_INPUT_PATH = join(CONTRACTS_DIR, "artifacts", `${HUB_CONTRACT_NAME}.standard-input.json`)

export type CompiledSolidity = {
  abi: Abi
  /** Creation bytecode, without constructor arguments. */
  bytecode: Hex
  /** Runtime bytecode as the compiler emits it (immutables are still zero). */
  deployedBytecode: Hex
}

export type HubArtifact = {
  abi: Abi
  bytecode: Hex
  compilerVersion: string
  contractName: string
  evmVersion: string
  optimizerRuns: number
  sourceName: string
}

const toInput = (sources: Record<string, string>): SolcInput => ({
  language: "Solidity",
  settings: {
    evmVersion: HUB_EVM_VERSION,
    optimizer: { enabled: true, runs: HUB_OPTIMIZER_RUNS },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
  sources: Object.fromEntries(Object.entries(sources).map(([name, content]) => [name, { content }])),
})

/**
 * Compiles `sources` with the bundled compiler and the hub's settings. Throws on
 * any error, and on warnings too unless `allowWarnings` is set (test fixtures use
 * deprecated features on purpose).
 */
export const compileSolidity = (
  sources: Record<string, string>,
  { allowWarnings = false }: { allowWarnings?: boolean } = {}
): Record<string, Record<string, CompiledSolidity>> => {
  const output: SolcOutput = JSON.parse(solc.compile(JSON.stringify(toInput(sources))))
  const problems = (output.errors ?? []).filter((problem) => !(allowWarnings && problem.severity === "warning"))
  if (problems.length > 0) {
    throw new Error(problems.map((problem) => problem.formattedMessage).join("\n"))
  }
  return Object.fromEntries(
    Object.entries(output.contracts).map(([file, contracts]) => [
      file,
      Object.fromEntries(
        Object.entries(contracts).map(([name, contract]) => [
          name,
          {
            abi: contract.abi,
            bytecode: `0x${contract.evm.bytecode.object}` as Hex,
            deployedBytecode: `0x${contract.evm.deployedBytecode.object}` as Hex,
          },
        ])
      ),
    ])
  )
}

export const readHubSource = (): string => readFileSync(HUB_SOURCE_PATH, "utf8")

/** The standard JSON input to give a block explorer when verifying the hub. */
export const getHubStandardInput = (): SolcInput => toInput({ [HUB_SOURCE_NAME]: readHubSource() })

/** e.g. "v0.8.39+commit.ce47f2c8", the form block explorers expect. */
export const getBundledCompilerVersion = (): string => {
  const [version, commit] = solc.version().split("+")
  return `v${version}+${commit.split(".").slice(0, 2).join(".")}`
}

export const compileAgentHub = (): HubArtifact => {
  const { abi, bytecode } = compileSolidity({ [HUB_SOURCE_NAME]: readHubSource() })[HUB_SOURCE_NAME][HUB_CONTRACT_NAME]
  return {
    abi,
    bytecode,
    compilerVersion: getBundledCompilerVersion(),
    contractName: HUB_CONTRACT_NAME,
    evmVersion: HUB_EVM_VERSION,
    optimizerRuns: HUB_OPTIMIZER_RUNS,
    sourceName: HUB_SOURCE_NAME,
  }
}

export const readHubArtifact = (): HubArtifact => JSON.parse(readFileSync(HUB_ARTIFACT_PATH, "utf8"))
