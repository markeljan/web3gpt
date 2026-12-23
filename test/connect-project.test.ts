import { expect, test } from "bun:test"
import { toEventSelector, toFunctionSelector } from "viem"
import { projectSources } from "@/lib/connect/project"
import type { CompileInput, TestCase } from "@/lib/connect/schema"
import { compileInput, testInput } from "@/lib/connect/schema"
import { login } from "@/test/helpers/connect"
import { httpSpy, simulation } from "@/test/helpers/connect-network"

const { authenticate } = await import("@/lib/connect/oauth")
const { compile, findBuild, runTests, sha256 } = await import("@/lib/connect/artifacts")
const { inspectArtifact } = await import("@/lib/connect/inspect")
const { sourceMatches } = await import("@/lib/connect/explorer")
const { decide, prepareDeployment, requestVerification, review } = await import("@/lib/connect/deployments")
const { failure } = await import("@/lib/connect/storage")

const header = "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.30;\n"
const math = {
  path: "lib/Math.sol",
  source: `${header}library Math { function add(uint x,uint y) internal pure returns(uint) {return x+y;} }`,
}
const limits = { path: "Limits.sol", source: `${header}uint constant MAX = 100;` }
const input = {
  contractName: "Vault",
  chainId: 80_002,
  constructorArgs: ["41"],
  source: `${header}import "./lib/Math.sol";
import "./Limits.sol";
// PRIVATE_PROJECT
contract Vault {
  event Added(uint value);
  event Other(uint value);
  error NotOwner(address caller);
  uint public count;
  address public owner;
  constructor(uint start) { owner = msg.sender; count = start; }
  function add(uint delta) external {
    if (msg.sender != owner) revert NotOwner(msg.sender);
    count = Math.add(count, delta);
    require(count <= MAX);
    emit Added(delta);
  }
}`,
  dependencies: [math, limits],
} satisfies CompileInput

test("only supplied, distinct relative source units within the combined UTF-8 budget", () => {
  expect(compileInput.safeParse(input).success).toBe(true)
  for (const path of [
    "../A.sol",
    "a/../A.sol",
    "/A.sol",
    "a//b.sol",
    "a\\b.sol",
    "A.sol?query",
    "file:///A.sol",
    "https://x/A.sol",
    "lib/%2e%2e/B.sol",
  ]) {
    const project = { ...input, dependencies: [{ ...math, path }] }
    expect(compileInput.safeParse(project).success).toBe(false)
    expect(projectSources(project).error).toBe("INVALID_REQUEST")
  }
  expect(projectSources({ ...input, dependencies: [math, math] }).error).toBe("INVALID_REQUEST")
  expect(projectSources({ ...input, dependencies: [{ ...limits, path: "Vault.sol" }] }).error).toBe("INVALID_REQUEST")
  expect(projectSources({ ...input, dependencies: [{ ...limits, source: "é".repeat(24_576) }] }).error).toBe(
    "TOO_LARGE"
  )
  expect(projectSources({ ...input, dependencies: [{ ...limits, source: "\ud800" }] }).error).toBe("INVALID_REQUEST")
  expect(compileInput.safeParse({ ...input, dependencies: new Array(9).fill(limits) }).success).toBe(false)
  expect(
    testInput.safeParse({
      artifactId: sha256("x"),
      cases: [{ call: "add(uint256)", expect: "success", from: "wallet.eth" }],
    }).success
  ).toBe(false)
})

test("diagnostics preserve locations and fixes without echoing source, comments or missing import names", async () => {
  const principal = { owner: "diagnostics", clientId: "client" }
  const bad = await compile(principal, {
    ...input,
    dependencies: [{ ...limits, source: `${header}import 'PRIVATE_IMPORT.sol';` }, math],
  }).catch(failure)
  expect(bad).toMatchObject({
    code: "COMPILE_ERROR",
    diagnostics: [
      expect.objectContaining({
        file: "Limits.sol",
        code: "6275",
        line: 3,
        column: 1,
        hint: expect.stringContaining("Include"),
      }),
    ],
  })
  expect(JSON.stringify(bad)).not.toContain("PRIVATE_")
}, 20_000)

const rejected: TestCase = {
  call: "add(uint256)",
  args: ["1"],
  from: "0x2222222222222222222222222222222222222222",
  expect: "revert",
  revertWith: "NotOwner(address)",
}
const add: TestCase = { call: "add(uint256)", args: ["1"], expect: "success", emits: "Added(uint256)", maxGas: 50_000 }
const count: TestCase = { call: "count()", expect: "return", returns: ["42"] }

