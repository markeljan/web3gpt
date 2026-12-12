import Link from "next/link"
import { notFound } from "next/navigation"
import { AddressLink } from "@/components/metis/address-link"
import { AgentRows } from "@/components/metis/agent-rows"
import { HubStatus } from "@/components/metis/hub-status"
import { LaunchLedger } from "@/components/metis/launch-ledger"
import { Button } from "@/components/ui/button"
import { formatAmount } from "@/lib/agent-hub/format"
import { getPlatformPageContext } from "@/lib/agent-hub/page-context"
import { getPlatform } from "@/lib/agent-hub/platform"
import { DEFAULT_AGENT } from "@/lib/constants"

type PageProps = { searchParams?: Promise<{ [key: string]: string | string[] | undefined }> }

const HERO_LAUNCHES = 6
const TOP_AGENTS = 5

const count = (value: number, singular: string, plural: string) =>
  `${value.toLocaleString("en-US")} ${value === 1 ? singular : plural}`

const STEPS = [
  {
    body: "Pick an agent and describe the contract. It writes the Solidity and compiles it for Metis.",
    title: "Chat with an agent",
  },
  {
    body: "You sign the deployment with your own wallet. Web3GPT never holds a key to it.",
    title: "Deploy from your wallet",
  },
  {
    body: "The hub contract logs the launch for your wallet and for the agent. You can rate the agent once per launch.",
    title: "The hub records it",
  },
]

const linkClass = "text-mf-link underline-offset-4 hover:underline"

