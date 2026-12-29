import { NextResponse } from "next/server"
import { isAgentHubLive } from "@/lib/agent-hub/client"
import { getAgentHub } from "@/lib/agent-hub/config"
import { getChainById } from "@/lib/config"
import { storeWalletDeployArtifact } from "@/lib/data/kv"
import { getOnchainAgentId } from "@/lib/data/onchain-agents"
import { getClientIp, hitRateLimit, LIMITS, rateLimitHeaders } from "@/lib/rate-limit"
import { compileContractSource } from "@/lib/solidity/compile"

/** Generous for a single contract plus local imports; remote imports don't count. */
const MAX_SOURCE_BYTES = 500_000
const MAX_AGENT_ID_LENGTH = 100

/**
 * How the wallet should deploy on a chain with a live W3GPT Agent Hub, or null
 * for an ordinary deployment. `factory` is one transaction (the hub creates the
 * contract), and is only offered when the constructor never reads its caller;
 * `direct` is an ordinary deployment that the wallet then records in the hub.
 */
const getAgentHubPlan = async ({
  agentId,
  chainId,
  constructorReadsCaller,
}: {
  agentId: string
  chainId: number | undefined
  constructorReadsCaller: boolean
}) => {
  const hub = getAgentHub(chainId)
  if (!(hub && (await isAgentHubLive(hub.chainId)))) {
    return null
  }
  // A lookup failure only loses the attribution to an agent, never the launch.
  const onchainAgentId = agentId ? await getOnchainAgentId(agentId, hub.chainId).catch(() => null) : null
  return {
    address: hub.address,
    agentId: onchainAgentId,
    launchPath: constructorReadsCaller ? ("direct" as const) : ("factory" as const),
  }
}

export async function POST(request: Request) {
  // Compiling is CPU-heavy and resolves remote imports; it is open to anonymous
  // callers, so limit it per IP.
  const limit = await hitRateLimit(LIMITS.compile, getClientIp(request.headers))
  if (!limit.ok) {
    return NextResponse.json({ error: "Too many requests" }, { headers: rateLimitHeaders(limit), status: 429 })
  }

  try {
    const body = await request.json()
    const contractName = typeof body?.contractName === "string" ? body.contractName : ""
    const sourceCode = typeof body?.sourceCode === "string" ? body.sourceCode : ""
    const sources =
      body?.sources && typeof body.sources === "object" && !Array.isArray(body.sources) ? body.sources : undefined
    // The chain decides the EVM target, so a caller that knows it should say so.
    const chainId = body?.chainId === undefined || body.chainId === null ? undefined : Number(body.chainId)
    const agentId = typeof body?.agentId === "string" && body.agentId.length <= MAX_AGENT_ID_LENGTH ? body.agentId : ""

    if (!(contractName && sourceCode)) {
      return NextResponse.json({ error: "contractName and sourceCode are required" }, { status: 400 })
    }
    if (chainId !== undefined && !getChainById(chainId)) {
      return NextResponse.json({ error: `Chain ${chainId} is not supported` }, { status: 400 })
    }

    const localSourceValues: unknown[] = sources ? Object.values(sources) : []
    if (localSourceValues.some((value) => typeof value !== "string")) {
      return NextResponse.json({ error: "sources must map file names to source strings" }, { status: 400 })
    }
    const totalBytes = sourceCode.length + (localSourceValues as string[]).reduce((sum, value) => sum + value.length, 0)
    if (totalBytes > MAX_SOURCE_BYTES) {
      return NextResponse.json({ error: "Source code is too large" }, { status: 413 })
    }

    const compiledContract = await compileContractSource({
      chainId,
      contractName,
      // Set by /deploy/<cid>, whose files are a complete project.
      exact: body?.exact === true,
      sourceCode,
      sources,
    })
    const agentHub = await getAgentHubPlan({
      agentId,
      chainId,
      constructorReadsCaller: compiledContract.constructorReadsCaller,
    })

    const artifactId = crypto.randomUUID()
    await storeWalletDeployArtifact(artifactId, {
      abi: compiledContract.abi,
      bytecode: compiledContract.bytecode,
      ...(chainId === undefined ? {} : { chainId }),
      compilerVersion: compiledContract.compilerVersion,
      contractName,
      ...(compiledContract.evmVersion ? { evmVersion: compiledContract.evmVersion } : {}),
      sources: compiledContract.sources,
      standardJsonInput: compiledContract.standardJsonInput,
    })

    return NextResponse.json({
      abi: compiledContract.abi,
      agentHub,
      artifactId,
      bytecode: compiledContract.bytecode,
      compilerVersion: compiledContract.compilerVersion,
      evmVersion: compiledContract.evmVersion ?? null,
      standardJsonInput: compiledContract.standardJsonInput,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to compile contract" },
      { status: 500 }
    )
  }
}
