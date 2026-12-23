// Bundled into a standalone Node process. Nothing from an MCP request is ever
// a filename, URL, JS program, host callback, command argument or shell input.
import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common"
import { createEVM } from "@ethereumjs/evm"
import { bytesToHex, createAddressFromString, hexToBytes } from "@ethereumjs/util"
import type { CompilationError, SolcOutput } from "solc"
import type { AbiParameter, Hex } from "viem"
import { encodeAbiParameters } from "viem"
import type { CaseResult, Diagnostic, TestCase, WorkerJob, WorkerResult } from "@/lib/connect/schema"

const isCode = /^(?:[\da-f]{2})+$/u
const isBytes = /^0x(?:[\da-fA-F]{2})*$/u
const numberPattern = /^-?(?:0|[1-9]\d*)$/u
const integerType = /^u?int\d+$/u
const bytesType = /^bytes(?:\d+)?$/u
const errorCode = /^\d{1,6}$/u
const safeKind = /^[A-Za-z]{1,40}$/u

// A compiler's formatted messages and even its short 'message' can include
// arbitrary source. Return only fixed categories, codes and UTF-8 byte offsets.
function diagnostic(error: CompilationError): Diagnostic {
  return {
    code: errorCode.test(error.errorCode) ? error.errorCode : "unknown",
    kind: safeKind.test(error.type) ? error.type : "SolidityError",
    severity: error.severity === "error" ? "error" : "warning",
    start: error.sourceLocation?.start,
    end: error.sourceLocation?.end,
  }
}

function argument(type: string, value: string) {
  if (integerType.test(type) && numberPattern.test(value) && value.length <= 79) {
    return BigInt(value)
  }
  if (type === "bool" && (value === "true" || value === "false")) {
    return value === "true"
  }
  if (type === "string" || ((type === "address" || bytesType.test(type)) && isBytes.test(value))) {
    return value
  }
  throw new Error("Unsupported constructor argument")
}

function encodeArguments(inputs: readonly AbiParameter[], args: string[]): Hex {
  if (inputs.length !== args.length) {
    throw new Error("Constructor argument count mismatch")
  }
  return encodeAbiParameters(
    inputs,
    inputs.map(({ type }, index) => argument(type, args[index]))
  )
}

async function compile({
  request,
  evmVersion,
  version,
}: Extract<WorkerJob, { kind: "compile" }>): Promise<WorkerResult> {
  const { default: solc } = await import("solc")
  const { contractName, source, constructorArgs = [] } = request
  const file = `${contractName}.sol`
  if (!solc.version().startsWith(`${version.slice(1)}.Emscripten.`)) {
    return { kind: "error", code: "SANDBOX_FAILED" }
  }
  const input = JSON.stringify({
    language: "Solidity",
    settings: {
      evmVersion,
      optimizer: { enabled: true, runs: 200 },
      outputSelection: {
        [file]: {
          [contractName]: [
            "abi",
            "evm.bytecode.object",
            "evm.deployedBytecode.object",
            "evm.deployedBytecode.immutableReferences",
            "evm.methodIdentifiers",
          ],
        },
      },
    },
    sources: { [file]: { content: source } },
  })
  // No import callback. solc can only see the one source unit above.
  const output: SolcOutput = JSON.parse(solc.compile(input))
  const errors = output.errors ?? []
  const diagnostics = errors
    .map(diagnostic)
    .sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error"))
    .slice(0, 12)
  if (errors.some((e) => e.severity === "error")) {
    return { kind: "error", code: "COMPILE_ERROR", diagnostics }
  }
  const contracts = output.contracts?.[file]
  const contract = contracts && Object.hasOwn(contracts, contractName) ? contracts[contractName] : undefined
  if (!contract) {
    return { kind: "error", code: "UNSUPPORTED_ARTIFACT", diagnostics }
  }
  const { bytecode, deployedBytecode, methodIdentifiers } = contract.evm
  if (
    !(isCode.test(bytecode.object) && isCode.test(deployedBytecode.object)) ||
    deployedBytecode.object.length > 49_152
  ) {
    return { kind: "error", code: "UNSUPPORTED_ARTIFACT", diagnostics }
  }
  const immutable = (deployedBytecode as { immutableReferences?: Record<string, unknown> }).immutableReferences
  const ctor = contract.abi.find((item) => item.type === "constructor")
  let constructorData: Hex
  try {
    constructorData = encodeArguments(ctor?.inputs ?? [], constructorArgs)
  } catch {
    return { kind: "error", code: "INVALID_ARGUMENTS" }
  }
  if (bytecode.object.length + constructorData.length - 2 > 98_304) {
    return { kind: "error", code: "UNSUPPORTED_ARTIFACT" }
  }
  return {
    kind: "compiled",
    build: {
      compilerVersion: version,
      input,
      creation: `0x${bytecode.object}`,
      constructorData,
      runtime: `0x${deployedBytecode.object}`,
      hasImmutables: Object.keys(immutable ?? {}).length > 0,
      methods: methodIdentifiers,
      diagnostics,
    },
  }
}

