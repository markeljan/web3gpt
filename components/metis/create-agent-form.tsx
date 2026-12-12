"use client"

import Link from "next/link"
import type { FormEvent } from "react"
import { useState } from "react"
import { toast } from "sonner"
import type { Address, Hash } from "viem"
import { parseEther } from "viem"
import { useAccount, useWriteContract } from "wagmi"
import { ConnectButton } from "@/components/connect-button"
import { useHubWrite } from "@/components/metis/use-hub-write"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { AGENT_INPUT_LIMITS } from "@/lib/agent-hub/agent-input"

type Published = { agentId: string; onchainAgentId: string }
/** A registration that is on-chain but not yet recorded by Web3GPT, kept so recording can be retried. */
type Unrecorded = { agentId: string; txHash: Hash }
type ExistingAgent = { id: string; name: string }

const NEW_AGENT = ""
const MAX_FEE = 1_000_000
const FEE_REGEX = /^\d+(?:\.\d{1,18})?$/u

const postJson = async <T,>(url: string, body: unknown): Promise<T> => {
  const response = await fetch(url, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  })
  const result = (await response.json()) as T & { error?: string }
  if (!response.ok) {
    throw new Error(result.error || "The request failed")
  }
  return result
}

const fieldClass = "border-mf-line bg-mf-surface text-mf-ink"

/**
 * Publishes an agent: reserves it on the server, has the wallet register it on
 * the W3GPT Agent Hub (one transaction), then asks the server to read that
 * registration back from the chain and make the agent public.
 */
