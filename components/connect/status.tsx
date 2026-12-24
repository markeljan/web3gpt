import { ExternalLink, RefreshCw } from "lucide-react"
import { formatEther } from "viem"
import { Button } from "@/components/ui/button"

export type Outcome = {
  status?: string
  expiryReason?: "nonce_changed" | "gas_limit_exceeded" | "fee_cap_exceeded"
  expiresAt?: number
  verification?: string
  verificationProvider?: string | null
  message?: string
  network?: { name: string; symbol: string; chainId: number }
  artifact?: { contractName: string }
  transactionUrl?: string
  transactionHash?: string
  address?: string
  blockNumber?: string
  confirmations?: string
  costWei?: string
  explorerUrl?: string
  sourceUrl?: string
}

export function Pairs({ entries }: { entries: Record<string, string> }) {
  return (
    <dl className="divide-y">
      {Object.entries(entries).map(([name, value]) => (
        <div className="grid gap-1 py-2 text-sm sm:grid-cols-[11rem_1fr] sm:gap-4" key={name}>
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="font-mono text-xs leading-5 break-all">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function ExplorerLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      className="inline-flex items-center gap-1 text-sm underline underline-offset-4"
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {children}
      <ExternalLink aria-hidden className="size-3.5" />
    </a>
  )
}

function StatusHeading({ outcome }: { outcome: Outcome }) {
  const { network, status } = outcome
  const quoteClosed = status === "expired" && outcome.expiryReason && !outcome.transactionHash
  return (
    <>
      <div className="space-y-1">
        {network ? (
          <p className="text-muted-foreground text-sm">
            {network.name} · Chain {network.chainId}
          </p>
        ) : null}
        <h1 className="text-xl font-semibold">{quoteClosed ? "Quote expired before signing" : "Request status"}</h1>
      </div>
      {outcome.message ? <p>{outcome.message}</p> : null}
      {status === "expired" && !outcome.message ? (
        <p>This review has closed. Check the original request with your assistant before requesting a new estimate.</p>
      ) : null}
      {status === "awaiting_approval" && outcome.expiresAt ? (
        <p>Review open until {new Date(outcome.expiresAt).toUTCString()}. Refreshing this page cannot approve it.</p>
      ) : null}
      {status === "awaiting_signature" ? (
        <p>
          Only the original approval page can finish signing and broadcast. W3GPT has no recorded submission. Check this
          request again before taking any other action.
        </p>
      ) : null}
    </>
  )
}

export function RequestStatus({ id, outcome }: { id: string; outcome: Outcome }) {
  const { network, status, verification } = outcome
  const confirmed = status === "confirmed"
  const matched = confirmed && verification === "verified"
  const pending = status === "pending" || status === "unknown"
  return (
    <div aria-live="polite" className="mx-auto max-w-2xl space-y-5 rounded-2xl border p-5 sm:p-6">
      <StatusHeading outcome={outcome} />
      <Pairs
        entries={{
          Request: id,
          ...(outcome.artifact ? { Contract: outcome.artifact.contractName } : {}),
          ...(status ? { Deployment: status } : {}),
          ...(confirmed && verification ? { "Source verification": verification } : {}),
          ...(confirmed && outcome.verificationProvider
            ? { "Verification provider": outcome.verificationProvider }
            : {}),
          ...(outcome.transactionHash ? { Transaction: outcome.transactionHash } : {}),
          ...(confirmed && outcome.address ? { Address: outcome.address } : {}),
          ...(confirmed && outcome.blockNumber ? { "Receipt block": outcome.blockNumber } : {}),
          ...(confirmed && outcome.confirmations ? { Confirmations: outcome.confirmations } : {}),
          ...(confirmed && network && outcome.costWei
            ? { "Network cost": `${formatEther(BigInt(outcome.costWei))} ${network.symbol}` }
            : {}),
        }}
      />
      {outcome.transactionUrl ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <ExplorerLink href={outcome.transactionUrl}>View transaction on explorer</ExplorerLink>
          {confirmed && outcome.explorerUrl ? (
            <ExplorerLink href={outcome.explorerUrl}>View contract</ExplorerLink>
          ) : null}
          {matched && outcome.sourceUrl ? (
            <ExplorerLink href={outcome.sourceUrl}>View verified source</ExplorerLink>
          ) : null}
        </div>
      ) : null}
      {matched ? (
        <p className="rounded-lg bg-green-50 px-4 py-3 text-sm text-green-950 dark:bg-green-950 dark:text-green-100">
          Published source and deployed bytecode matched. This does not establish security. No audit was performed.
        </p>
      ) : null}
      {pending ? (
        <p className="text-sm" role="status">
          The receipt is unconfirmed. Check again with the same request ID. Never repeat an uncertain send.
        </p>
      ) : null}
      <div className="space-y-3 border-t pt-4">
        <Button asChild className="h-10 gap-2" variant="outline">
          <a href={`/connect?status=${id}`}>
            <RefreshCw aria-hidden className="size-4" />
            Refresh status
          </a>
        </Button>
        <p className="text-muted-foreground text-sm">
          Refreshing only reads this request. You can also ask your assistant to check <code>deployment_status</code>{" "}
          with this ID.
        </p>
      </div>
    </div>
  )
}
