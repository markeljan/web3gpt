import { expect, test } from "bun:test"
import { encodeAbiParameters, encodeErrorResult, encodeFunctionData, isAddressEqual, parseAbi } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { login } from "@/test/helpers/connect"
import { deployer, httpSpy, readLocalCreation, repo, simulation, views } from "@/test/helpers/connect-network"

const { authenticate } = await import("@/lib/connect/oauth")
const { compile, runTests } = await import("@/lib/connect/artifacts")
const { deployContract, readDeployment } = await import("@/lib/connect/deployments")

const abi = parseAbi([
  "function owner() view returns (address)",
  "function creator() view returns (address)",
  "function admins(address) view returns (bool)",
  "function privileged() view returns (bool)",
  "error Forbidden()",
])

// The second variant deliberately ignores the requested owner. A happy-path
// test, matching bytecode and a simulated receipt all miss this mistake.
const source = (assignment: "intendedOwner" | "msg.sender") => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
contract Roles {
  error Forbidden();
  address public creator;
  address public owner;
  mapping(address => bool) public admins;
  constructor(address intendedOwner) {
    require(intendedOwner != address(0));
    creator = msg.sender;
    owner = ${assignment};
    admins[owner] = true;
  }
  function privileged() external view returns (bool) {
    if (!admins[msg.sender]) revert Forbidden();
    return true;
  }
}`

async function scenario(assignment: "intendedOwner" | "msg.sender") {
  const intendedOwner = privateKeyToAccount(generatePrivateKey()).address
  const chainId = 11_155_111
  simulation.chainId = chainId
  simulation.gas = 310_000
  simulation.receiptVisible = true
  const grant = await authenticate((await login()).request)
  const { artifactId, deployerNote } = await compile(grant, {
    contractName: "Roles",
    chainId,
    source: source(assignment),
    constructorArgs: [intendedOwner],
  })
  const basic = await runTests(grant, {
    artifactId,
    cases: [
      { call: "owner()", expect: "success" },
      { call: "privileged()", from: deployer, expect: "revert", revertWith: "Forbidden()" },
    ],
  })
  if (!basic.testId) {
    throw new Error("Superficial suite failed")
  }
  const checked = await runTests(grant, {
    artifactId,
    cases: [
      { call: "owner()", expect: "return", returns: [intendedOwner] },
      { call: "admins(address)", args: [intendedOwner], expect: "return", returns: ["true"] },
      { call: "admins(address)", args: [deployer], expect: "return", returns: ["false"] },
      { call: "privileged()", from: intendedOwner, expect: "return", returns: ["true"] },
      { call: "privileged()", from: deployer, expect: "revert", revertWith: "Forbidden()" },
    ],
  })
  const correct = assignment === "intendedOwner"
  expect(checked.passed).toBe(correct)
  expect(Boolean(checked.testId)).toBe(correct)
  // For the negative control only, use the superficial passing test to
  // demonstrate the error on the disposable EVM. No public chain is involved.
  const testId = correct ? checked.testId : basic.testId
  if (!testId) {
    throw new Error("Expected passing synthetic test")
  }
  // Both variants keep the caller, so both builds come with the warning about it.
  expect(deployerNote).toContain("W3GPT’s wallet")
  const requestId = crypto.randomUUID()
  const receipt = await deployContract(grant, { chainId, artifactId, testId, requestId })
  expect(receipt).toMatchObject({ status: "confirmed", deployer, verification: "unrequested" })
  if (!("address" in receipt)) {
    throw new Error("Missing synthetic receipt address")
  }
  const to = receipt.address
  const request = { chainId, artifactId, deploymentId: requestId, call: "owner()" } as const
  const assigned = await readDeployment(grant, request)
  expect(assigned.returns).toEqual([correct ? intendedOwner : deployer])
  const membership = (account: string) =>
    readDeployment(grant, { ...request, call: "admins(address)", args: [account] })
  expect((await membership(intendedOwner)).returns).toEqual([String(correct)])
  expect((await membership(deployer)).returns).toEqual([String(!correct)])
  views.mode = "invalidPadding"
  await expect(membership(intendedOwner)).rejects.toThrow("No reliable value")
  views.mode = "ok"
  await expect(readDeployment(grant, { ...request, call: "privileged()" })).rejects.toThrow("No reliable value")
  await expect(readDeployment({ ...grant, clientId: "unrelated" }, request)).rejects.toThrow("No matching record")
  await expect(readDeployment({ ...grant, owner: "unrelated" }, request)).rejects.toThrow("No matching record")
  await expect(readDeployment({ ...grant, scope: ["contracts.read"] }, request)).rejects.toThrow("permission")
  expect(isAddressEqual(to, receipt.quote.expectedAddress)).toBe(true)
  const read = (functionName: "creator" | "owner") =>
    readLocalCreation(to, intendedOwner, encodeFunctionData({ abi, functionName }))
  const admin = (account: typeof deployer) =>
    readLocalCreation(to, intendedOwner, encodeFunctionData({ abi, functionName: "admins", args: [account] }))
  const privilege = (account: typeof deployer) =>
    readLocalCreation(to, account, encodeFunctionData({ abi, functionName: "privileged" }))
  const addressResult = (value: typeof deployer) => ({
    reverted: false,
    data: encodeAbiParameters([{ type: "address" }], [value]),
  })
  const boolResult = (value: boolean) => ({ reverted: false, data: encodeAbiParameters([{ type: "bool" }], [value]) })
  const forbidden = { reverted: true, data: encodeErrorResult({ abi, errorName: "Forbidden" }) }
  expect(await read("creator")).toEqual(addressResult(deployer))
  expect(await read("owner")).toEqual(addressResult(correct ? intendedOwner : deployer))
  expect(await admin(intendedOwner)).toEqual(boolResult(correct))
  expect(await admin(deployer)).toEqual(boolResult(!correct))
  expect(await privilege(intendedOwner)).toEqual(correct ? boolResult(true) : forbidden)
  expect(await privilege(deployer)).toEqual(correct ? forbidden : boolResult(true))
  if (process.env.W3GPT_DEMO === "1") {
    console.info(
      correct
        ? "[local roles] Confirmed creation. The intended owner has admin access and W3GPT's wallet is denied."
        : "[local roles] Confirmed creation. The role checks caught ownership assigned to W3GPT's wallet via msg.sender."
    )
  }
}

test("a confirmed creation by W3GPT's wallet can still have the wrong owner and admin role", async () => {
  try {
    await scenario("intendedOwner")
    await scenario("msg.sender")
    expect(simulation.sends).toBe(2)
    expect(simulation.publications).toBe(0)
    expect(repo.submissions).toBe(0)
  } finally {
    httpSpy.mockRestore()
  }
}, 30_000)
