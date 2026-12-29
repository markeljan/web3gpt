import { afterAll, expect, test } from "bun:test"
import { fakeStore, login } from "@/test/helpers/connect"
import { httpSpy, repo, resetNetwork, simulation, waiting } from "@/test/helpers/connect-network"

const { authenticate } = await import("@/lib/connect/oauth")
const { compile, runTests } = await import("@/lib/connect/artifacts")
const { deployContract, deploymentStatus, verifyContract } = await import("@/lib/connect/deployments")
const { failure } = await import("@/lib/connect/storage")

const chainId = 11_155_111
const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
// PRIVATE_SOURCE
contract Proof { function value() public pure returns (uint256) { return 42; } }`

afterAll(() => httpSpy.mockRestore())

/** A confirmed deployment whose source is still private. */
async function deployed() {
  process.env.W3GPT_CONNECT_VERIFY = "sourcify"
  fakeStore.clear()
  resetNetwork(chainId)
  simulation.receiptVisible = true
  Object.assign(repo, { mode: "pending", onSubmit: undefined, submissions: 0 })
  const grant = await authenticate((await login()).request)
  const { artifactId } = await compile(grant, { chainId, contractName: "Proof", source })
  const { testId = "" } = await runTests(grant, {
    artifactId,
    cases: [{ call: "value()", expect: "return", returns: ["42"] }],
  })
  const requestId = crypto.randomUUID()
  expect(await deployContract(grant, { artifactId, chainId, requestId, testId })).toMatchObject({
    status: "confirmed",
    verification: "unrequested",
  })
  const verify = (): Promise<Record<string, unknown>> => verifyContract(grant, requestId).catch(failure)
  const status = (): Promise<Record<string, unknown>> => deploymentStatus(grant, requestId)
  return { status, verify }
}

test("a source whose submission got no answer is never called private again", async () => {
  const { status, verify } = await deployed()
  repo.mode = "silent"
  const lost = await verify()
  expect(lost).toMatchObject({ code: "UNAVAILABLE" })
  expect(JSON.stringify(lost)).not.toContain("PRIVATE_")
  expect(await status()).toMatchObject({ status: "confirmed", verification: "unknown" })

  // The submission had arrived. The next call finds the published source and sends nothing.
  fakeStore.advance(15_000)
  repo.mode = "match"
  expect(await verify()).toMatchObject({ verification: "verified" })
  expect(await status()).toMatchObject({ verification: "verified" })
  expect(repo.submissions).toBe(1)
}, 30_000)

test("a second call during a submission waits for its result instead of submitting again", async () => {
  const { verify } = await deployed()
  let second: ReturnType<typeof verify> | undefined
  let pauses = 0
  repo.mode = "absent"
  repo.onSubmit = () =>
    new Promise((resolve) => {
      waiting.onPause = () => {
        pauses += 1
        if (pauses === 3) {
          repo.mode = "match"
          resolve()
        }
      }
      second = verify()
      second.then(() => resolve())
    })
  expect(await verify()).toMatchObject({ verification: "verified" })
  expect(await second).toMatchObject({ verification: "verified" })
  expect(repo.submissions).toBe(1)
}, 30_000)
