import type { Abi } from "viem"
import { z } from "zod"
import { MAX_DEPENDENCIES, MAX_SOURCE_BYTES, unitName } from "@/lib/connect/project"

export const networks = [80_002, 11_155_111] as const
export const scopes = ["contracts.read", "contracts.build", "contracts.deploy", "contracts.verify"] as const
export type Scope = (typeof scopes)[number]
export const permissions: Record<Scope, string> = {
  "contracts.read":
    "Read networks, code hashes, receipts, verification and your deployed contract values. Getter arguments go to the chain provider.",
  "contracts.build":
    "Compile private Solidity, inspect ABI, storage and gas, and run local EVM checks. Builds expire in 24 hours.",
  "contracts.deploy": "Estimate gas and request a testnet deployment. Each send needs your approval here.",
  "contracts.verify": "Request public explorer verification. Publishing source needs a separate approval here.",
}

const hexBytes = /^0x(?:[\da-fA-F]{2})*$/u
const identifier = /^[a-zA-Z_][a-zA-Z_0-9]*$/u
const sha = /^0x[0-9a-f]{64}$/u
const values = z.array(z.string().max(1024)).max(16)
const safeName = z.string().min(1).max(64).regex(identifier)
const bytes = z.string().max(2050).regex(hexBytes)
const network = z
  .union([z.literal(80_002), z.literal(11_155_111)])
  .describe("Explicit testnet chain ID. Polygon Amoy 80002 or Ethereum Sepolia 11155111.")
const artifactId = z.string().regex(sha).describe("Immutable artifact ID from compile_contract.")
const deploymentId = z.uuid().describe("The requestId used to prepare this deployment.")

export const compileInput = z.strictObject({
  chainId: network,
  contractName: safeName.describe("Name of the concrete contract in the entry file."),
  source: z
    .string()
    .min(1)
    .max(MAX_SOURCE_BYTES)
    .describe(
      "UTF-8 entry source, named <contractName>.sol. Include every imported file in dependencies. No secrets. Must accept solc 0.8.39."
    ),
  dependencies: z
    .array(
      z.strictObject({
        path: z
          .string()
          .max(144)
          .regex(unitName)
          .describe("Relative Solidity source-unit name, e.g. lib/Math.sol. No URLs, backslashes or parent traversal."),
        source: z.string().min(1).max(MAX_SOURCE_BYTES),
      })
    )
    .max(MAX_DEPENDENCIES)
    .optional()
    .describe("Up to 8 additional .sol files. Combined UTF-8 limit 49152 bytes. No network or filesystem imports."),
  constructorArgs: z
    .array(z.string().max(1024))
    .max(16)
    .optional()
    .describe("Positional scalar ABI values as strings. Decimal integers, true/false, 0x bytes or address, or text."),
})
export type CompileInput = z.infer<typeof compileInput>

// What each test call may use, and so the most that maxGas can allow.
export const CALL_GAS = 3_000_000
const exceptions = ["OUT_OF_GAS", "INVALID_OPCODE", "OTHER"] as const

