import "server-only"
import { toHex } from "viem"
import { describeArtifact } from "@/lib/connect/artifacts"
import type { CompileInput, TestCase } from "@/lib/connect/schema"
import { ConnectError } from "@/lib/connect/storage"
import { compileInSandbox, testInSandbox } from "@/lib/connect/worker"

// This public example accepts no user input, persistent builds, grants, test
// IDs or signing credentials. Use the same restricted jobs as private builds.
const sample: CompileInput = {
  chainId: 80_002,
  contractName: "Counter",
  constructorArgs: ["41"],
  source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
contract Counter {
    uint256 public count;
    constructor(uint256 n) { count = n; }
    function inc() external { ++count; }
    function reset() external pure { revert(); }
}`,
}
const assertions: TestCase[] = [
  { call: "inc()", expect: "success" },
  { call: "count()", expect: "return", output: toHex(42, { size: 32 }) },
  { call: "reset()", expect: "revert" },
]

export async function runSample() {
  const compiled = await compileInSandbox(sample)
  if (compiled.kind !== "compiled") {
    throw new ConnectError("SANDBOX_FAILED")
  }
  const { build } = compiled
  const tested = await testInSandbox(sample.chainId, build, assertions)
  if (
    tested.kind !== "tested" ||
    tested.results.length !== assertions.length ||
    tested.results.some((r) => !r.passed)
  ) {
    throw new ConnectError("SANDBOX_FAILED")
  }
  const { compilerVersion, evmVersion, artifactId, runtimeBytecodeHash } = describeArtifact(sample, build)
  return {
    mode: "fixed_example",
    network: "local EVM",
    chainId: sample.chainId,
    broadcast: false,
    compilerVersion,
    evmVersion,
    artifactId,
    runtimeBytecodeHash,
    testedAt: new Date().toISOString(),
    checks: tested.results.map(({ index, gasUsed, outcome, passed }) => ({
      call: assertions[index].call,
      expect: assertions[index].expect,
      gasUsed,
      outcome,
      passed,
    })),
  }
}
