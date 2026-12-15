import type { Address, Hex } from "viem"
import { concatHex, encodeDeployData, getContractAddress } from "viem"
import type { HubArtifact } from "@/contracts/build"
import type { AgentHubDeployment } from "@/lib/agent-hub/config"
import { AGENT_HUB_SALT, CREATE2_DEPLOYER } from "@/lib/agent-hub/config"

// How the hub is deployed: one transaction to the deterministic deployment
// proxy, whose calldata is the salt followed by the init code. Anyone can send
// it, the result is the same contract at the same address, and the hub has no
// owner, so it does not matter who does.

/** Runtime code of Arachnid's proxy, to recognise it on a chain (and to install it on a test chain). */
export const CREATE2_DEPLOYER_RUNTIME_CODE: Hex =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3"

type Registries = Pick<AgentHubDeployment, "identityRegistry" | "reputationRegistry">

/** Creation bytecode with the constructor arguments appended. */
export const getHubInitCode = (
  { abi, bytecode }: HubArtifact,
  { identityRegistry, reputationRegistry }: Registries
): Hex => encodeDeployData({ abi, args: [identityRegistry, reputationRegistry], bytecode })

/** The ABI-encoded constructor arguments alone, as block explorers ask for them (no 0x prefix). */
export const getHubConstructorArgs = (artifact: HubArtifact, registries: Registries): string =>
  getHubInitCode(artifact, registries).slice(artifact.bytecode.length)

/** Calldata for the deployment transaction sent to `CREATE2_DEPLOYER`. */
export const getHubDeploymentCalldata = (artifact: HubArtifact, registries: Registries): Hex =>
  concatHex([AGENT_HUB_SALT, getHubInitCode(artifact, registries)])

/** The address the hub gets on a chain with these registries. */
export const computeHubAddress = (artifact: HubArtifact, registries: Registries): Address =>
  getContractAddress({
    bytecode: getHubInitCode(artifact, registries),
    from: CREATE2_DEPLOYER,
    opcode: "CREATE2",
    salt: AGENT_HUB_SALT,
  })