const testCase = z.strictObject({
  call: z
    .string()
    .min(1)
    .max(2050)
    .describe("Exact canonical ABI signature such as set(uint256) with args, or 0x calldata."),
  expect: z
    .enum(["success", "revert", "return", "exception"])
    .describe(
      "success and return need a normal return. revert needs an explicit revert. exception needs a call that stops without one, for example by running out of gas."
    ),
  exception: z
    .enum(exceptions)
    .optional()
    .describe("Require this kind with expect=exception. An endless loop is OUT_OF_GAS."),
  args: values.optional().describe("Positional scalar arguments as strings. Omit with raw calldata."),
  simulatedValueWei: z
    .string()
    .max(19)
    .regex(/^(?:0|[1-9]\d{0,17}|1000000000000000000)$/u)
    .optional()
    .describe(
      "Local EVM only. Decimal wei from 0 to 10^18 for a payable call. An underfunded synthetic caller is topped up to this amount. No actual payment."
    ),
  from: z
    .string()
    .regex(/^0x[\da-fA-F]{40}$/u)
    .optional()
    .describe("Synthetic EVM caller. Defaults to the constructor caller. No wallet or RPC."),
  output: bytes.optional().describe("Exact ABI return bytes. With expect=return supply output or returns."),
  returns: values.optional().describe("Expected scalar return values as strings for a named ABI function."),
  revertWith: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe("Require this error signature, e.g. NotOwner(address), or four-byte 0x selector with expect=revert."),
  revertArgs: values
    .optional()
    .describe(
      "Exact scalar arguments in declaration order. Requires a named revertWith signature, including Error(string) or Panic(uint256)."
    ),
  emits: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe(
      "Require a named event from this contract, e.g. Changed(uint256). Checks the topic alone unless eventArgs is given."
    ),
  eventArgs: values
    .optional()
    .describe(
      "Require all indexed and non-indexed scalar arguments on one matching event in declaration order. Use un-hashed strings and 0x bytes. Requires emits."
    ),
  maxGas: z
    .number()
    .int()
    .min(1)
    .max(CALL_GAS)
    .optional()
    .describe("Upper bound on execution gas for this call. A higher result fails the check."),
})
export const testInput = z.strictObject({
  artifactId,
  cases: z
    .array(testCase)
    .min(1)
    .max(12)
    .describe(
      "Ordered calls sharing state in a disposable local EVM. Never calls an RPC. At least one must check a return value, a revert, an exception or an event, or the suite earns no testId."
    ),
})
export type TestCase = z.infer<typeof testCase>
export const previewInput = z.strictObject({
  sponsor: z
    .literal("w3gpt")
    .optional()
    .describe(
      "Explicitly request the web app’s W3GPT agent deployer for Sepolia when get_networks.agentSponsor is available. Omit walletAddress. A human must approve the exact transaction."
    ),
  walletAddress: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/u)
    .optional()
    .describe(
      "Public address of your disposable testnet EOA. The human signs only in their own wallet after browser review. Omit for explicit W3GPT sponsorship or a configured dedicated signer."
    ),
  artifactId,
  chainId: network,
  requestId: z.uuid().describe("Generate a fresh UUID for one deployment. Reuse it unchanged for every retry."),
  testId: z.string().regex(sha).describe("A passing testId for the same artifact."),
})
export type PreviewInput = z.infer<typeof previewInput>
export const inspectInput = z.strictObject({
  artifactId,
  section: z
    .enum(["abi", "methods", "storage", "gas"])
    .optional()
    .describe(
      "Choose the function and error ABI, method selectors, top-level storage slots, or static gas estimates. Defaults to abi."
    ),
  offset: z.number().int().min(0).max(65_535).optional(),
  limit: z.number().int().min(1).max(40).optional(),
})
export const checkCodeInput = z.strictObject({
  artifactId,
  chainId: network,
  address: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/u)
    .describe(
      "Public testnet contract address. Only the address and optional public transaction hash go to the chain provider."
    ),
  transactionHash: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/u)
    .optional()
    .describe(
      "Optional direct contract creation transaction. Include it to compare the mined input and receipt as well as runtime code."
    ),
})
export const compareInput = z.strictObject({
  before: artifactId.describe("Baseline artifact ID from compile_contract."),
  after: artifactId.describe("Candidate artifact ID on the same chain and connection."),
  offset: z.number().int().min(0).max(65_535).optional(),
  limit: z.number().int().min(1).max(40).optional(),
})
export const statusInput = z.strictObject({ deploymentId })
export const readDeploymentInput = z.strictObject({
  deploymentId,
  artifactId,
  chainId: network,
  call: z
    .string()
    .max(256)
    .regex(/^[a-zA-Z_$][a-zA-Z0-9_$]*\([a-z0-9,]*\)$/u)
    .describe(
      "Exact view or pure function signature from this artifact, e.g. owner() or hasRole(bytes32,address). No raw calldata."
    ),
  args: z
    .array(z.string().max(80))
    .max(8)
    .optional()
    .describe(
      "Public arguments sent to the chain provider. Use strings for addresses, decimal integers, booleans or bytes32 role IDs. Never supply secrets."
    ),
  at: z
    .enum(["deployment", "latest"])
    .optional()
    .describe(
      "End of the confirmed deployment block (default) or the latest observed block. Results include the exact block hash."
    ),
})
export type ReadDeploymentInput = z.infer<typeof readDeploymentInput>
export const tools = {
  check_deployed_code: { input: checkCodeInput, scope: "contracts.read" },
  get_networks: { input: z.strictObject({}), scope: "contracts.read" },
  compile_contract: { input: compileInput, scope: "contracts.build" },
  inspect_artifact: { input: inspectInput, scope: "contracts.build" },
  compare_artifacts: { input: compareInput, scope: "contracts.build" },
  run_tests: { input: testInput, scope: "contracts.build" },
  prepare_deployment: { input: previewInput, scope: "contracts.deploy" },
  deployment_status: { input: statusInput, scope: "contracts.read" },
  read_deployment: { input: readDeploymentInput, scope: "contracts.read" },
  request_verification: { input: statusInput, scope: "contracts.verify" },
} as const
export type ToolName = keyof typeof tools

export function requiredScopes(name: ToolName): Scope[] {
  return name === "check_deployed_code" || name === "read_deployment"
    ? ["contracts.read", "contracts.build"]
    : [tools[name].scope]
}

export type Diagnostic = {
  file?: string
  line?: number
  column?: number
  hint?: string
  code: string
  severity: "error" | "warning"
  kind: string
  start?: number
  end?: number
}
export type Build = {
  compilerVersion: string
  input: string
  creation: `0x${string}`
  constructorData: `0x${string}`
  runtime: `0x${string}`
  abi?: Abi
  storageLayoutSha256?: string
  storage?: { label: string; slot: string; offset: number; type: string; bytes: string; encoding: string }[]
  gas?: Record<string, string>
  methods: Record<string, string>
  hasImmutables: boolean
  immutableReferences?: Record<string, { start: number; length: number }[]>
  diagnostics: Diagnostic[]
}
export type CaseResult = {
  reason?:
    | "OUTCOME"
    | "RETURN_VALUE"
    | "REVERT_SELECTOR"
    | "REVERT_ARGUMENTS"
    | "MISSING_EVENT"
    | "EVENT_ARGUMENTS"
    | "GAS_BUDGET"
  index: number
  passed: boolean
  gasUsed: string
  outcome: "return" | "revert" | "exception"
  exception?: (typeof exceptions)[number]
}
export type WorkerJob =
  | { kind: "compile"; request: CompileInput; evmVersion: string; version: string }
  | {
      kind: "test"
      chainId: number
      build: Pick<Build, "creation" | "constructorData" | "methods" | "runtime" | "immutableReferences" | "abi">
      cases: TestCase[]
    }
export type WorkerResult =
  | { kind: "compiled"; build: Build }
  | { kind: "tested"; creationGasUsed: string; results: CaseResult[] }
  | {
      kind: "error"
      code:
        | "INVALID_REQUEST"
        | "TOO_LARGE"
        | "COMPILE_ERROR"
        | "INVALID_ARGUMENTS"
        | "INVALID_TEST"
        | "CONSTRUCTOR_FAILED"
        | "RUNTIME_MISMATCH"
        | "UNSUPPORTED_ARTIFACT"
        | "SANDBOX_FAILED"
      diagnostics?: Diagnostic[]
    }
