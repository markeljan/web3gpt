import "server-only"
import { concatHex, keccak256 } from "viem"
import { checksResult } from "@/lib/connect/assertions"
import type { Grant } from "@/lib/connect/oauth"
import { projectSources } from "@/lib/connect/project"
import type { ImmutableReferences } from "@/lib/connect/runtime"
import type { Build, CompileInput, TestCase } from "@/lib/connect/schema"
import { ConnectError, DAY, hash, limit, put, read } from "@/lib/connect/storage"
import { compileInSandbox, testInSandbox } from "@/lib/connect/worker"
import { getChainEvmTarget } from "@/lib/solidity/compiler-version"
import { constructorReadsCaller } from "@/lib/solidity/constructor-caller"

export const sha256 = (text: string): `0x${string}` => `0x${hash(text)}`
export const initCode = (build: Build) => concatHex([build.creation, build.constructorData])

export function describeArtifact(input: CompileInput, build: Build) {
  const project = projectSources(input)
  if (project.error) {
    throw new ConnectError(project.error)
  }
  const dependencies = project.files.map(({ path, source }) => ({ path, sha256: sha256(source) }))
  const metadata = {
    ...(dependencies.length ? { dependencies } : {}),
    chainId: input.chainId,
    contractName: input.contractName,
    sourceSha256: sha256(input.source),
    compilerInputSha256: sha256(build.input),
    compilerVersion: build.compilerVersion,
    constructorArgsSha256: sha256(JSON.stringify(input.constructorArgs ?? [])),
    argumentCount: input.constructorArgs?.length ?? 0,
    evmVersion: getChainEvmTarget(input.chainId),
    optimizerRuns: 200,
    creationBytecodeHash: keccak256(build.creation),
    runtimeBytecodeHash: keccak256(build.runtime),
    initCodeHash: keccak256(initCode(build)),
    hasImmutables: build.hasImmutables,
    ...(build.hasImmutables && build.immutableReferences
      ? {
          immutableReferencesSha256: sha256(JSON.stringify(build.immutableReferences)),
          runtimeBytecodeKind: "immutable_template" as const,
        }
      : {}),
  }
  return { ...metadata, artifactId: sha256(JSON.stringify(metadata)) }
}
export type Metadata = ReturnType<typeof describeArtifact>
export type Artifact = { metadata: Metadata; build: Build; expiresAt: number }
// What deployed code is compared with. A build expires before its receipts do.
export type Expected = { metadata: Metadata; immutableReferences?: ImmutableReferences }
export type Principal = Pick<Grant, "owner" | "clientId">
const artifactKey = ({ owner, clientId }: Principal, id: string) => `artifact:${owner}:${clientId}:${id}`
const testKey = (principal: Principal, id: string) => `tests:${artifactKey(principal, id)}`

export async function findBuild(principal: Principal, id: string) {
  const artifact = await read<Artifact>(artifactKey(principal, id))
  if (!artifact || artifact.expiresAt <= Date.now() || artifact.metadata.artifactId !== id) {
    throw new ConnectError("NOT_FOUND")
  }
  return artifact
}

// With `Ownable(msg.sender)` the contract would belong to W3GPT's wallet for good.
const callerNote =
  "The constructor reads its caller. With deploy_contract that is W3GPT’s wallet, which then owns or receives whatever goes to msg.sender or tx.origin. Pass the owner, admins and recipients as constructor arguments instead."

export async function compile(principal: Principal, input: CompileInput) {
  if (input.constructorArgs?.some((value) => !value.isWellFormed())) {
    throw new ConnectError("INVALID_REQUEST")
  }
  const { error } = projectSources(input)
  if (error) {
    throw new ConnectError(error)
  }
  await limit("compile", principal.owner, 12)
  const output = await compileInSandbox(input)
  if (output.kind === "error") {
    throw new ConnectError(output.code, output.diagnostics)
  }
  if (output.kind !== "compiled") {
    throw new ConnectError("SANDBOX_FAILED")
  }
  const { build } = output
  const metadata = describeArtifact(input, build)
  const artifact = { metadata, build, expiresAt: Date.now() + DAY * 1000 }
  const stored = await put(artifactKey(principal, metadata.artifactId), artifact, DAY)
  const current = stored ? artifact : await findBuild(principal, metadata.artifactId)
  return {
    ...current.metadata,
    expiresAt: current.expiresAt,
    diagnostics: build.diagnostics,
    ...(constructorReadsCaller(build.creation, build.runtime) ? { deployerNote: callerNote } : {}),
  }
}

// A test record is bound to its runner semantics as well as its suite. Each
// runner follows the gas rules of one testnet since the named upgrade.
const runners = { 80_002: "amoy-chicago-v3", 11_155_111: "sepolia-glamsterdam-v3" } as const
const unchecked =
  "Every call passed, but none checks a result, so there is no testId. Add an expected return value, revert, exception or event to at least one case."

export async function runTests(principal: Principal, input: { artifactId: string; cases: TestCase[] }) {
  const { artifactId, cases } = input
  await limit("tests", principal.owner, 24)
  const artifact = await findBuild(principal, artifactId)
  const output = await testInSandbox(artifact.metadata.chainId, artifact.build, cases)
  if (output.kind === "error") {
    throw new ConnectError(output.code, output.diagnostics)
  }
  if (output.kind !== "tested") {
    throw new ConnectError("SANDBOX_FAILED")
  }
  const { creationGasUsed, results } = output
  const runner = runners[artifact.metadata.chainId]
  const passed = results.length === cases.length && results.every((result) => result.passed)
  const count = cases.filter(checksResult).length
  const testId = passed && count ? sha256(JSON.stringify({ runner, artifactId, cases })) : undefined
  if (testId) {
    await put(testKey(principal, testId), { runner, artifactId, count }, DAY)
  }
  return {
    runner,
    artifactId,
    passed,
    creationGasUsed,
    results,
    ...(testId ? { testId } : {}),
    ...(passed && !testId ? { message: unchecked } : {}),
  }
}

export async function requirePassed(principal: Principal, artifactId: string, testId: string) {
  const suite = await read<{ runner?: string; artifactId: string; count: number }>(testKey(principal, testId))
  if (
    !(suite && Object.values(runners).some((runner) => runner === suite.runner)) ||
    suite.artifactId !== artifactId ||
    suite.count < 1
  ) {
    throw new ConnectError("TEST_FAILED")
  }
  return suite.count
}
