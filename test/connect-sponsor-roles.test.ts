import { expect, test } from "bun:test"
import { encodeAbiParameters, encodeErrorResult, encodeFunctionData, isAddressEqual, parseAbi } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { login, site } from "@/test/helpers/connect"
import { httpSpy, readLocalCreation, repo, simulation, views } from "@/test/helpers/connect-network"

const { authenticate } = await import("@/lib/connect/oauth")
const { compile, runTests, sha256 } = await import("@/lib/connect/artifacts")
const { features, prepareDeployment, review, deploymentStatus, readDeployment } = await import(
  "@/lib/connect/deployments"
)
const { POST: decision } = await import("@/app/connect/decision/route")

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
  const key = generatePrivateKey()
  const sponsor = privateKeyToAccount(key).address
  const intendedOwner = privateKeyToAccount(generatePrivateKey()).address
  process.env.DEPLOYER_PRIVATE_KEY = key.slice(2)
  process.env.W3GPT_CONNECT_AGENT_SEPOLIA = sponsor
  const chainId = 11_155_111
  simulation.chainId = chainId
  simulation.gas = 310_000
  simulation.receiptVisible = false
  const capability = features().agentSponsor
  if (capability?.chainId !== chainId || capability.account !== sponsor || sponsor === intendedOwner) {
    throw new Error("Wrong test sponsor or intended owner")
  }
  const grant = await authenticate((await login()).request)
  const { artifactId } = await compile(grant, {
    contractName: "Roles",
    chainId,
    source: source(assignment),
    constructorArgs: [intendedOwner],
  })
  const basic = await runTests(grant, {
    artifactId,
    cases: [
      { call: "owner()", expect: "success" },
      { call: "privileged()", from: sponsor, expect: "revert", revertWith: "Forbidden()" },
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
      { call: "admins(address)", args: [sponsor], expect: "return", returns: ["false"] },
      { call: "privileged()", from: intendedOwner, expect: "return", returns: ["true"] },
      { call: "privileged()", from: sponsor, expect: "revert", revertWith: "Forbidden()" },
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
  const requestId = crypto.randomUUID()
  const plan = await prepareDeployment(grant, { sponsor: "w3gpt", chainId, artifactId, testId, requestId })
  expect(plan.quote.account).toBe(sponsor)
  const item = await review(grant.owner, requestId, "deploy")
  expect(item.artifact.constructorArgsSha256).toBe(sha256(JSON.stringify([intendedOwner])))
  const response = await decision(
    new Request(`${site}/connect/decision`, {
      method: "POST",
      headers: { origin: site, "content-type": "application/json" },
      body: JSON.stringify({
        deploymentId: requestId,
        action: "deploy",
        decision: "approve",
        digest: item.digest,
        challenge: item.challenge,
        sourceSha256: item.artifact.sourceSha256,
        constructorArgsSha256: item.artifact.constructorArgsSha256,
      }),
    })
  )
  expect(response.status).toBe(200)
  simulation.receiptVisible = true
  const receipt = await deploymentStatus(grant, requestId)
  expect(receipt).toMatchObject({ status: "confirmed", verification: "unrequested" })
  if (!("address" in receipt)) {
    throw new Error("Missing synthetic receipt address")
  }
  const to = receipt.address
  const request = { chainId, artifactId, deploymentId: requestId, call: "owner()" } as const
  const assigned = await readDeployment(grant, request)
  expect(assigned.returns).toEqual([correct ? intendedOwner : sponsor])
  const membership = (account: string) =>
    readDeployment(grant, { ...request, call: "admins(address)", args: [account] })
  expect((await membership(intendedOwner)).returns).toEqual([String(correct)])
  expect((await membership(sponsor)).returns).toEqual([String(!correct)])
  views.mode = "invalidPadding"
  await expect(membership(intendedOwner)).rejects.toThrow("No reliable value")
  views.mode = "ok"
  await expect(readDeployment(grant, { ...request, call: "privileged()" })).rejects.toThrow("No reliable value")
  await expect(readDeployment({ ...grant, clientId: "unrelated" }, request)).rejects.toThrow("No matching record")
  await expect(readDeployment({ ...grant, owner: "unrelated" }, request)).rejects.toThrow("No matching record")
  await expect(readDeployment({ ...grant, scope: ["contracts.read"] }, request)).rejects.toThrow("permission")
  expect(isAddressEqual(to, plan.quote.expectedAddress)).toBe(true)
  const read = (functionName: "creator" | "owner") =>
    readLocalCreation(to, intendedOwner, encodeFunctionData({ abi, functionName }))
  const admin = (account: typeof sponsor) =>
    readLocalCreation(to, intendedOwner, encodeFunctionData({ abi, functionName: "admins", args: [account] }))
  const privilege = (account: typeof sponsor) =>
    readLocalCreation(to, account, encodeFunctionData({ abi, functionName: "privileged" }))
  const addressResult = (value: typeof sponsor) => ({
    reverted: false,
    data: encodeAbiParameters([{ type: "address" }], [value]),
  })
  const boolResult = (value: boolean) => ({ reverted: false, data: encodeAbiParameters([{ type: "bool" }], [value]) })
  const forbidden = { reverted: true, data: encodeErrorResult({ abi, errorName: "Forbidden" }) }
  expect(await read("creator")).toEqual(addressResult(sponsor))
  expect(await read("owner")).toEqual(addressResult(correct ? intendedOwner : sponsor))
  expect(await admin(intendedOwner)).toEqual(boolResult(correct))
  expect(await admin(sponsor)).toEqual(boolResult(!correct))
  expect(await privilege(intendedOwner)).toEqual(correct ? boolResult(true) : forbidden)
  expect(await privilege(sponsor)).toEqual(correct ? forbidden : boolResult(true))
  if (process.env.W3GPT_DEMO === "1") {
    console.info(
      correct
        ? "[local roles] Confirmed creation. The intended owner has admin access and the sponsor is denied."
        : "[local roles] Confirmed creation. The role checks caught ownership assigned to the sponsor via msg.sender."
    )
  }
}

test("a confirmed sponsored creation can still have the wrong owner and admin role", async () => {
  try {
    process.env.W3GPT_CONNECT_SEPOLIA_RPC_URL = "https://rpc.invalid"
    process.env.VERCEL_ENV = "production"
    delete process.env.W3GPT_CONNECT_TESTNET_KEY
    delete process.env.W3GPT_CONNECT_SEND
    await scenario("intendedOwner")
    await scenario("msg.sender")
    expect(simulation.sends).toBe(2)
    expect(simulation.publications).toBe(0)
    expect(repo.submissions).toBe(0)
  } finally {
    httpSpy.mockRestore()
    delete process.env.DEPLOYER_PRIVATE_KEY
    delete process.env.W3GPT_CONNECT_AGENT_SEPOLIA
    delete process.env.VERCEL_ENV
  }
}, 30_000)
