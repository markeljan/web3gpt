import { afterAll, expect, test } from "bun:test"
import { fakeStore, login } from "@/test/helpers/connect"
import { httpSpy, simulation } from "@/test/helpers/connect-network"

const { authenticate, revokeGrant } = await import("@/lib/connect/oauth")
const { compile, runTests, findBuild } = await import("@/lib/connect/artifacts")
const { decide, review, prepareDeployment, deploymentStatus, statusForOwner } = await import(
  "@/lib/connect/deployments"
)
const { failure, limit } = await import("@/lib/connect/storage")

afterAll(() => httpSpy.mockRestore())

test("scope and TTL boundaries, closed budgets and no re-broadcast after a lost RPC response", async () => {
  const grant = await authenticate((await login()).request)
  const { artifactId } = await compile(grant, {
    chainId: 80_002,
    contractName: "Note",
    source: "pragma solidity ^0.8.0; contract Note {function ok() external pure {}}",
  })
  await expect(findBuild({ ...grant, owner: "999" }, artifactId)).rejects.toThrow()
  await expect(findBuild({ ...grant, clientId: "other" }, artifactId)).rejects.toThrow()
  const tests = await runTests(grant, {
    artifactId,
    cases: [
      { call: "ok()", expect: "success" },
      { call: "0x", expect: "revert" },
    ],
  })
  if (!tests.testId) {
    throw new Error("Missing test result")
  }
  const plan = (requestId: string) =>
    prepareDeployment(grant, { artifactId, chainId: 80_002, testId: tests.testId ?? "", requestId })
  const item = async () => {
    const deploymentId = crypto.randomUUID()
    await plan(deploymentId)
    const { digest, challenge, artifact } = await review(grant.owner, deploymentId, "deploy")
    return {
      deploymentId,
      action: "deploy" as const,
      decision: "approve" as const,
      challenge,
      digest,
      sourceSha256: artifact.sourceSha256,
      constructorArgsSha256: artifact.constructorArgsSha256,
    }
  }
  const rejected = await item()
  await decide(grant.owner, { ...rejected, decision: "decline" })
  await expect(decide(grant.owner, rejected)).rejects.toThrow()
  expect((await deploymentStatus(grant, rejected.deploymentId)).status).toBe("declined")
  const expired = await item()
  fakeStore.advance(301_000)
  await expect(decide(grant.owner, expired)).rejects.toThrow()
  expect(simulation.sends).toBe(0)
  const current = await item()
  process.env.W3GPT_CONNECT_SEND = "off"
  await expect(decide(grant.owner, current)).rejects.toThrow()
  process.env.W3GPT_CONNECT_SEND = "testnet"
  simulation.balance = 0n
  await expect(decide(grant.owner, current)).rejects.toThrow()
  simulation.balance = 10n ** 18n
  expect(simulation.sends).toBe(0)
  simulation.ambiguous = true
  const error = await decide(grant.owner, current).catch(failure)
  expect(error).toMatchObject({ code: "AMBIGUOUS" })
  expect(JSON.stringify(error)).not.toContain("PRIVATE_TRANSPORT_ERROR")
  const lost = await deploymentStatus(grant, current.deploymentId)
  expect(lost).toMatchObject({ status: "unknown", retryable: false })
  await expect(decide(grant.owner, current)).rejects.toThrow()
  expect((await plan(current.deploymentId)).status).toBe("unknown")
  expect(simulation.sends).toBe(1)
  simulation.receiptVisible = true
  const recovered = await deploymentStatus(grant, current.deploymentId)
  expect(recovered.status).toBe("confirmed")
  expect(simulation.sends).toBe(1)
  const competing = await item()
  await expect(decide(grant.owner, competing)).rejects.toThrow()
  expect(simulation.sends).toBe(1)
  const revoked = await item()
  await revokeGrant(grant.owner, grant.id)
  await expect(decide(grant.owner, revoked)).rejects.toThrow()
  expect(simulation.sends).toBe(1)
  await expect(statusForOwner("999", current.deploymentId)).rejects.toThrow()
  const receipt = await statusForOwner(grant.owner, current.deploymentId)
  expect(receipt).toMatchObject({
    status: "confirmed",
    transactionHash: "transactionHash" in lost ? lost.transactionHash : "",
  })
  expect(receipt.statusUrl).toEndWith(`/connect?status=${current.deploymentId}`)
  expect(receipt).not.toHaveProperty("challenge")
  expect(simulation.sends).toBe(1)
  expect(simulation.publications).toBe(0)
  expect((await statusForOwner(grant.owner, revoked.deploymentId)).status).toBe("expired")
  await limit("tiny", "sample", 1)
  await expect(limit("tiny", "sample", 1)).rejects.toThrow()
  fakeStore.advance(86_401_000)
  await expect(findBuild(grant, artifactId)).rejects.toThrow()
}, 30_000)
