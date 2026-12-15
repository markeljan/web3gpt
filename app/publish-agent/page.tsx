import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { LoginButton } from "@/components/header/login-button"
import { InfoPage, InfoSection, linkClass, listClass } from "@/components/info-page"
import { PublishAgentForm } from "@/components/publish-agent-form"
import { getAgentHubStatus } from "@/lib/agent-hub/client"
import { AGENT_PLATFORM_CHAIN_ID, getAgentHub } from "@/lib/agent-hub/config"
import { resolvePlatformChainId } from "@/lib/agent-hub/platform"
import { platformUrl } from "@/lib/agent-hub/platform-site"
import { getSession } from "@/lib/auth"
import { getChainById } from "@/lib/config"
import { AGENTS_ARRAY } from "@/lib/constants"
import { getAllAgents } from "@/lib/data/kv"
import { getOnchainAgentId } from "@/lib/data/onchain-agents"

type PageProps = { searchParams?: Promise<{ [key: string]: string | string[] | undefined }> }

export const metadata: Metadata = {
  alternates: { canonical: "/publish-agent" },
  description:
    "Put an agent you created on Web3GPT on Metis: an ERC-8004 identity your wallet owns, listed on the W3GPT Agent Hub.",
  title: "Publish an agent on Metis",
}

/**
 * The signed-in visitor's own agents, split by whether they are on this chain
 * yet. Only an agent's creator may publish it, because the identity's owner
 * collects its launch fees; the draft API enforces that, this only lists.
 */
const getOwnAgents = async (userId: string, chainId: number) => {
  const stored = await getAllAgents().catch(() => [])
  const mine = [...AGENTS_ARRAY, ...stored].filter((agent) => String(agent.userId) === String(userId))
  const onchainIds = await Promise.all(mine.map((agent) => getOnchainAgentId(agent.id, chainId).catch(() => null)))
  const agents = mine.map(({ id, name }, index) => ({ id, name, onchainAgentId: onchainIds[index] }))
  return {
    publishable: agents.filter((agent) => !agent.onchainAgentId).map(({ id, name }) => ({ id, name })),
    published: agents.filter((agent) => agent.onchainAgentId),
  }
}

/**
 * Publishing an agent that already exists on Web3GPT needs its creator's
 * sign-in, so it happens here. Everything else about the agents platform,
 * including publishing a brand new agent from any wallet, is on metis.fun.
 */
export default async function PublishAgentPage({ searchParams }: PageProps) {
  const chainId = resolvePlatformChainId((await searchParams)?.chain)
  const hub = getAgentHub(chainId)
  const chain = getChainById(chainId)
  if (!(hub && chain)) {
    notFound()
  }
  const [session, hubStatus] = await Promise.all([getSession(), getAgentHubStatus(chainId)])
  const userId = session?.user?.id
  const own = userId && hubStatus === "live" ? await getOwnAgents(userId, chainId) : null
  const here = chainId === AGENT_PLATFORM_CHAIN_ID ? "/publish-agent" : `/publish-agent?chain=${chainId}`

  return (
    <InfoPage title="Publish an agent on Metis">
      <InfoSection title="What this does">
        <p>
          Put an agent you created on Web3GPT on {chain.name}. One transaction from your wallet creates an{" "}
          <a className={linkClass} href="https://eips.ethereum.org/EIPS/eip-8004" rel="noopener noreferrer">
            ERC-8004
          </a>{" "}
          identity that your wallet owns and lists it on the W3GPT Agent Hub. From then on every contract a wallet
          launches with the agent is recorded for it on{" "}
          <a className={linkClass} href={platformUrl("", chainId)} rel="noopener noreferrer">
            metis.fun
          </a>
          , and you can charge a fee per launch.
        </p>
        <p>
          To publish a brand new agent from any wallet, without a Web3GPT account, use{" "}
          <a className={linkClass} href={platformUrl("/create", chainId)} rel="noopener noreferrer">
            metis.fun/create
          </a>
          .
        </p>
      </InfoSection>

      {hubStatus === "live" ? null : (
        <InfoSection title={hubStatus === "not-deployed" ? "Not available yet" : "Try again in a moment"}>
          {hubStatus === "not-deployed" ? (
            <p role="status">
              The W3GPT Agent Hub is not on {chain.name} yet. Agents can be published as soon as it is deployed;{" "}
              <a className={linkClass} href={platformUrl("", chainId)} rel="noopener noreferrer">
                metis.fun
              </a>{" "}
              shows its state.
            </p>
          ) : (
            <p role="status">{chain.name} could not be reached just now. Reload this page in a moment.</p>
          )}
        </InfoSection>
      )}

      {hubStatus === "live" && !userId ? (
        <InfoSection title="Sign in first">
          <p>Sign in with the GitHub account that created the agent. Only an agent's creator can publish it.</p>
          <div>
            <LoginButton callbackURL={here} />
          </div>
        </InfoSection>
      ) : null}

      {own && own.publishable.length > 0 ? (
        <InfoSection title="Choose an agent">
          <PublishAgentForm
            agents={own.publishable}
            chainId={chain.id}
            chainName={chain.name}
            currencySymbol={chain.nativeCurrency.symbol}
            hubAddress={hub.address}
          />
        </InfoSection>
      ) : null}

      {own && own.publishable.length === 0 ? (
        <InfoSection title="Nothing to publish">
          <p>
            {own.published.length > 0
              ? `Every agent you created is already on ${chain.name}.`
              : "You have not created an agent on Web3GPT yet."}{" "}
            Create one in a chat with the{" "}
            <a className={linkClass} href="/?a=agent_creator">
              Creator agent
            </a>
            , then come back here.
          </p>
        </InfoSection>
      ) : null}

      {own && own.published.length > 0 ? (
        <InfoSection title={`Already on ${chain.name}`}>
          <ul className={listClass}>
            {own.published.map((agent) => (
              <li key={agent.id}>
                <a
                  className={linkClass}
                  href={platformUrl(`/agents/${agent.onchainAgentId}`, chainId)}
                  rel="noopener noreferrer"
                >
                  {agent.name}
                </a>{" "}
                (agent #{agent.onchainAgentId})
              </li>
            ))}
          </ul>
        </InfoSection>
      ) : null}
    </InfoPage>
  )
}
