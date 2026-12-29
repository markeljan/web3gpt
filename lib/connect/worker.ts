import "server-only"
import { execFile } from "node:child_process"
import { join } from "node:path"
import type { Build, CompileInput, TestCase, WorkerJob, WorkerResult } from "@/lib/connect/schema"
import { DEFAULT_COMPILER_VERSION } from "@/lib/constants"
import { getChainEvmTarget } from "@/lib/solidity/compiler-version"

const failure = { code: "SANDBOX_FAILED", kind: "error" } as const
let active = 0

// Fixed arguments, no shell, no inherited environment and two readable files, the program and
// the compiler that it loads (scripts/build-connect-worker.ts).
// Node 26 permissions deny network, writes, child processes, native add-ons,
// workers and the inspector. The only untrusted programs are Solidity passed
// to solc's WASM build and EVM bytecode metered by EthereumJS.
async function execute(job: WorkerJob): Promise<WorkerResult> {
  if (active >= 2) {
    return failure
  }
  active += 1
  try {
    const file = join(process.cwd(), ".connect", "worker.cjs")
    const compiler = join(process.cwd(), ".connect", "solc.wasm")
    const node = process.versions.bun ? globalThis.Bun.which("node") : process.execPath
    if (!node) {
      return failure
    }
    return await new Promise<WorkerResult>((resolve) => {
      const child = execFile(
        node,
        [
          "--permission",
          `--allow-fs-read=${file}`,
          `--allow-fs-read=${compiler}`,
          "--disallow-code-generation-from-strings",
          "--max-old-space-size=160",
          "--wasm-max-mem-pages=4096",
          file,
          compiler,
        ],
        { env: { NODE_ENV: "production" }, timeout: 12_000, killSignal: "SIGKILL", maxBuffer: 512 * 1024 },
        (error, stdout) => {
          if (error) {
            resolve(failure)
            return
          }
          try {
            resolve(JSON.parse(stdout))
          } catch {
            resolve(failure)
          }
        }
      )
      child.stdin?.on("error", () => resolve(failure))
      child.stdin?.end(JSON.stringify(job))
    })
  } catch {
    return failure
  } finally {
    active -= 1
  }
}

export function compileInSandbox(request: CompileInput) {
  return execute({
    kind: "compile",
    request,
    evmVersion: getChainEvmTarget(request.chainId),
    version: DEFAULT_COMPILER_VERSION,
  })
}

export function testInSandbox(
  chainId: number,
  { creation, constructorData, methods, runtime, immutableReferences, abi }: Build,
  cases: TestCase[]
) {
  return execute({
    kind: "test",
    chainId,
    build: { creation, constructorData, methods, runtime, immutableReferences, abi },
    cases,
  })
}
