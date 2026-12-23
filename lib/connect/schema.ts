import { z } from "zod"

export const networks = [80_002, 11_155_111] as const
export const scopes = ["contracts.read", "contracts.build", "contracts.deploy", "contracts.verify"] as const
export type Scope = (typeof scopes)[number]
export const permissions: Record<Scope, string> = {
  "contracts.read": "Read network support, deployment receipts and verification status.",
  "contracts.build": "Submit Solidity, compile and run local EVM checks. Builds stay private for 24 hours.",
  "contracts.deploy": "Estimate gas and request a testnet deployment. Each send needs your approval here.",
  "contracts.verify": "Request public explorer verification. Publishing source needs a separate approval here.",
}

const hexBytes = /^0x(?:[\da-fA-F]{2})*$/u
const identifier = /^[a-zA-Z_][a-zA-Z_0-9]*$/u
const sha = /^0x[0-9a-f]{64}$/u
const safeName = z.string().min(1).max(64).regex(identifier)
const bytes = z.string().max(2050).regex(hexBytes)
const network = z
  .union([z.literal(80_002), z.literal(11_155_111)])
  .describe("Explicit testnet chain ID. Polygon Amoy 80002 or Ethereum Sepolia 11155111.")
const artifactId = z.string().regex(sha).describe("Immutable artifact ID from compile_contract.")
const deploymentId = z.uuid().describe("The requestId used to prepare this deployment.")

export const compileInput = z.strictObject({
  chainId: network,
  contractName: safeName.describe("Name of the concrete contract in this one file."),
  source: z
    .string()
    .min(1)
    .max(49_152)
    .describe("Single UTF-8 Solidity file. No imports or secrets. Must accept solc 0.8.39."),
  constructorArgs: z
    .array(z.string().max(1024))
    .max(16)
    .optional()
    .describe("Positional scalar ABI values as strings. Decimal integers, true/false, 0x bytes or address, or text."),
})
export type CompileInput = z.infer<typeof compileInput>

const testCase = z.strictObject({
  call: z
    .string()
    .min(1)
    .max(2050)
    .describe("A zero-argument function signature such as count() or ABI-encoded 0x calldata."),
  expect: z.enum(["success", "revert", "return"]),
  output: bytes.optional().describe("Exact ABI-encoded return bytes. Required only with expect=return."),
})
export const testInput = z.strictObject({
  artifactId,
  cases: z
    .array(testCase)
    .min(1)
    .max(12)
    .describe("Ordered calls sharing state in a disposable local EVM. Never calls an RPC."),
})
export type TestCase = z.infer<typeof testCase>
export const previewInput = z.strictObject({
  artifactId,
  chainId: network,
  requestId: z.uuid().describe("Generate a fresh UUID for one deployment. Reuse it unchanged for every retry."),
  testId: z.string().regex(sha).describe("A passing testId for the same artifact."),
})
export type PreviewInput = z.infer<typeof previewInput>
export const statusInput = z.strictObject({ deploymentId })
export const tools = {
  get_networks: { input: z.strictObject({}), scope: "contracts.read" },
  compile_contract: { input: compileInput, scope: "contracts.build" },
  run_tests: { input: testInput, scope: "contracts.build" },
  prepare_deployment: { input: previewInput, scope: "contracts.deploy" },
  deployment_status: { input: statusInput, scope: "contracts.read" },
  request_verification: { input: statusInput, scope: "contracts.verify" },
} as const
export type ToolName = keyof typeof tools

export type Diagnostic = { code: string; severity: "error" | "warning"; kind: string; start?: number; end?: number }
export type Build = {
  compilerVersion: string
  input: string
  creation: `0x${string}`
  constructorData: `0x${string}`
  runtime: `0x${string}`
  methods: Record<string, string>
  hasImmutables: boolean
  diagnostics: Diagnostic[]
}
export type CaseResult = { index: number; passed: boolean; gasUsed: string; outcome: "return" | "revert" | "exception" }
export type WorkerJob =
  | { kind: "compile"; request: CompileInput; evmVersion: string; version: string }
  | {
      kind: "test"
      chainId: number
      build: Pick<Build, "creation" | "constructorData" | "methods" | "runtime" | "hasImmutables">
      cases: TestCase[]
    }
export type WorkerResult =
  | { kind: "compiled"; build: Build }
  | { kind: "tested"; results: CaseResult[] }
  | {
      kind: "error"
      code:
        | "COMPILE_ERROR"
        | "INVALID_ARGUMENTS"
        | "INVALID_TEST"
        | "CONSTRUCTOR_FAILED"
        | "RUNTIME_MISMATCH"
        | "UNSUPPORTED_ARTIFACT"
        | "SANDBOX_FAILED"
      diagnostics?: Diagnostic[]
    }