test("private project → ABI, storage, cost → typed tests → all-files approval → exact explorer readback", async () => {
  try {
    const grant = await authenticate((await login()).request)
    const artifact = await compile(grant, input)
    const { artifactId } = artifact
    expect((await compile(grant, { ...input, dependencies: [limits, math] })).artifactId).toBe(artifactId)
    expect(artifact.dependencies).toEqual([limits, math].map(({ path, source }) => ({ path, sha256: sha256(source) })))
    const { build, metadata } = await findBuild(grant, artifactId)
    const { sources } = JSON.parse(build.input)
    expect(sourceMatches(build.input, metadata)).toBe(true)
    expect(sourceMatches(input.source, metadata)).toBe(false)
    expect(sourceMatches(JSON.stringify({ sources: { ...sources, "Other.sol": { content: "" } } }), metadata)).toBe(
      false
    )
    expect(
      sourceMatches(JSON.stringify({ sources: { ...sources, [math.path]: { content: "other" } } }), metadata)
    ).toBe(false)
    expect(sourceMatches(JSON.stringify({ sources: { "Vault.sol": sources["Vault.sol"] } }), metadata)).toBe(false)
    const first = await inspectArtifact(grant, { artifactId, limit: 1 })
    expect(first.nextOffset).toBe(1)
    const rest = await inspectArtifact(grant, { artifactId, offset: 1 })
    expect(rest.entries).toHaveLength(first.total - 1)
    expect(rest.nextOffset).toBeNull()
    const abi = await inspectArtifact(grant, { artifactId })
    expect(abi.sizes.runtimeBytesRemaining + abi.sizes.runtimeBytes).toBe(24_576)
    expect(abi.entries).toContainEqual(
      expect.objectContaining({ signature: "Added(uint256)", topic: toEventSelector("Added(uint256)") })
    )
    expect(abi.entries).toContainEqual(
      expect.objectContaining({ signature: "NotOwner(address)", selector: toFunctionSelector("NotOwner(address)") })
    )
    expect(JSON.stringify(abi)).not.toContain("PRIVATE_PROJECT")
    expect(JSON.stringify(abi)).not.toContain(build.runtime)
    expect(await inspectArtifact({ ...grant, clientId: "elsewhere" }, { artifactId }).catch(failure)).toMatchObject({
      code: "NOT_FOUND",
    })
    expect(await inspectArtifact(grant, { artifactId, offset: 501 }).catch(failure)).toMatchObject({
      code: "INVALID_REQUEST",
    })
    const failed = await runTests(grant, {
      artifactId,
      cases: [
        { ...rejected, revertWith: "0x12345678" },
        { ...add, emits: "Other(uint256)" },
        { ...count, returns: ["43"] },
        { ...count, maxGas: 1 },
      ],
    })
    expect(failed.results.map((c) => c.reason)).toEqual([
      "REVERT_SELECTOR",
      "MISSING_EVENT",
      "RETURN_VALUE",
      "GAS_BUDGET",
    ])
    expect(failed.testId).toBeUndefined()
    expect(await runTests(grant, { artifactId, cases: [{ ...add, args: ["-1"] }] }).catch(failure)).toMatchObject({
      code: "INVALID_TEST",
    })
    const tests = await runTests(grant, { artifactId, cases: [rejected, add, count] })
    if (!tests.testId) {
      throw new Error("Expected three passing checks")
    }
    const requestId = crypto.randomUUID()
    simulation.gas = 400_000
    await prepareDeployment(grant, { requestId, artifactId, chainId: input.chainId, testId: tests.testId })
    const choice = async (action: "deploy" | "verify") => {
      const r = await review(grant.owner, requestId, action)
      return {
        action,
        decision: "approve" as const,
        deploymentId: requestId,
        challenge: r.challenge,
        digest: r.digest,
        sourceSha256: artifact.sourceSha256,
        constructorArgsSha256: artifact.constructorArgsSha256,
      }
    }
    const deploy = await choice("deploy")
    const dependencyHashes = [sha256(limits.source), sha256(math.source)]
    expect(await decide(grant.owner, deploy).catch(failure)).toMatchObject({ code: "STALE_PLAN" })
    expect(
      await decide(grant.owner, { ...deploy, dependencyHashes: [...dependencyHashes].reverse() }).catch(failure)
    ).toMatchObject({ code: "STALE_PLAN" })
    expect(simulation.sends).toBe(0)
    simulation.receiptVisible = true
    expect(await decide(grant.owner, { ...deploy, dependencyHashes })).toMatchObject({ status: "confirmed" })
    expect(simulation.sends).toBe(1)
    await requestVerification(grant, requestId)
    const release = await choice("verify")
    expect(
      await decide(grant.owner, { ...release, dependencyHashes: [sha256("wrong"), dependencyHashes[1]] }).catch(failure)
    ).toMatchObject({ code: "STALE_PLAN" })
    expect(simulation.publications).toBe(0)
    simulation.verification = "pass"
    expect(await decide(grant.owner, { ...release, dependencyHashes })).toMatchObject({ verification: "verified" })
    expect(simulation.publications).toBe(1)
  } finally {
    httpSpy.mockRestore()
  }
}, 60_000)
