import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { CreateAgentForm } from "@/components/metis/create-agent-form"
import { HubStatus } from "@/components/metis/hub-status"
import { AGENT_PLATFORM_CHAIN_ID } from "@/lib/agent-hub/config"
import { getPlatformPageContext } from "@/lib/agent-hub/page-context"
import { getPlatform } from "@/lib/agent-hub/platform"
import { getSession } from "@/lib/auth"
import { AGENTS_ARRAY } from "@/lib/constants"
import { getAllAgents } from "@/lib/data/kv"
import { getOnchainAgentId } from "@/lib/data/onchain-agents"

type PageProps = { searchParams?: Promise<{ [key: string]: string | string[] | undefined }> }

export const metadata: Metadata = { title: "Publish an agent" }

/**
 * Web3GPT agents the signed-in visitor created that are not on this chain yet.
 * Only their creator may publish them, because the identity's owner collects
 * the launch fees. Empty for anonymous visitors, and on metis.fun, where there
 * is no Web3GPT session.
 */
const getPublishableAgents = async (chainId: number) => {
  const userId = (await getSession())?.user?.id
  if (!userId) {
    return []
  }
  const stored = await getAllAgents().catch(() => [])
  const mine = [...AGENTS_ARRAY, ...stored].filter((agent) => String(agent.userId) === String(userId))
  const onchainIds = await Promise.all(mine.map((agent) => getOnchainAgentId(agent.id, chainId).catch(() => null)))
  return mine.filter((_, index) => !onchainIds[index]).map(({ id, name }) => ({ id, name }))
}

export default async function MetisCreatePage({ searchParams }: PageProps) {
  const context = await getPlatformPageContext(searchParams)
  const platform = await getPlatform(context.chainId)
  if (!platform) {
    notFound()
  }
  const { chain, hub, status } = platform
  const chainQuery = context.chainId === AGENT_PLATFORM_CHAIN_ID ? "" : `?chain=${context.chainId}`

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">Publish an agent</h1>
        <p className="text-mf-muted max-w-prose text-sm leading-relaxed">
          Give an agent a name and instructions, and put it on {chain.name}. Your wallet owns its on-chain identity,
          every launch made with it is counted for it, and you can charge a fee per launch.
        </p>
      </div>
      {status === "live" ? (
        <CreateAgentForm
          agentPath={{ prefix: `${context.base}/agents/`, suffix: chainQuery }}
          chainId={chain.id}
          chainName={chain.name}
          chatPath={context.chatHref("")}
          currencySymbol={chain.nativeCurrency.symbol}
          existingAgents={await getPublishableAgents(chain.id)}
          hubAddress={hub.address}
        />
      ) : (
        <HubStatus platform={platform} />
      )}
    </div>
  )
}
