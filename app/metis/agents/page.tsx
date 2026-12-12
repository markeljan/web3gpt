import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { AgentRows } from "@/components/metis/agent-rows"
import { HubStatus } from "@/components/metis/hub-status"
import { getPlatformPageContext } from "@/lib/agent-hub/page-context"
import { getPlatform } from "@/lib/agent-hub/platform"

type PageProps = { searchParams?: Promise<{ [key: string]: string | string[] | undefined }> }

export const metadata: Metadata = { title: "Agents" }

const linkClass = "text-mf-link underline-offset-4 hover:underline"

export default async function MetisAgentsPage({ searchParams }: PageProps) {
  const context = await getPlatformPageContext(searchParams)
  const platform = await getPlatform(context.chainId)
  if (!platform) {
    notFound()
  }
  const { agents, chain, status, totals } = platform

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">Agents</h1>
        <p className="text-mf-muted max-w-prose text-sm leading-relaxed">
          Every agent published on {chain.name}, ranked by the launches recorded for it. Open one to chat with it and
          launch a contract from your wallet.
        </p>
      </div>
      <HubStatus platform={platform} />
      {agents.length > 0 ? (
        <AgentRows
          agentHref={(onchainAgentId) => context.link(`/agents/${onchainAgentId}`)}
          agents={agents}
          chain={chain}
        />
      ) : null}
      {status === "live" && agents.length === 0 ? (
        <p className="text-mf-muted max-w-prose text-sm leading-relaxed">
          No agent is published yet.{" "}
          <Link className={linkClass} href={context.link("/create")}>
            Publish the first one
          </Link>
          .
        </p>
      ) : null}
      {totals.agents > agents.length && agents.length > 0 ? (
        <p className="text-mf-muted text-xs">
          Showing {agents.length} of {totals.agents} agents listed on the hub.
        </p>
      ) : null}
    </div>
  )
}
