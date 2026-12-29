import "server-only"
import type { AbiParameter } from "viem"
import { decodeAbiParameters } from "viem"
import { findBuild } from "@/lib/connect/artifacts"
import { network } from "@/lib/connect/chain"
import type { Grant } from "@/lib/connect/oauth"
import type { Build } from "@/lib/connect/schema"
import { ConnectError, DAY, limit, origin, put, read } from "@/lib/connect/storage"
import type { DeployLink } from "@/lib/data/deploy-link"
import { DEPLOYMENT_FILE } from "@/lib/data/deploy-link"
import { ipfsUploadDir } from "@/lib/data/ipfs"
import { getIpfsUrl } from "@/lib/utils"

// Uploads need Pinata, and a preview must not publish anything.
export const deployLinksEnabled = () => process.env.VERCEL_ENV !== "preview" && Boolean(process.env.PINATA_JWT)

function constructorParameters(inputs: readonly AbiParameter[], data: Build["constructorData"]) {
  const values = inputs.length ? decodeAbiParameters(inputs, data) : []
  return inputs.map(({ name = "", type }, index) => ({ name, type, value: String(values[index]) }))
}

/**
 * Publishes a build on IPFS and returns the page that deploys it from a person's own
 * wallet. The page only reads deployment.json. The other files are the ones that every
 * recorded W3GPT deployment publishes.
 */
export async function createDeployLink(grant: Grant, { artifactId }: { artifactId: string }) {
  if (!(grant.scope.includes("contracts.build") && grant.scope.includes("contracts.verify"))) {
    throw new ConnectError("FORBIDDEN")
  }
  if (!deployLinksEnabled()) {
    throw new ConnectError("LINK_DISABLED")
  }
  const { build, metadata } = await findBuild(grant, artifactId)
  if (!build.abi) {
    throw new ConnectError("RECOMPILE_REQUIRED")
  }
  const { contractName, chainId, compilerVersion } = metadata
  const { sources } = JSON.parse(build.input) as { sources: Record<string, { content: string }> }
  const inputs = build.abi.find((item) => item.type === "constructor")?.inputs ?? []
  const link: DeployLink = {
    version: 1,
    contractName,
    chainId,
    compilerVersion,
    parameters: constructorParameters(inputs, build.constructorData),
    sources: Object.fromEntries(Object.entries(sources).map(([path, { content }]) => [path, content])),
  }
  // The same build always has the same address on IPFS, so upload it only once.
  const key = `deploy-link:${grant.owner}:${grant.clientId}:${artifactId}`
  let cid = await read<string>(key)
  if (!cid) {
    await limit("deploy-link", grant.owner, 10, 3600)
    await limit("deploy-link", "shared", 300, DAY)
    cid = await ipfsUploadDir(sources, build.abi, build.creation, build.input, {
      [DEPLOYMENT_FILE]: JSON.stringify(link, null, 2),
    })
    if (!cid) {
      throw new ConnectError("UNAVAILABLE")
    }
    await put(key, cid, DAY)
  }
  return {
    url: `${origin()}/deploy/${cid}`,
    artifactId,
    contractName,
    network: network(chainId),
    parameters: link.parameters,
    ipfsUrl: getIpfsUrl(cid),
    message:
      "Give the person this link. They can change the parameters and the network there, and deploy from their own wallet. The source is now public on IPFS.",
  }
}
