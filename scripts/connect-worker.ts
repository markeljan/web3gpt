// Bundled into a standalone Node process. Nothing from an MCP request is ever
// a host filename, URL, JS program, host callback, command argument or shell input.
import { EVMError } from "@ethereumjs/evm"
import { bytesToHex, createAddressFromString, hexToBytes } from "@ethereumjs/util"
import type { SolcOutput } from "solc"
import type { Hex } from "viem"
import { checkCase, encodeArguments, prepareCase } from "@/lib/connect/assertions"
import { constructorDiagnostic, diagnostics as describeDiagnostics } from "@/lib/connect/diagnostics"
import { createContract, createTestnet, defaultCaller, transaction } from "@/lib/connect/evm"
import { storageDigest } from "@/lib/connect/layout"
import { projectSources } from "@/lib/connect/project"
import type { Build, CaseResult, WorkerJob, WorkerResult } from "@/lib/connect/schema"
import { CALL_GAS } from "@/lib/connect/schema"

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
  const program = {
    creation: `0x${bytecode.object}` as Hex,
    constructorData,
    runtime: `0x${deployedBytecode.object}` as Hex,
    immutableReferences,
  }
  const { problem } = await createContract(await createTestnet(request.chainId), program)
  return {
    kind: "compiled",
    build: {
      compilerVersion: version,
      input,
      ...program,
      hasImmutables: Object.keys(immutableReferences ?? {}).length > 0,
      abi: contract.abi,
      methods: methodIdentifiers,
      gas: contract.evm.gasEstimates?.external ?? {},
      storageLayoutSha256: storageDigest(contract.storageLayout),
      storage: (contract.storageLayout?.storage ?? []).map(({ label, offset, slot, type }) => {
        const details = contract.storageLayout.types[type]
        return { label, offset, slot, type: details.label, bytes: details.numberOfBytes, encoding: details.encoding }
      }),
      diagnostics: problem ? [constructorDiagnostic(problem, "warning"), ...diagnostics] : diagnostics,
    },
  }
}

const { INVALID_OPCODE, OUT_OF_GAS, REVERT } = EVMError.errorMessages
const kinds: Record<string, CaseResult["exception"]> = {
  [INVALID_OPCODE]: "INVALID_OPCODE",
  [OUT_OF_GAS]: "OUT_OF_GAS",
}
function outcomeOf(failure?: string): Pick<CaseResult, "outcome" | "exception"> {
  if (!failure) {
    return { outcome: "return" }
  }
  return failure === REVERT ? { outcome: "revert" } : { outcome: "exception", exception: kinds[failure] ?? "OTHER" }
}

async function runTests({ build, cases, chainId }: Extract<WorkerJob, { kind: "test" }>): Promise<WorkerResult> {
  const evm = await createTestnet(chainId)
  const contract = await createContract(evm, build)
  if (contract.problem) {
    return {
      kind: "error",
      code: contract.problem === "CONSTRUCTOR_OTHER_CODE" ? "RUNTIME_MISMATCH" : "CONSTRUCTOR_FAILED",
      diagnostics: [constructorDiagnostic(contract.problem, "error")],
    }
  }
  const to = contract.address
  const results: CaseResult[] = []
  for (const [index, test] of cases.entries()) {
    let check: ReturnType<typeof prepareCase>
    try {
      check = prepareCase(test, build)
    } catch {
      return { kind: "error", code: "INVALID_TEST" }
    }
    // biome-ignore lint/performance/noAwaitInLoops: each test observes the state left by the preceding call.
    const { execResult, gasUsed } = await transaction(evm, {
      caller: test.from ? createAddressFromString(test.from) : defaultCaller,
      to,
      // Only the disposable local EVM can simulate a value transfer. Seed a
      // synthetic sender up to this call's bounded value if it is short.
      value: BigInt(test.simulatedValueWei ?? "0"),
      skipBalance: test.simulatedValueWei !== undefined,
      data: hexToBytes(check.data),
      gasLimit: BigInt(CALL_GAS),
    })
    const outcome = outcomeOf(execResult.exceptionError?.error)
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
      ...outcome,
      data: bytesToHex(execResult.returnValue),
      logs,
      gas: gasUsed,
    })
    results.push({ index, passed: !reason, gasUsed: gasUsed.toString(), ...outcome, ...(reason ? { reason } : {}) })
  }
  return { kind: "tested", creationGasUsed: contract.gasUsed.toString(), results }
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