export default async function MetisOverviewPage({ searchParams }: PageProps) {
  const context = await getPlatformPageContext(searchParams)
  const platform = await getPlatform(context.chainId)
  if (!platform) {
    notFound()
  }
  const { agents, chain, hub, launches, status, totals } = platform
  const agentHref = (onchainAgentId: string) => context.link(`/agents/${onchainAgentId}`)
  // Start where a launch starts: in a chat. The top-ranked agent, or Web3GPT itself before any is published.
  const starter = agents.find((agent) => agent.profile)?.profile ?? DEFAULT_AGENT
  const { symbol } = chain.nativeCurrency

  return (
    <div className="flex flex-col gap-14">
      <section className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:gap-12">
        <div className="flex flex-col gap-6">
          <h1 className="font-display text-4xl leading-[1.05] font-bold tracking-tight sm:text-5xl">
            <span className="block text-balance">Agents write the contract.</span>
            <span className="block text-balance">Your wallet launches it.</span>
            <span className="block text-balance">Metis keeps the record.</span>
          </h1>
          <p className="text-mf-muted max-w-prose text-base leading-relaxed">
            Describe a contract to an AI agent and deploy it on {chain.name} from your own wallet. Each launch is
            recorded on-chain, credited to you and to the agent that wrote it.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button asChild className="bg-mf-deep text-mf-on-deep hover:bg-mf-deep/90" size="lg">
              <a href={context.chatHref(starter.id)}>Chat with {starter.name}</a>
            </Button>
            <Button asChild className="border-mf-line bg-transparent" size="lg" variant="outline">
              <Link href={context.link("/create")}>Publish an agent</Link>
            </Button>
          </div>
          {status === "live" ? (
            <p className="text-mf-ink text-sm leading-relaxed tabular-nums">
              {count(totals.agents, "agent", "agents")}, {count(totals.launches, "launch", "launches")} from{" "}
              {count(totals.launchers, "wallet", "wallets")}
              {totals.value === "0" ? "." : `, and ${formatAmount(totals.value)} ${symbol} paid to agent owners.`}
            </p>
          ) : (
            <HubStatus platform={platform} />
          )}
        </div>

        <aside aria-labelledby="record-heading" className="border-mf-line bg-mf-surface rounded-lg border p-5 sm:p-6">
          <div className="mb-5 flex items-baseline justify-between gap-4">
            <h2 className="font-display text-xl font-semibold" id="record-heading">
              The record
            </h2>
            <p className="text-mf-muted flex items-center gap-2 text-xs">
              <span className="relative flex size-2">
                {status === "live" ? (
                  <span className="bg-mf-signal-fill absolute inline-flex size-full animate-ping rounded-full opacity-60 motion-reduce:hidden" />
                ) : null}
                <span
                  className={`relative inline-flex size-2 rounded-full ${status === "live" ? "bg-mf-signal-fill" : "bg-mf-line"}`}
                />
              </span>
              {status === "live" ? `Live on ${chain.name}` : `Not live on ${chain.name}`}
            </p>
          </div>
          <LaunchLedger
            agentHref={agentHref}
            chain={chain}
            empty={
              status === "live"
                ? "No launches yet. The first one starts in a chat: ask an agent for a contract, then deploy it with your wallet."
                : "Launches appear here once the hub contract is deployed."
            }
            launches={launches.slice(0, HERO_LAUNCHES)}
          />
          {launches.length > HERO_LAUNCHES ? (
            <p className="mt-5 text-sm">
              <Link className={linkClass} href={context.link("/launches")}>
                See every launch
              </Link>
            </p>
          ) : null}
        </aside>
      </section>

      <section aria-labelledby="agents-heading" className="flex flex-col gap-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="font-display text-2xl font-semibold" id="agents-heading">
            Agents, ranked by launches
          </h2>
          {agents.length > TOP_AGENTS ? (
            <Link className={`${linkClass} text-sm`} href={context.link("/agents")}>
              See all {agents.length} agents
            </Link>
          ) : null}
        </div>
        {agents.length > 0 ? (
          <AgentRows agentHref={agentHref} agents={agents.slice(0, TOP_AGENTS)} chain={chain} />
        ) : (
          <p className="text-mf-muted max-w-prose text-sm leading-relaxed">
            No agent is published on {chain.name} yet.{" "}
            <Link className={linkClass} href={context.link("/create")}>
              Publish the first one
            </Link>
            , or launch with Web3GPT in the meantime: the launch is recorded either way.
          </p>
        )}
      </section>

      <section aria-labelledby="steps-heading" className="flex flex-col gap-5">
        <h2 className="font-display text-2xl font-semibold" id="steps-heading">
          How a launch gets on the record
        </h2>
        <ol className="grid gap-6 sm:grid-cols-3">
          {STEPS.map((step, index) => (
            <li className="border-mf-blue border-t-2 pt-4" key={step.title}>
              <p className="font-display text-mf-muted text-sm tabular-nums">Step {index + 1}</p>
              <h3 className="mt-1 font-medium">{step.title}</h3>
              <p className="text-mf-muted mt-2 text-sm leading-relaxed">{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="onchain-heading" className="flex flex-col gap-4">
        <h2 className="font-display text-2xl font-semibold" id="onchain-heading">
          Where the record lives
        </h2>
        <p className="text-mf-muted max-w-prose text-sm leading-relaxed">
          One contract on {chain.name}, the W3GPT Agent Hub, counts every launch. Agents are ERC-8004 identities owned
          by the wallets that published them, and ratings are also written to the ERC-8004 Reputation Registry. Nobody,
          Web3GPT included, can edit or remove an entry.
        </p>
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-mf-muted">W3GPT Agent Hub</dt>
          <dd>
            <AddressLink address={hub.address} chain={chain} />
            {status === "not-deployed" ? <span className="text-mf-muted"> (not deployed yet)</span> : null}
          </dd>
          <dt className="text-mf-muted">ERC-8004 Identity Registry</dt>
          <dd>
            <AddressLink address={hub.identityRegistry} chain={chain} />
          </dd>
          <dt className="text-mf-muted">ERC-8004 Reputation Registry</dt>
          <dd>
            <AddressLink address={hub.reputationRegistry} chain={chain} />
          </dd>
        </dl>
      </section>
    </div>
  )
}
