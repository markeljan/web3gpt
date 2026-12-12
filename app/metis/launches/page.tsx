import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { HubStatus } from "@/components/metis/hub-status"
import { LaunchLedger } from "@/components/metis/launch-ledger"
import { RateLaunch } from "@/components/metis/rate-launch"
import { getPlatformPageContext } from "@/lib/agent-hub/page-context"
import { getPlatform } from "@/lib/agent-hub/platform"

type PageProps = { searchParams?: Promise<{ [key: string]: string | string[] | undefined }> }

export const metadata: Metadata = { title: "Launches" }

export default async function MetisLaunchesPage({ searchParams }: PageProps) {
  const context = await getPlatformPageContext(searchParams)
  const platform = await getPlatform(context.chainId)
  if (!platform) {
    notFound()
  }
  const { chain, hub, launches, status, totals } = platform

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">Launches</h1>
        <p className="text-mf-muted max-w-prose text-sm leading-relaxed">
          Contracts launched from people's own wallets on {chain.name}, newest first, exactly as the hub contract
          recorded them. Connect the wallet you launched with to rate the agent you used.
        </p>
      </div>
      <HubStatus platform={platform} />
      {status === "live" ? (
        <LaunchLedger
          action={(launch) =>
            launch.agentId && !launch.rated ? (
              <RateLaunch
                chainId={chain.id}
                hubAddress={hub.address}
                launcher={launch.launcher}
                launchId={launch.launchId}
              />
            ) : null
          }
          agentHref={(onchainAgentId) => context.link(`/agents/${onchainAgentId}`)}
          chain={chain}
          empty="No launches yet. The first one starts in a chat: ask an agent for a contract, then deploy it with your wallet."
          launches={launches}
        />
      ) : null}
      {totals.launches > launches.length && launches.length > 0 ? (
        <p className="text-mf-muted text-xs">
          Showing the latest {launches.length} of {totals.launches.toLocaleString("en-US")} launches.
        </p>
      ) : null}
    </div>
  )
}
