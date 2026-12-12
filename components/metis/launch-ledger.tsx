import Link from "next/link"
import type { ReactNode } from "react"
import { AddressLink } from "@/components/metis/address-link"
import { timeAgo } from "@/lib/agent-hub/format"
import type { PlatformLaunch } from "@/lib/agent-hub/platform"
import type { ChainWithIcon } from "@/lib/types"

const agentLabel = (launch: PlatformLaunch) => launch.agentName ?? `agent #${launch.agentId}`

/**
 * The record of launches, newest first, as the hub stores it. Each entry hangs
 * on one rail in launch order; the number is the launch's id in the contract.
 * `action` adds something to do with a launch (rating it) on pages that offer it.
 */
export function LaunchLedger({
  action,
  agentHref,
  chain,
  empty,
  launches,
}: {
  action?: (launch: PlatformLaunch) => ReactNode
  agentHref: (onchainAgentId: string) => string
  chain: ChainWithIcon
  empty: ReactNode
  launches: PlatformLaunch[]
}) {
  if (launches.length === 0) {
    return <p className="text-mf-muted max-w-prose text-sm leading-relaxed">{empty}</p>
  }

  return (
    <ol className="border-mf-line relative ml-2 border-l-2">
      {launches.map((launch) => (
        <li className="relative pb-5 pl-6 last:pb-0" key={launch.launchId}>
          <span
            aria-hidden="true"
            className="border-mf-blue bg-mf-paper absolute top-1.5 -left-[7px] size-3 rounded-full border-2"
          />
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="text-sm leading-relaxed">
              <span className="text-mf-muted mr-2 tabular-nums">#{launch.launchId}</span>
              <AddressLink address={launch.launcher} chain={chain} /> launched{" "}
              <AddressLink address={launch.deployed} chain={chain} />
            </p>
            <time
              className="text-mf-muted text-xs whitespace-nowrap"
              dateTime={new Date(launch.timestamp * 1000).toISOString()}
            >
              {timeAgo(launch.timestamp)}
            </time>
          </div>
          <div className="text-mf-muted mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {launch.agentId ? (
              <span>
                with{" "}
                <Link className="text-mf-link underline-offset-4 hover:underline" href={agentHref(launch.agentId)}>
                  {agentLabel(launch)}
                </Link>
              </span>
            ) : (
              <span>without an agent</span>
            )}
            <span>{launch.viaFactory ? "created by the hub" : "deployed by the wallet, then recorded"}</span>
            {launch.score === null ? null : <span className="text-mf-signal">rated {launch.score} of 100</span>}
            {action?.(launch)}
          </div>
        </li>
      ))}
    </ol>
  )
}
