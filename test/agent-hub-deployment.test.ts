import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Address } from "viem"
import { getAddress, isAddress, stringToHex } from "viem"
import { metis, metisSepolia } from "viem/chains"
import {
  compileAgentHub,
  compileSolidity,
  getHubStandardInput,
  HUB_STANDARD_INPUT_PATH,
  readHubArtifact,
} from "@/contracts/build"
import {
  CREATE2_DEPLOYER_RUNTIME_CODE,
  computeHubAddress,
  getHubConstructorArgs,
  getHubDeploymentCalldata,
} from "@/contracts/deployment"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import {
  AGENT_HUB_CHAIN_IDS,
  AGENT_HUB_SALT,
  CANONICAL_AGENT_HUBS,
  CREATE2_DEPLOYER,
  getAgentHub,
  getAgentRegistryId,
} from "@/lib/agent-hub/config"
import { contractAt, MetisEvm } from "@/test/helpers/metis-evm"

// The hub's address is derived from its bytecode, and block explorer verification
// needs the exact compiler input. Both are committed, so these tests fail when the
// contract source and the committed build disagree: run `bun scripts/build-agent-hub.ts`.

const artifact = readHubArtifact()
const sender = getAddress(`0x${"5e".repeat(20)}`)

describe("committed hub build", () => {
  test("the artifact is what the source compiles to", () => {
    expect(artifact).toEqual(compileAgentHub())
  })

  test("the standard JSON input for explorer verification matches the source", () => {
    expect(JSON.parse(readFileSync(HUB_STANDARD_INPUT_PATH, "utf8"))).toEqual(getHubStandardInput())
  })

  test("the ABI the app imports is the compiled ABI", () => {
    expect(JSON.parse(JSON.stringify(agentHubAbi))).toEqual(artifact.abi)
  })

  test("is built with the bundled compiler for the EVM Metis runs", () => {
    expect(artifact.compilerVersion).toBe("v0.8.39+commit.ce47f2c8")
    expect(artifact.evmVersion).toBe("shanghai")
    const input = getHubStandardInput()
    expect(input.settings.evmVersion).toBe("shanghai")
    expect(input.settings.optimizer).toEqual({ enabled: true, runs: 200 })
  })
})

describe("hub addresses", () => {
  test("cover Metis Andromeda and Metis Sepolia", () => {
    expect(AGENT_HUB_CHAIN_IDS.sort()).toEqual([metis.id, metisSepolia.id].sort())
  })

  test("are the CREATE2 addresses of the committed bytecode with each chain's registries", () => {
    for (const deployment of Object.values(CANONICAL_AGENT_HUBS)) {
      expect(deployment.address).toBe(computeHubAddress(artifact, deployment))
    }
    expect(AGENT_HUB_SALT).toBe(stringToHex("W3GPT Agent Hub v1", { size: 32 }))
  })

  test("every configured address is a checksummed address", () => {
    const addresses = Object.values(CANONICAL_AGENT_HUBS).flatMap(
      ({ address, identityRegistry, reputationRegistry }) => [address, identityRegistry, reputationRegistry]
    )
    for (const address of [...addresses, CREATE2_DEPLOYER]) {
      expect(isAddress(address, { strict: true })).toBeTrue()
    }
  })

  test("constructor arguments for the explorer are the two registries, ABI-encoded", () => {
    const deployment = CANONICAL_AGENT_HUBS[metis.id]
    const word = (address: Address) => address.slice(2).toLowerCase().padStart(64, "0")
    expect(getHubConstructorArgs(artifact, deployment)).toBe(
      `${word(deployment.identityRegistry)}${word(deployment.reputationRegistry)}`
    )
  })

  test("chains without a hub have none, and registry ids follow ERC-8004", () => {
    expect(getAgentHub(1)).toBeUndefined()
    expect(getAgentHub(undefined)).toBeUndefined()
    expect(getAgentHub(metis.id)?.address).toBe(CANONICAL_AGENT_HUBS[metis.id].address)
    expect(getAgentRegistryId(CANONICAL_AGENT_HUBS[metis.id])).toBe(
      "eip155:1088:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"
    )
  })
})

describe("deterministic deployment", () => {
  const fixtures = compileSolidity(
    { "AgentHubMocks.sol": readFileSync(join(import.meta.dir, "fixtures", "AgentHubMocks.sol"), "utf8") },
    { allowWarnings: true }
  )["AgentHubMocks.sol"]

  // A chain with the deployment proxy and something at the canonical registry address,
  // which is all the hub's constructor looks at.
  const setUp = async (chainId: number) => {
    const deployment = CANONICAL_AGENT_HUBS[chainId]
    const evm = await MetisEvm.create()
    await evm.fund(sender, 10n ** 20n)
    await evm.setCode(CREATE2_DEPLOYER, CREATE2_DEPLOYER_RUNTIME_CODE)
    const identity = await evm.deploy(sender, fixtures.MockIdentityRegistry)
    await evm.setCode(deployment.identityRegistry, await evm.codeOf(identity))
    return { deployment, evm }
  }

  test("one transaction to the deployment proxy puts the hub at the configured address", async () => {
    /* eslint-disable no-await-in-loop -- one chain at a time keeps the failure output readable */
    for (const chainId of AGENT_HUB_CHAIN_IDS) {
      const { deployment, evm } = await setUp(chainId)
      expect(await evm.codeOf(deployment.address)).toBe("0x")

      const result = await evm.send({
        data: getHubDeploymentCalldata(artifact, deployment),
        from: sender,
        to: CREATE2_DEPLOYER,
      })
      expect(result.ok).toBeTrue()
      expect(getAddress(result.output)).toBe(deployment.address)

      const hub = contractAt(evm, deployment.address, artifact.abi)
      expect(await hub.read<Address>("identityRegistry")).toBe(deployment.identityRegistry)
      expect(await hub.read<Address>("reputationRegistry")).toBe(deployment.reputationRegistry)
      expect(await hub.read<bigint[]>("totals")).toEqual([0n, 0n, 0n, 0n])

      // It works straight away, and cannot be deployed twice.
      const registered = await hub.write(sender, "registerAgent", [
        "https://w3gpt.ai/api/agents/agent_x/registration",
        0n,
      ])
      expect(registered.error).toBeUndefined()
      const again = await evm.send({
        data: getHubDeploymentCalldata(artifact, deployment),
        from: sender,
        to: CREATE2_DEPLOYER,
      })
      expect(again.ok).toBeFalse()
    }
    /* eslint-enable no-await-in-loop */
  })

  test("the deployment fails on a chain without the identity registry", async () => {
    const deployment = CANONICAL_AGENT_HUBS[metis.id]
    const evm = await MetisEvm.create()
    await evm.fund(sender, 10n ** 20n)
    await evm.setCode(CREATE2_DEPLOYER, CREATE2_DEPLOYER_RUNTIME_CODE)

    const result = await evm.send({
      data: getHubDeploymentCalldata(artifact, deployment),
      from: sender,
      to: CREATE2_DEPLOYER,
    })
    expect(result.ok).toBeFalse()
    expect(await evm.codeOf(deployment.address)).toBe("0x")
  })
})