const calldata = (test: TestCase, methods: Record<string, string>): Hex | null => {
  if ((test.expect === "return") !== (test.output !== undefined)) {
    return null
  }
  if (isBytes.test(test.call)) {
    return test.call as Hex
  }
  if (!(test.call.endsWith("()") && Object.hasOwn(methods, test.call))) {
    return null
  }
  return `0x${methods[test.call]}`
}

async function runTests({ build, cases, chainId }: Extract<WorkerJob, { kind: "test" }>): Promise<WorkerResult> {
  const common = createCustomCommon({ chainId }, Mainnet, { hardfork: Hardfork.Cancun })
  const evm = await createEVM({ common })
  const caller = createAddressFromString("0x1000000000000000000000000000000000000001")
  const creation = await evm.runCall({
    caller,
    origin: caller,
    data: hexToBytes(`${build.creation}${build.constructorData.slice(2)}`),
    gasLimit: 5000000n,
  })
  const to = creation.createdAddress
  if (!to || creation.execResult.exceptionError || !creation.execResult.returnValue.length) {
    return { kind: "error", code: "CONSTRUCTOR_FAILED" }
  }
  // Inline assembly in a constructor can return arbitrary code, even STOP.
  // Check the installed code before any assertion can succeed on the wrong
  // program. Immutable slots are patched at creation and are test-only.
  if (!build.hasImmutables && bytesToHex(await evm.stateManager.getCode(to)) !== build.runtime) {
    return { kind: "error", code: "RUNTIME_MISMATCH" }
  }
  const results: CaseResult[] = []
  for (const [index, test] of cases.entries()) {
    const data = calldata(test, build.methods)
    if (data === null) {
      return { kind: "error", code: "INVALID_TEST" }
    }
    // biome-ignore lint/performance/noAwaitInLoops: each test observes the state left by the preceding call.
    const { execResult } = await evm.runCall({ caller, origin: caller, to, data: hexToBytes(data), gasLimit: 500000n })
    const failure = execResult.exceptionError?.error
    const otherOutcome = failure ? "exception" : "return"
    const outcome = failure === "revert" ? "revert" : otherOutcome
    const passed =
      test.expect === "revert"
        ? outcome === "revert"
        : outcome === "return" &&
          (test.expect === "success" || test.output?.toLowerCase() === bytesToHex(execResult.returnValue))
    results.push({ index, passed, gasUsed: execResult.executionGasUsed.toString(), outcome } as const)
  }
  return { kind: "tested", results }
}

async function main(): Promise<WorkerResult> {
  // Refuse runtimes that cannot enforce network denial, even in local demos.
  if (
    !(process.allowedNodeEnvironmentFlags.has("--allow-net") && process.permission) ||
    process.permission.has("net") ||
    process.permission.has("fs.write") ||
    process.permission.has("child")
  ) {
    return { kind: "error", code: "SANDBOX_FAILED" }
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }
  const job: WorkerJob = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  return job.kind === "compile" ? compile(job) : runTests(job)
}

main()
  .then((result) => process.stdout.write(JSON.stringify(result)))
  .catch(() => process.stdout.write('{"kind":"error","code":"SANDBOX_FAILED"}'))
