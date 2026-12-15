"use client"

import { useRouter } from "next/navigation"
import type { FormEvent } from "react"
import { useState } from "react"
import { toast } from "sonner"
import type { Address, Hash } from "viem"
import { parseEther } from "viem"
import { useAccount, useWriteContract } from "wagmi"
import { ConnectButton } from "@/components/connect-button"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { platformUrl } from "@/lib/agent-hub/platform-site"
import { useHubWrite } from "@/lib/hooks/use-hub-write"

type Published = { agentId: string; name: string; onchainAgentId: string }
/** A registration that is on-chain but not yet recorded here, kept so recording can be retried. */
type Unrecorded = { agentId: string; name: string; txHash: Hash }
type PublishableAgent = { id: string; name: string }

const MAX_FEE = 1_000_000
const FEE_REGEX = /^\d+(?:\.\d{1,18})?$/u

const postJson = async <T,>(url: string, body: unknown): Promise<T> => {
  const response = await fetch(url, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  })
  const result = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) {
    throw new Error(result.error || "The request failed. Try again in a moment.")
  }
  return result
}

/**
 * Puts an agent its creator already has on Web3GPT on-chain: reserves it on the
 * server (which checks the signed-in account created it), has the wallet
 * register it on the W3GPT Agent Hub (one transaction), then asks the server to
 * read that registration back from the chain and link the two.
 */
export function PublishAgentForm({
  agents,
  chainId,
  chainName,
  currencySymbol,
  hubAddress,
}: {
  /** Agents the signed-in visitor created that are not on this chain yet. Never empty. */
  agents: PublishableAgent[]
  chainId: number
  chainName: string
  currencySymbol: string
  hubAddress: Address
}) {
  const router = useRouter()
  const { address } = useAccount()
  const { writeContractAsync } = useWriteContract()
  const { gasLimit, isPending, run } = useHubWrite(chainId)
  const [selectedId, setSelectedId] = useState("")
  const [fee, setFee] = useState("0")
  const [isWorking, setIsWorking] = useState(false)
  const [published, setPublished] = useState<Published | null>(null)
  const [unrecorded, setUnrecorded] = useState<Unrecorded | null>(null)
  // The list shrinks after a publish, so a remembered choice may be gone.
  const selected = agents.find((agent) => agent.id === selectedId) ?? agents[0]
  const busy = isWorking || isPending

  const record = async ({ agentId, name, txHash }: Unrecorded) => {
    try {
      const result = await postJson<{ onchainAgentId: string }>("/api/metis/agents/claim", { agentId, chainId, txHash })
      setUnrecorded(null)
      setPublished({ agentId, name, onchainAgentId: String(result.onchainAgentId) })
      toast.success("Agent published")
    } catch (error) {
      setUnrecorded({ agentId, name, txHash })
      toast.error(error instanceof Error ? error.message : "Recording the registration failed")
    }
  }

  const publish = async () => {
    if (!address) {
      toast.error("Connect a wallet first")
      return
    }
    if (!(FEE_REGEX.test(fee) && Number(fee) <= MAX_FEE)) {
      toast.error(`Enter the fee as a number of ${currencySymbol}, for example 0 or 0.05`)
      return
    }
    const { id: agentId, name } = selected
    const draft = await postJson<{ agentId: string; agentUri: string }>("/api/metis/agents/draft", {
      agentId,
      chainId,
      ownerAddress: address,
    })
    const receipt = await run(async () => {
      const call = {
        abi: agentHubAbi,
        address: hubAddress,
        args: [draft.agentUri, parseEther(fee)],
        functionName: "registerAgent",
      } as const
      return writeContractAsync({ ...call, chainId, gas: await gasLimit(call) })
    })
    if (receipt) {
      await record({ agentId: draft.agentId, name, txHash: receipt.transactionHash })
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setIsWorking(true)
    try {
      await publish()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Publishing failed")
    } finally {
      setIsWorking(false)
    }
  }

  if (published) {
    return (
      <div className="bg-card rounded-md border p-5" role="status">
        <h3 className="text-base font-semibold">
          {published.name} is agent #{published.onchainAgentId} on {chainName}
        </h3>
        <p className="text-muted-foreground mt-2">
          Your wallet owns its identity. Launches made with it are credited to it from now on.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button asChild>
            <a
              href={platformUrl(`/agents/${published.onchainAgentId}`, chainId)}
              rel="noopener noreferrer"
              target="_blank"
            >
              Open its page on metis.fun
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href={`/?a=${encodeURIComponent(published.agentId)}`}>Chat with it</a>
          </Button>
          <Button
            onClick={() => {
              setPublished(null)
              setSelectedId("")
              // The page lists what is left to publish; ask the server for it again.
              router.refresh()
            }}
            variant="ghost"
          >
            Publish another
          </Button>
        </div>
      </div>
    )
  }

  if (unrecorded) {
    return (
      <div className="bg-card rounded-md border p-5" role="alert">
        <h3 className="text-base font-semibold">Registered on-chain, not recorded yet</h3>
        <p className="text-muted-foreground mt-2">
          The transaction confirmed, but Web3GPT could not read it back. Nothing is lost: record it again within the
          hour.
        </p>
        <Button
          className="mt-4"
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
    <form className="flex flex-col gap-5" onSubmit={handleSubmit}>
      <div className="flex flex-col gap-2">
        <Label htmlFor="publish-agent">Agent</Label>
        <select
          className="border-input bg-background h-10 rounded-md border px-3 text-sm"
          id="publish-agent"
          onChange={(event) => setSelectedId(event.target.value)}
          value={selected.id}
        >
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="publish-fee">Fee per launch, in {currencySymbol}</Label>
        <Input
          className="sm:max-w-48"
          id="publish-fee"
          inputMode="decimal"
          onChange={(event) => setFee(event.target.value.trim())}
          value={fee}
        />
        <p className="text-muted-foreground text-xs">
          Paid to you by each wallet that launches a contract with this agent. Leave it at 0 for a free agent; you can
          change it later on metis.fun.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-4 border-t pt-5">
        {address ? (
          <Button disabled={busy} type="submit">
            {busy ? "Publishing" : "Publish agent"}
          </Button>
        ) : (
          <ConnectButton />
        )}
        <p className="text-muted-foreground min-w-0 flex-1 basis-64 text-xs">
          One transaction from your wallet on {chainName}. It creates an ERC-8004 identity that your wallet owns and
          lists it on the hub. You pay the network fee only.
        </p>
      </div>
    </form>
  )
}
