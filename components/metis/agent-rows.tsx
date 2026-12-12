import Image from "next/image"
import Link from "next/link"
import { AddressLink } from "@/components/metis/address-link"
import { formatAmount } from "@/lib/agent-hub/format"
import type { PlatformAgent } from "@/lib/agent-hub/platform"
import type { ChainWithIcon } from "@/lib/types"

const count = (value: number, singular: string, plural: string) =>
  `${value.toLocaleString("en-US")} ${value === 1 ? singular : plural}`

/**
 * Agents ranked by launches. The position is the rank, and the bar under each
 * name is that agent's launches relative to the leader, so the list can be read
 * without the numbers.
 */
export function AgentRows({
  agentHref,
  agents,
  chain,
}: {
  agentHref: (onchainAgentId: string) => string
  agents: PlatformAgent[]
  chain: ChainWithIcon
}) {
  const mostLaunches = Math.max(1, ...agents.map((agent) => agent.launches))

  return (
    <ol className="divide-mf-line border-mf-line divide-y border-y">
      {agents.map((agent, index) => {
        const name = agent.profile?.name ?? `Agent #${agent.onchainAgentId}`
        return (
          <li
            className="grid grid-cols-[2rem_1fr] gap-x-3 py-4 sm:grid-cols-[2rem_minmax(0,1fr)_auto]"
            key={agent.onchainAgentId}
          >
            <span className="font-display text-mf-muted pt-0.5 text-xl tabular-nums">{index + 1}</span>
            <div className="min-w-0">
              <div className="flex items-center gap-3">
                {agent.profile ? (
                  <Image
                    alt=""
                    className="bg-mf-surface size-9 shrink-0 rounded-md object-contain"
                    height={36}
                    src={agent.profile.imageUrl}
                    width={36}
                  />
                ) : null}
                <div className="min-w-0">
                  <Link
                    className="font-display text-mf-ink text-lg leading-tight font-semibold underline-offset-4 hover:underline"
                    href={agentHref(agent.onchainAgentId)}
                  >
                    {name}
                  </Link>
                  <p className="text-mf-muted truncate text-sm">
                    {agent.profile?.description ?? "Listed directly on the hub, without a Web3GPT profile."}
                  </p>
                </div>
              </div>
              <div
                aria-hidden="true"
                className="bg-mf-blue mt-3 h-1 rounded-full"
                style={{ width: `${Math.max(2, Math.round((agent.launches / mostLaunches) * 100))}%` }}
              />
            </div>
            <dl className="text-mf-muted col-start-2 mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm sm:col-start-3 sm:mt-0 sm:w-56 sm:flex-col sm:items-end sm:gap-y-0.5 sm:text-right">
              <div>
                <dt className="sr-only">Launches</dt>
                <dd className="text-mf-ink font-medium tabular-nums">{count(agent.launches, "launch", "launches")}</dd>
              </div>
              <div>
                <dt className="sr-only">Wallets</dt>
                <dd className="tabular-nums">{count(agent.launchers, "wallet", "wallets")}</dd>
              </div>
              <div>
                <dt className="sr-only">Rating</dt>
                <dd className="tabular-nums">
                  {agent.averageScore === null ? "not rated yet" : `rated ${agent.averageScore} of 100`}
                </dd>
              </div>
              <div>
                <dt className="sr-only">Fee per launch</dt>
                <dd className="tabular-nums">
                  {agent.launchFee === "0"
                    ? "free to launch with"
                    : `${formatAmount(agent.launchFee)} ${chain.nativeCurrency.symbol} per launch`}
                </dd>
              </div>
              {agent.owner && !agent.profile ? (
                <div>
                  <dt className="sr-only">Owner</dt>
                  <dd>
                    owned by <AddressLink address={agent.owner} chain={chain} />
                  </dd>
                </div>
              ) : null}
            </dl>
          </li>
        )
      })}
    </ol>
  )
}
