import { expect, test } from "bun:test"
import { deployInput, testInput } from "@/lib/connect/schema"
import { login } from "@/test/helpers/connect"

const { compile, runTests, requirePassed, sha256 } = await import("@/lib/connect/artifacts")
const { authenticate } = await import("@/lib/connect/oauth")
const { failure, put } = await import("@/lib/connect/storage")

test("only local EVM cases accept simulated wei, bounded per call", () => {
  const artifactId = sha256("local")
  const parse = (amount: unknown) =>
    testInput.safeParse({ artifactId, cases: [{ call: "deposit()", expect: "success", simulatedValueWei: amount }] })
      .success
  expect(parse("0")).toBe(true)
  expect(parse("1000000000000000000")).toBe(true)
  for (const bad of ["1000000000000000001", "-1", "1e2", "1.2", "0x10", "08", "", 7]) {
    expect(parse(bad)).toBe(false)
  }
  // A real deployment never sends value.
  const deployment = { artifactId, testId: sha256("suite"), requestId: crypto.randomUUID(), chainId: 80_002 }
  expect(deployInput.safeParse(deployment).success).toBe(true)
  expect(deployInput.safeParse({ ...deployment, simulatedValueWei: "1" }).success).toBe(false)
  expect(deployInput.safeParse({ ...deployment, valueWei: "1" }).success).toBe(false)
})

test("storage persists, transaction warmth and transient state reset, and simulated payments revert atomically", async () => {
  const grant = await authenticate((await login()).request)
  const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
contract TestLedger {
  uint public count=41;
  error Amount();
  function add() external { ++count; }
  function deposit() external payable { if(msg.value!=7) revert Amount(); }
  function total() external view returns(uint) {return address(this).balance;}
  function remember() external { assembly { tstore(0,42) } }
  function recall() external view returns(uint n) { assembly { n := tload(0) } }
}`
  const { artifactId } = await compile(grant, { contractName: "TestLedger", chainId: 80_002, source })
  const low = await runTests(grant, { artifactId, cases: [{ call: "add()", expect: "success", maxGas: 4500 }] })
  expect(low.passed).toBe(false)
  expect(low.results[0].reason).toBe("GAS_BUDGET")
  expect(low.testId).toBeUndefined()
  // A call that only has to succeed proves nothing, whatever its gas or empty return.
  const trivial = await runTests(grant, {
    artifactId,
    cases: [
      { call: "count()", expect: "success", maxGas: 50_000 },
      { call: "remember()", expect: "return", returns: [] },
    ],
  })
  expect(trivial).toMatchObject({ passed: true, message: expect.stringContaining("no testId") })
  expect(trivial.testId).toBeUndefined()
  const { cases } = testInput.parse({
    artifactId,
    cases: [
      { call: "count()", expect: "return", returns: ["41"] },
      { call: "count()", expect: "return", returns: ["41"] },
      { call: "add()", expect: "success" },
      { call: "count()", expect: "return", returns: ["42"] },
      { call: "add()", expect: "success" },
      { call: "count()", expect: "return", returns: ["43"] },
      { call: "remember()", expect: "success" },
      { call: "recall()", expect: "return", returns: ["0"] },
      { call: "deposit()", expect: "success", simulatedValueWei: "7" },
      { call: "deposit()", expect: "revert", simulatedValueWei: "8", revertWith: "Amount()" },
      { call: "total()", expect: "return", returns: ["7"] },
    ],
  })
  const passed = await runTests(grant, { artifactId, cases })
  expect(passed.passed).toBe(true)
  const gas = passed.results.map((r) => Number(r.gasUsed))
  expect(gas[0]).toBeGreaterThanOrEqual(2100)
  expect(gas[1]).toBe(gas[0])
  expect(gas[3]).toBe(gas[0])
  expect(gas[5]).toBe(gas[0])
  expect(gas[2]).toBeGreaterThanOrEqual(5000)
  expect(gas[4]).toBe(gas[2])
  const prior = sha256(JSON.stringify({ artifactId, cases }))
  await put(`tests:artifact:${grant.owner}:${grant.clientId}:${prior}`, { artifactId, count: cases.length }, 600)
  expect(await requirePassed(grant, artifactId, prior).catch(failure)).toMatchObject({ code: "TEST_FAILED" })
  if (!passed.testId) {
    throw new Error("Missing passing suite")
  }
  expect(passed.testId).not.toBe(prior)
  // Seven of the eleven calls check a result. The other four only have to succeed.
  expect(await requirePassed(grant, artifactId, passed.testId)).toBe(7)
}, 30_000)
