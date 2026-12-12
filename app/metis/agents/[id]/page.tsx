import type { Metadata } from "next"
import Image from "next/image"
import { notFound } from "next/navigation"
import { AddressLink } from "@/components/metis/address-link"
import { AgentActions } from "@/components/metis/agent-actions"
import { LaunchLedger } from "@/components/metis/launch-ledger"
import { RateLaunch } from "@/components/metis/rate-launch"
import { Button } from "@/components/ui/button"
import { formatAmount } from "@/lib/agent-hub/format"
import { getPlatformPageContext } from "@/lib/agent-hub/page-context"
import { getPlatformAgent, resolvePlatformChainId } from "@/lib/agent-hub/platform"
import { getRegistrationUrl } from "@/lib/agent-hub/registration-file"
import { PRODUCTION_URL } from "@/lib/config"

type PageProps = {
  params: Promise<{ id: string }>
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>
}

/** On-chain ids are a counter, so a plain run of digits. */
const AGENT_ID_REGEX = /^\d{1,15}$/u

const count = (value: number, singular: string, plural: string) =>
  `${value.toLocaleString("en-US")} ${value === 1 ? singular : plural}`

const linkClass = "text-mf-link underline-offset-4 hover:underline"

const loadAgent = async ({ params, searchParams }: PageProps) => {
  const [{ id }, query] = await Promise.all([params, searchParams])
  return AGENT_ID_REGEX.test(id) ? await getPlatformAgent(resolvePlatformChainId(query?.chain), id) : null
}

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const found = await loadAgent(props)
  if (!found) {
    return { title: "Agent not found" }
  }
  const { agent } = found
  return {
    description: agent.profile?.description,
    title: agent.profile?.name ?? `Agent #${agent.onchainAgentId}`,
  }
}

export default async function MetisAgentPage(props: PageProps) {
  const [context, found] = await Promise.all([getPlatformPageContext(props.searchParams), loadAgent(props)])
  if (!found) {
    notFound()
  }
  const { agent, launches, platform } = found
  const { chain, hub } = platform
  const { profile } = agent
  const { symbol } = chain.nativeCurrency
  const name = profile?.name ?? `Agent #${agent.onchainAgentId}`

  return (
    <div className="flex flex-col gap-10">
      <header className="flex flex-wrap items-start gap-5">
        {profile ? (
          <Image
            alt=""
            className="bg-mf-surface size-20 shrink-0 rounded-lg object-contain"
            height={80}
            priority
            src={profile.imageUrl}
            width={80}
          />
        ) : null}
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">{name}</h1>
          <p className="text-mf-muted mt-2 max-w-prose text-base leading-relaxed">
            {profile?.description ??
              "This agent was listed on the hub directly. It has no Web3GPT profile, so there is no chat to open here."}
          </p>
          {profile ? <p className="text-mf-muted mt-1 text-sm">by {profile.creator}</p> : null}
        </div>
        {profile ? (
          <Button asChild className="bg-mf-deep text-mf-on-deep hover:bg-mf-deep/90" size="lg">
            <a href={context.chatHref(profile.id)}>Chat with {profile.name}</a>
          </Button>
        ) : null}
      </header>

      <dl className="border-mf-line grid grid-cols-2 gap-x-6 gap-y-5 border-y py-5 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-mf-muted">Launches</dt>
          <dd className="font-display mt-1 text-2xl font-semibold tabular-nums">
            {agent.launches.toLocaleString("en-US")}
          </dd>
          <dd className="text-mf-muted text-xs">from {count(agent.launchers, "wallet", "wallets")}</dd>
        </div>
        <div>
          <dt className="text-mf-muted">Rating</dt>
          <dd className="font-display mt-1 text-2xl font-semibold tabular-nums">
            {agent.averageScore === null ? "None yet" : `${agent.averageScore} of 100`}
          </dd>
          <dd className="text-mf-muted text-xs">{count(agent.ratings, "rating", "ratings")} by launchers</dd>
        </div>
        <div>
          <dt className="text-mf-muted">Fee per launch</dt>
          <dd className="font-display mt-1 text-2xl font-semibold tabular-nums">
            {agent.launchFee === "0" ? "Free" : `${formatAmount(agent.launchFee)} ${symbol}`}
          </dd>
          <dd className="text-mf-muted text-xs">paid to the agent's owner</dd>
        </div>
        <div>
          <dt className="text-mf-muted">Earned</dt>
          <dd className="font-display mt-1 text-2xl font-semibold tabular-nums">
            {formatAmount(agent.earned)} {symbol}
          </dd>
          <dd className="text-mf-muted text-xs">fees and tips, all time</dd>
        </div>
      </dl>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <section aria-labelledby="agent-launches-heading" className="flex flex-col gap-5">
          <h2 className="font-display text-2xl font-semibold" id="agent-launches-heading">
            Recent launches
          </h2>
          <LaunchLedger
            action={(launch) =>
              launch.rated ? null : (
                <RateLaunch
                  chainId={chain.id}
                  hubAddress={hub.address}
                  launcher={launch.launcher}
                  launchId={launch.launchId}
                />
              )
            }
            agentHref={(onchainAgentId) => context.link(`/agents/${onchainAgentId}`)}
            chain={chain}
            empty={
              agent.launches > 0
                ? "This agent's launches are older than the latest ones shown on this site. They are all in the hub contract."
                : "No launches with this agent yet. Open the chat, ask for a contract, and deploy it with your wallet."
            }
            launches={launches}
            showAgent={false}
          />
        </section>

        <div className="flex flex-col gap-8">
          <section aria-labelledby="agent-identity-heading" className="flex flex-col gap-3">
            <h2 className="font-display text-xl font-semibold" id="agent-identity-heading">
              On-chain identity
            </h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-mf-muted">ERC-8004 id</dt>
              <dd className="tabular-nums">
                #{agent.onchainAgentId} on {chain.name}
              </dd>
              <dt className="text-mf-muted">Owner</dt>
              <dd>{agent.owner ? <AddressLink address={agent.owner} chain={chain} /> : "No owner in the registry"}</dd>
              <dt className="text-mf-muted">Registry</dt>
              <dd>
                <AddressLink address={hub.identityRegistry} chain={chain} />
              </dd>
              {profile ? (
                <>
                  <dt className="text-mf-muted">Registration</dt>
                  <dd>
                    <a
                      className={linkClass}
                      href={getRegistrationUrl(PRODUCTION_URL, profile.id)}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      Registration file
                    </a>
                  </dd>
                </>
              ) : null}
            </dl>
          </section>

          <section aria-label="Tip or manage this agent">
            <AgentActions
              balance={agent.balance}
              chainId={chain.id}
              currencySymbol={symbol}
              hubAddress={hub.address}
              onchainAgentId={agent.onchainAgentId}
              owner={agent.owner}
            />
          </section>
        </div>
      </div>
    </div>
  )
}