export function CreateAgentForm({
  agentPath,
  chainId,
  chainName,
  chatPath,
  currencySymbol,
  existingAgents,
  hubAddress,
}: {
  /** Where an agent's page lives; the on-chain id is appended. */
  agentPath: { prefix: string; suffix: string }
  chainId: number
  chainName: string
  /** Where a chat with an agent opens; the agent id is appended. */
  chatPath: string
  currencySymbol: string
  /** Web3GPT agents the signed-in visitor created and has not put on this chain yet. */
  existingAgents: ExistingAgent[]
  hubAddress: Address
}) {
  const { address } = useAccount()
  const { writeContractAsync } = useWriteContract()
  const { isPending, run } = useHubWrite(chainId)
  const [existingId, setExistingId] = useState(NEW_AGENT)
  const [fee, setFee] = useState("0")
  const [isWorking, setIsWorking] = useState(false)
  const [published, setPublished] = useState<Published | null>(null)
  const [unrecorded, setUnrecorded] = useState<Unrecorded | null>(null)
  const isNew = existingId === NEW_AGENT
  const busy = isWorking || isPending

  const record = async ({ agentId, txHash }: Unrecorded) => {
    try {
      const result = await postJson<{ onchainAgentId: string }>("/api/metis/agents/claim", { agentId, chainId, txHash })
      setUnrecorded(null)
      setPublished({ agentId, onchainAgentId: result.onchainAgentId })
      toast.success("Agent published")
    } catch (error) {
      setUnrecorded({ agentId, txHash })
      toast.error(error instanceof Error ? error.message : "Recording the registration failed")
    }
  }

  const publish = async (form: FormData) => {
    if (!address) {
      toast.error("Connect a wallet first")
      return
    }
    if (!(FEE_REGEX.test(fee) && Number(fee) <= MAX_FEE)) {
      toast.error(`Enter the fee as a number of ${currencySymbol}, for example 0 or 0.05`)
      return
    }
    const draft = await postJson<{ agentId: string; agentUri: string }>("/api/metis/agents/draft", {
      chainId,
      ownerAddress: address,
      ...(isNew
        ? {
            creator: form.get("creator"),
            description: form.get("description"),
            imageUrl: form.get("imageUrl"),
            instructions: form.get("instructions"),
            name: form.get("name"),
          }
        : { agentId: existingId }),
    })
    const receipt = await run(
      () =>
        writeContractAsync({
          abi: agentHubAbi,
          address: hubAddress,
          args: [draft.agentUri, parseEther(fee)],
          chainId,
          functionName: "registerAgent",
        }),
      { refresh: false }
    )
    if (receipt) {
      await record({ agentId: draft.agentId, txHash: receipt.transactionHash })
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setIsWorking(true)
    try {
      await publish(form)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Publishing failed")
    } finally {
      setIsWorking(false)
    }
  }

  if (published) {
    return (
      <div className="border-mf-line bg-mf-surface max-w-prose rounded-md border p-5" role="status">
        <h2 className="font-display text-xl font-semibold">Published as agent #{published.onchainAgentId}</h2>
        <p className="text-mf-muted mt-2 text-sm leading-relaxed">
          Your wallet owns the agent's identity on {chainName}. Launches made with it are credited to it from now on.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button asChild className="bg-mf-deep text-mf-on-deep hover:bg-mf-deep/90">
            <Link href={`${agentPath.prefix}${published.onchainAgentId}${agentPath.suffix}`}>
              Open the agent's page
            </Link>
          </Button>
          <Button asChild className="border-mf-line" variant="outline">
            <a href={`${chatPath}${encodeURIComponent(published.agentId)}`}>Chat with it</a>
          </Button>
        </div>
      </div>
    )
  }

  if (unrecorded) {
    return (
      <div className="border-mf-line bg-mf-surface max-w-prose rounded-md border p-5" role="alert">
        <h2 className="font-display text-xl font-semibold">Registered on-chain, not recorded yet</h2>
        <p className="text-mf-muted mt-2 text-sm leading-relaxed">
          The transaction confirmed, but Web3GPT could not read it back. Nothing is lost: record it again within the
          hour.
        </p>
        <Button
          className="bg-mf-deep text-mf-on-deep hover:bg-mf-deep/90 mt-4"
          disabled={busy}
          onClick={async () => {
            setIsWorking(true)
            await record(unrecorded)
            setIsWorking(false)
          }}
        >
          Record the registration
        </Button>
      </div>
    )
  }

  return (
    <form className="flex max-w-prose flex-col gap-5" onSubmit={handleSubmit}>
      {existingAgents.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor="existing-agent">Agent</Label>
          <select
            className={`${fieldClass} h-10 rounded-md border px-3 text-sm`}
            id="existing-agent"
            onChange={(event) => setExistingId(event.target.value)}
            value={existingId}
          >
            <option value={NEW_AGENT}>A new agent</option>
            {existingAgents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name} (already on Web3GPT)
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {isNew ? (
        <>
          <div className="flex flex-col gap-2">
            <Label htmlFor="agent-name">Name</Label>
            <Input
              className={fieldClass}
              id="agent-name"
              maxLength={AGENT_INPUT_LIMITS.nameMax}
              minLength={AGENT_INPUT_LIMITS.nameMin}
              name="name"
              placeholder="Vault Builder"
              required
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="agent-description">What it does</Label>
            <Input
              className={fieldClass}
              id="agent-description"
              maxLength={AGENT_INPUT_LIMITS.descriptionMax}
              name="description"
              placeholder="Writes and explains ERC-4626 vaults for Metis"
              required
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="agent-instructions">Instructions</Label>
            <Textarea
              className={`${fieldClass} min-h-40`}
              id="agent-instructions"
              maxLength={AGENT_INPUT_LIMITS.instructionsMax}
              minLength={AGENT_INPUT_LIMITS.instructionsMin}
              name="instructions"
              placeholder="You are a Solidity engineer who specialises in tokenised vaults. Ask for the asset and the fee model before writing code..."
              required
            />
            <p className="text-mf-muted text-xs leading-relaxed">
              How the agent behaves in a chat. Every agent can write, compile and deploy Solidity and resolve names.
              Instructions are not shown on public pages.
            </p>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="agent-image">Picture URL (optional)</Label>
              <Input
                className={fieldClass}
                id="agent-image"
                maxLength={AGENT_INPUT_LIMITS.imageUrlMax}
                name="imageUrl"
                placeholder="https://"
                type="url"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="agent-creator">Your name (optional)</Label>
              <Input
                className={fieldClass}
                id="agent-creator"
                maxLength={AGENT_INPUT_LIMITS.creatorMax}
                name="creator"
                placeholder="Shown as the creator"
              />
            </div>
          </div>
        </>
      ) : null}

      <div className="flex flex-col gap-2">
        <Label htmlFor="agent-fee">Fee per launch, in {currencySymbol}</Label>
        <Input
          className={`${fieldClass} sm:max-w-48`}
          id="agent-fee"
          inputMode="decimal"
          onChange={(event) => setFee(event.target.value.trim())}
          value={fee}
        />
        <p className="text-mf-muted text-xs leading-relaxed">
          Paid to you by each wallet that launches a contract with this agent. Leave it at 0 for a free agent; you can
          change it later.
        </p>
      </div>

      <div className="border-mf-line flex flex-wrap items-center gap-4 border-t pt-5">
        {address ? (
          <Button className="bg-mf-deep text-mf-on-deep hover:bg-mf-deep/90" disabled={busy} type="submit">
            {busy ? "Publishing" : "Publish agent"}
          </Button>
        ) : (
          <ConnectButton />
        )}
        <p className="text-mf-muted min-w-0 flex-1 basis-64 text-xs leading-relaxed">
          One transaction from your wallet on {chainName}. It creates an ERC-8004 identity that your wallet owns and
          lists it on the hub. You pay the network fee only.
        </p>
      </div>
    </form>
  )
}
