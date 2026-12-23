import "server-only"
import { describeArtifact } from "@/lib/connect/artifacts"
import { sizes } from "@/lib/connect/inspect"
import type { CompileInput, TestCase } from "@/lib/connect/schema"
import { ConnectError } from "@/lib/connect/storage"
import { compileInSandbox, testInSandbox } from "@/lib/connect/worker"

// This public example accepts no user input, persistent builds, grants, test
// IDs or signing credentials. Use the same restricted jobs as private builds.
const sample: CompileInput = {
  chainId: 80_002,
  contractName: "Counter",
  constructorArgs: ["41"],
  dependencies: [
    {
      path: "lib/CounterMath.sol",
      source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
library CounterMath {
    function add(uint256 a, uint256 b) internal pure returns (uint256) { return a + b; }
}`,
    },
  ],
  source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
import "./lib/CounterMath.sol";
contract Counter {
    event Changed(uint256 count);
    error NotAllowed();
    uint256 public count;
    constructor(uint256 n) { count = n; }
    function add(uint256 amount) external {
        count = CounterMath.add(count, amount);
        emit Changed(count);
    }
    function reset() external pure { revert NotAllowed(); }
}`,
}
const assertions: TestCase[] = [
  {
    call: "add(uint256)",
    args: ["1"],
    expect: "success",
    emits: "Changed(uint256)",
    eventArgs: ["42"],
    maxGas: 50_000,
  },
  { call: "count()", expect: "return", returns: ["42"] },
  { call: "reset()", expect: "revert", revertWith: "NotAllowed()", revertArgs: [] },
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
    gasBasis: "Execution gas per independent call, before refunds and excluding intrinsic transaction costs.",
    chainId: sample.chainId,
    broadcast: false,
    compilerVersion,
    evmVersion,
    artifactId,
    runtimeBytecodeHash,
    sizes: sizes(build),
    sourceUnits: 1 + (sample.dependencies?.length ?? 0),
    testedAt: new Date().toISOString(),
    checks: tested.results.map(({ index, gasUsed, outcome, passed }) => ({
      ...assertions[index],
      gasUsed,
      outcome,
      passed,
    })),
  }
}
