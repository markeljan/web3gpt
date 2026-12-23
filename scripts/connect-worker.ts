// Bundled into a standalone Node process. Nothing from an MCP request is ever
// a host filename, URL, JS program, host callback, command argument or shell input.
import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common"
import { createEVM } from "@ethereumjs/evm"
import { bytesToHex, createAddressFromString, createZeroAddress, hexToBytes } from "@ethereumjs/util"
import type { SolcOutput } from "solc"
import type { Hex } from "viem"
import { checkCase, encodeArguments, prepareCase } from "@/lib/connect/assertions"
import { diagnostics as describeDiagnostics } from "@/lib/connect/diagnostics"
import { storageDigest } from "@/lib/connect/layout"
import { projectSources } from "@/lib/connect/project"
import type { Build, CaseResult, WorkerJob, WorkerResult } from "@/lib/connect/schema"

const isCode = /^(?:[\da-f]{2})+$/u

async function compile({
  request,
  evmVersion,
  version,
}: Extract<WorkerJob, { kind: "compile" }>): Promise<WorkerResult> {
  const { default: solc } = await import("solc")
  const { contractName, constructorArgs = [] } = request
  const project = projectSources(request)
  if (project.error) {
    return { kind: "error", code: project.error }
  }
  const { entry: file, sources } = project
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
            "storageLayout",
            "evm.gasEstimates",
            "evm.bytecode.object",
            "evm.deployedBytecode.object",
            "evm.deployedBytecode.immutableReferences",
            "evm.methodIdentifiers",
          ],
        },
      },
    },
    sources,
  })
  // No import callback. solc can only see the source units supplied above.
  const output: SolcOutput = JSON.parse(solc.compile(input))
  const errors = output.errors ?? []
  const diagnostics = describeDiagnostics(errors, sources)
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
  const { immutableReferences } = deployedBytecode as Pick<Build, "immutableReferences">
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
      hasImmutables: Object.keys(immutableReferences ?? {}).length > 0,
      immutableReferences,
      abi: contract.abi,
      methods: methodIdentifiers,
      gas: contract.evm.gasEstimates?.external ?? {},
      storageLayoutSha256: storageDigest(contract.storageLayout),
      storage: (contract.storageLayout?.storage ?? []).map(({ label, offset, slot, type }) => {
        const details = contract.storageLayout.types[type]
        return { label, offset, slot, type: details.label, bytes: details.numberOfBytes, encoding: details.encoding }
      }),
      diagnostics,
    },
  }
}

type TestEvm = Awaited<ReturnType<typeof createEVM>>

// runCall is a message-level API. Account and contract state persists between
// cases, while access warmth, original SSTORE values and transient state are
// transaction-local. Reapply the Cancun warm set for every independent call.
async function transaction(evm: TestEvm, options: Parameters<TestEvm["runCall"]>[0]) {
  await evm.journal.cleanup()
  evm.stateManager.originalStorageCache.clear()
  evm.transientStorage.clear()
  for (const address of evm.precompiles.keys()) {
    evm.journal.addAlwaysWarmAddress(address)
  }
  evm.journal.addAlwaysWarmAddress(createZeroAddress().toString())
  if (options.caller) {
    evm.journal.addAlwaysWarmAddress(options.caller.toString())
  }
  if (options.to) {
    evm.journal.addAlwaysWarmAddress(options.to.toString())
  }
  return evm.runCall(options)
}

// Solidity emits a zero-filled runtime template. Every reference to one
// immutable must have the same 32-byte value. Compare all other bytes too.
// Never use a template as proof of network code or for deployment.
function matchesRuntime(
  installed: Uint8Array,
  build: Pick<Build, "runtime" | "hasImmutables" | "immutableReferences">
) {
  if (build.runtime.length !== 2 + installed.length * 2) {
    return false
  }
  if (!build.hasImmutables) {
    return bytesToHex(installed) === build.runtime
  }
  const groups = Object.values(build.immutableReferences ?? {})
  if (!groups.length) {
    return false
  }
  const template = Uint8Array.from(installed)
  for (const group of groups) {
    let value: Hex | undefined
    for (const { start, length } of group) {
      if (!Number.isSafeInteger(start) || start < 0 || length !== 32 || start + length > installed.length) {
        return false
      }
      const actual = bytesToHex(installed.subarray(start, start + length))
      if (value !== undefined && value !== actual) {
        return false
      }
      value = actual
      template.fill(0, start, start + length)
    }
    if (value === undefined) {
      return false
    }
  }
  return bytesToHex(template) === build.runtime
}

async function runTests({ build, cases, chainId }: Extract<WorkerJob, { kind: "test" }>): Promise<WorkerResult> {
  const common = createCustomCommon({ chainId }, Mainnet, { hardfork: Hardfork.Cancun })
  const evm = await createEVM({ common })
  const caller = createAddressFromString("0x1000000000000000000000000000000000000001")
  const creation = await transaction(evm, {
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
  if (!matchesRuntime(await evm.stateManager.getCode(to), build)) {
    return { kind: "error", code: "RUNTIME_MISMATCH" }
  }
  const results: CaseResult[] = []
  for (const [index, test] of cases.entries()) {
    let check: ReturnType<typeof prepareCase>
    try {
      check = prepareCase(test, build)
    } catch {
      return { kind: "error", code: "INVALID_TEST" }
    }
    const sender = test.from ? createAddressFromString(test.from) : caller
    // biome-ignore lint/performance/noAwaitInLoops: each test observes the state left by the preceding call.
    const { execResult } = await transaction(evm, {
      caller: sender,
      origin: sender,
      to,
      // Only the disposable local EVM can simulate a value transfer. Seed a
      // synthetic sender up to this call's bounded value if it is short.
      value: BigInt(test.simulatedValueWei ?? "0"),
      skipBalance: test.simulatedValueWei !== undefined,
      data: hexToBytes(check.data),
      gasLimit: 500000n,
    })
    const failure = execResult.exceptionError?.error
    const otherOutcome = failure ? "exception" : "return"
    const outcome = failure === "revert" ? "revert" : otherOutcome
    // Keep all log and revert bytes inside the disposable worker. Match
    // indexed topics and non-indexed data against the same emitting log.
    const logs = check.event
      ? (execResult.logs ?? []).flatMap(([address, indexed, data]) =>
          bytesToHex(address) === to.toString() && indexed.length
            ? [{ topics: indexed.map((topic) => bytesToHex(topic)), data: bytesToHex(data) }]
            : []
        )
      : []
    const reason = checkCase(test, check, {
      outcome,
      data: bytesToHex(execResult.returnValue),
      logs,
      gas: execResult.executionGasUsed,
    })
    results.push({
      index,
      passed: !reason,
      gasUsed: execResult.executionGasUsed.toString(),
      outcome,
      ...(reason ? { reason } : {}),
    })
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
