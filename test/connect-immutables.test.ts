import { expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { Hex } from "viem"
import { concatHex, keccak256, toHex } from "viem"
import { Review } from "@/components/connect/review"
import { matchesRuntime, runtimeTemplate } from "@/lib/connect/runtime"
import { fakeStore, login } from "@/test/helpers/connect"
import { httpSpy, repo, simulation } from "@/test/helpers/connect-network"

const { authenticate } = await import("@/lib/connect/oauth")
const { compile, runTests } = await import("@/lib/connect/artifacts")
const { checkDeployedCode } = await import("@/lib/connect/check-code")
const { decide, deploymentStatus, prepareDeployment, readDeployment, requestVerification, review } = await import(
  "@/lib/connect/deployments"
)

const chainId = 80_002
const owner = "0x2222222222222222222222222222222222222222"
const header = "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.30;\n"

test("only the slots of an immutable may differ from the build, and they must agree", () => {
  const [seven, eight, empty] = [7, 8, 0].map((value) => toHex(value, { size: 32 }))
  const code = (first: Hex, second: Hex, end: Hex = "0x5b00") => concatHex(["0x7f", first, "0x507f", second, end])
  const template = code(empty, empty)
  const references = {
    "12": [
      { start: 1, length: 32 },
      { start: 35, length: 32 },
    ],
  }
  const matches = (installed: Hex, slots = references) => matchesRuntime(installed, keccak256(template), slots)
  expect(runtimeTemplate(code(seven, seven), references)).toBe(template)
  expect(matches(code(seven, seven))).toBe(true)
  expect(matches(code(seven, eight))).toBe(false)
  expect(matches(code(seven, seven, "0x5bff"))).toBe(false)
  expect(matches(code(seven, seven, "0x5b0000"))).toBe(false)
  expect(matches("0x")).toBe(false)
  expect(matchesRuntime(code(seven, seven), keccak256(template), undefined)).toBe(false)
  expect(matchesRuntime(template, keccak256(template), undefined)).toBe(true)
  for (const slot of [
    { start: 60, length: 32 },
    { start: -1, length: 32 },
    { start: 1, length: 31 },
  ]) {
    expect(runtimeTemplate(code(seven, seven), { "12": [slot] })).toBeUndefined()
  }
})

test("a contract with immutables deploys, reads back, matches its build and verifies", async () => {
  try {
    process.env.W3GPT_CONNECT_VERIFY = "sourcify"
    simulation.gas = 400_000
    const grant = await authenticate((await login()).request)
    const artifact = await compile(grant, {
      chainId,
      contractName: "Proof",
      constructorArgs: [owner, "100"],
      dependencies: [{ path: "lib/Value.sol", source: `${header}uint256 constant STEP = 5;` }],
      source: `${header}import "./lib/Value.sol";
contract Proof {
  address public immutable owner;
  uint256 public immutable cap;
  uint256 public total;
  constructor(address owner_, uint256 cap_) { owner = owner_; cap = cap_; }
  function add() external { require(msg.sender == owner); total += STEP; require(total <= cap); }
}`,
    })
    const { artifactId, sourceSha256, constructorArgsSha256, runtimeBytecodeHash } = artifact
    expect(artifact).toMatchObject({ hasImmutables: true, diagnostics: [] })
    const tested = await runTests(grant, {
      artifactId,
      cases: [
        { call: "add()", from: owner, expect: "success" },
        { call: "total()", expect: "return", returns: ["5"] },
        { call: "add()", expect: "revert" },
      ],
    })
    const deploymentId = crypto.randomUUID()
    await prepareDeployment(grant, { artifactId, chainId, testId: tested.testId ?? "", requestId: deploymentId })
    const approve = async (action: "deploy" | "verify") => {
      const item = await review(grant.owner, deploymentId, action)
      expect(renderToStaticMarkup(createElement(Review, { item }))).toContain("Runtime bytecode without immutables")
      return decide(grant.owner, {
        action,
        decision: "approve",
        deploymentId,
        challenge: item.challenge,
        digest: item.digest,
        sourceSha256,
        constructorArgsSha256,
        dependencyHashes: item.artifact.dependencies?.map(({ sha256 }) => sha256),
      })
    }
    simulation.receiptVisible = true
    await approve("deploy")
    const sent = await deploymentStatus(grant, deploymentId)
    if (!("address" in sent)) {
      throw new Error("Missing confirmed creation")
    }
    expect(sent.status).toBe("confirmed")

    const request = { chainId, artifactId, deploymentId } as const
    expect((await readDeployment(grant, { ...request, call: "owner()" })).returns).toEqual([owner])
    expect((await readDeployment(grant, { ...request, call: "cap()" })).returns).toEqual(["100"])

    const target = { artifactId, chainId, address: sent.address } as const
    const runtime = await checkDeployedCode(grant, target)
    expect(runtime).toMatchObject({ status: "runtime_match", immutableValues: "not_checked" })
    expect(runtime).toHaveProperty("expectedRuntimeHash", runtimeBytecodeHash)
    expect(await checkDeployedCode(grant, { ...target, transactionHash: sent.transactionHash })).toMatchObject({
      status: "creation_match",
    })

    await requestVerification(grant, deploymentId)
    await approve("verify")
    repo.mode = "match"
    fakeStore.advance(15_000)
    expect(await deploymentStatus(grant, deploymentId)).toMatchObject({ verification: "verified" })
    expect(repo.submissions).toBe(1)

    simulation.alteredRuntime = true
    expect(await deploymentStatus(grant, deploymentId)).toMatchObject({ status: "mismatch" })
    expect(await checkDeployedCode(grant, target)).toMatchObject({ status: "runtime_mismatch" })
    await expect(readDeployment(grant, { ...request, call: "owner()" })).rejects.toThrow()
    expect(simulation.sends).toBe(1)
  } finally {
    httpSpy.mockRestore()
  }
}, 30_000)
