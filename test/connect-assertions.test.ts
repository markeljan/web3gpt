import { expect, test } from "bun:test"
import { prepareCase } from "@/lib/connect/assertions"
import type { TestCase } from "@/lib/connect/schema"
import { testInput } from "@/lib/connect/schema"
import { login } from "@/test/helpers/connect"

const { compile, findBuild, runTests } = await import("@/lib/connect/artifacts")
const { authenticate } = await import("@/lib/connect/oauth")
const { compileInSandbox, testInSandbox } = await import("@/lib/connect/worker")

const caller = "0x1000000000000000000000000000000000000001"
const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
contract Signals {
  address public immutable owner = msg.sender;
  event Paid(address indexed who, uint256 amount, string indexed label, bytes indexed tag, string memo);
  event Paid(uint256 amount);
  error Denied(address who,uint256 limit);
  function pay() external {
    emit Paid(owner, 7, "blue", hex"00ffaa", "PRIVATE_MEMO");
    emit Paid(address(0), 8, "red", hex"00ffbb", "other");
  }
  function denied() external view { revert Denied(owner, 3); }
  function reason() external pure { revert("PRIVATE_REASON"); }
  function panic() external pure { assert(false); }
}`
const pay: TestCase = {
  call: "pay()",
  expect: "success",
  emits: "Paid(address,uint256,string,bytes,string)",
  eventArgs: [caller, "7", "blue", "0x00ffAA", "PRIVATE_MEMO"],
}
const denied: TestCase = {
  call: "denied()",
  expect: "revert",
  revertWith: "Denied(address,uint256)",
  revertArgs: [caller, "3"],
}

test("checked event fields must belong to one log, and named reverts must match the entire payload", async () => {
  const grant = await authenticate((await login()).request)
  const metadata = await compile(grant, { chainId: 80_002, source, contractName: "Signals" })
  expect(metadata.hasImmutables).toBe(true)
  expect(metadata).toHaveProperty("runtimeBytecodeKind", "immutable_template")
  const { artifactId } = metadata
  const cases = [
    { call: "owner()", expect: "return", returns: [caller] },
    pay,
    denied,
    { call: "reason()", expect: "revert", revertWith: "Error(string)", revertArgs: ["PRIVATE_REASON"] },
    { call: "panic()", expect: "revert", revertWith: "Panic(uint256)", revertArgs: ["1"] },
    { ...pay, eventArgs: undefined },
    { ...denied, revertArgs: undefined },
  ] satisfies TestCase[]
  const input = testInput.parse({ artifactId, cases })
  const result = await runTests(grant, input)
  expect(result.passed).toBe(true)
  expect(result.testId).toBeString()
  expect(JSON.stringify(result)).not.toContain("PRIVATE_")
  const bad = await runTests(grant, {
    artifactId,
    cases: [
      { ...pay, eventArgs: [caller, "8", "blue", "0x00ffaa", "PRIVATE_MEMO"] },
      { ...pay, eventArgs: [caller, "7", "red", "0x00ffaa", "PRIVATE_MEMO"] },
      { ...pay, eventArgs: [caller, "7", "blue", "0x00ffbb", "PRIVATE_MEMO"] },
      { ...denied, revertArgs: [caller, "4"] },
      { ...cases[3], revertArgs: ["PRIVATE_"] },
      { ...cases[4], revertArgs: ["2"] },
    ],
  })
  expect(bad.passed).toBe(false)
  expect(bad.testId).toBeUndefined()
  expect(bad.results.map((r) => r.reason)).toEqual([
    "EVENT_ARGUMENTS",
    "EVENT_ARGUMENTS",
    "EVENT_ARGUMENTS",
    "REVERT_ARGUMENTS",
    "REVERT_ARGUMENTS",
    "REVERT_ARGUMENTS",
  ])
  expect(JSON.stringify(bad)).not.toContain("PRIVATE_")
  const { build } = await findBuild(grant, artifactId)
  for (const invalid of [
    { ...pay, emits: undefined },
    { ...pay, eventArgs: [] },
    { ...denied, revertWith: undefined },
    { ...denied, revertWith: "0x12345678" },
    { ...denied, exception: "OUT_OF_GAS" },
    { ...denied, expect: "exception" },
    { ...pay, expect: "exception" },
  ] satisfies TestCase[]) {
    expect(() => prepareCase(invalid, build)).toThrow()
  }
  const missing = await testInSandbox(80_002, { ...build, immutableReferences: undefined }, [pay])
  expect(missing).toMatchObject({ kind: "error", code: "RUNTIME_MISMATCH" })
}, 30_000)

test("a constructor cannot use an immutable to hide a substituted runtime", async () => {
  const compiled = await compileInSandbox({
    contractName: "Substitute",
    chainId: 80_002,
    source: `pragma solidity ^0.8.30;
    contract Substitute {
      uint256 public immutable amount;
      constructor() {
        amount=7;
        if (block.number == 0) { assembly { mstore(0,0) return(0,1) } }
      }
      function forbidden() external pure { revert(); }
    }`,
  })
  if (compiled.kind !== "compiled") {
    throw new Error("Missing immutable test fixture")
  }
  expect(compiled.build.hasImmutables).toBe(true)
  const result = await testInSandbox(80_002, compiled.build, [{ call: "forbidden()", expect: "success" }])
  expect(result).toMatchObject({ kind: "error", code: "RUNTIME_MISMATCH" })
}, 20_000)
