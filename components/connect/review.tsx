"use client"

import { AlertTriangle, CheckCircle2, FileCheck2, ShieldCheck } from "lucide-react"
import { useRef, useState } from "react"
import type { Hex } from "viem"
import { formatEther } from "viem"
import type { Outcome } from "@/components/connect/status"
import { Pairs, RequestStatus } from "@/components/connect/status"
import { WalletApproval } from "@/components/connect/wallet"
import { Button } from "@/components/ui/button"
import type { review } from "@/lib/connect/deployments"
import { matchesQuote } from "@/lib/connect/transaction"

type Item = Awaited<ReturnType<typeof review>>
const uncertain =
  "The outcome is uncertain. Ask your assistant to check deployment_status with this request ID before taking any further action."

async function digest(value: BufferSource) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", value))
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}
function textDigest(value: string) {
  return digest(new TextEncoder().encode(value))
}

function FileCheck({
  id,
  expected,
  path,
  onChange,
}: {
  id: string
  expected: string
  path?: string
  onChange: (hash: string) => void
}) {
  const round = useRef(0)
  const [message, setMessage] = useState("")
  async function check(getHash: () => Promise<string>) {
    round.current += 1
    const { current } = round
    onChange("")
    setMessage("Checking…")
    const actual = await getHash().catch(() => "")
    if (current !== round.current) {
      return
    }
    onChange(actual)
    setMessage(
      actual === expected
        ? "Source matches."
        : "The source does not match. Check the exact bytes, including line endings."
    )
  }
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 font-medium" htmlFor={id}>
        <FileCheck2 className="text-primary size-5" />
        {path ? <span className="break-all">Compare dependency {path}</span> : "Compare the source you reviewed"}
      </label>
      <p className="text-muted-foreground text-sm">
        Select the exact Solidity file or paste its contents. Your browser checks it locally. Only the digest goes to
        W3GPT.
      </p>
      {path ? <p className="text-muted-foreground font-mono text-xs break-all">SHA-256 {expected}</p> : null}
      <input
        accept=".sol,text/plain"
        className="file:bg-muted w-full cursor-pointer text-sm file:mr-3 file:rounded-md file:border-0 file:px-3 file:py-2"
        id={id}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          check(async () => (file && file.size <= 49_152 ? digest(await file.arrayBuffer()) : ""))
        }}
        type="file"
      />
      <details>
        <summary className="cursor-pointer text-sm underline underline-offset-4">Paste Solidity instead</summary>
        <textarea
          aria-label={path ? `Reviewed source for ${path}` : "Reviewed Solidity source"}
          autoComplete="off"
          className="mt-3 min-h-32 w-full rounded-lg border p-3 font-mono text-xs"
          maxLength={49_152}
          onChange={(e) => {
            const { value } = e.currentTarget
            check(() => textDigest(value))
          }}
          spellCheck={false}
        />
      </details>
      <p aria-live="polite" className="text-sm">
        {message}
      </p>
    </div>
  )
}
function ArgsCheck({ expected, onChange }: { expected: string; onChange: (hash: string) => void }) {
  const round = useRef(0)
  const [status, setStatus] = useState("")
  async function compare(value: string) {
    round.current += 1
    const { current } = round
    onChange("")
    try {
      const parsed: unknown = JSON.parse(value)
      if (!(Array.isArray(parsed) && parsed.every((arg) => typeof arg === "string"))) {
        throw new Error("Expected strings")
      }
      const actual = await textDigest(JSON.stringify(parsed))
      if (round.current !== current) {
        return
      }
      onChange(actual)
      setStatus(actual === expected ? "Arguments match." : "The arguments do not match.")
    } catch {
      setStatus("Use a JSON array of strings.")
    }
  }
  return (
    <div className="space-y-2">
      <label className="text-sm font-medium" htmlFor="constructor-args">
        Enter the reviewed constructor arguments in order
      </label>
      <input
        autoComplete="off"
        className="w-full rounded-lg border p-3 font-mono text-sm"
        id="constructor-args"
        maxLength={20_000}
        onChange={(e) => compare(e.currentTarget.value)}
        placeholder={'["41"]'}
        spellCheck={false}
      />
      <p aria-live="polite" className="text-sm">
        {status}
      </p>
    </div>
  )
}

export function Review({ item }: { item: Item }) {
  const { artifact, quote, network } = item
  const publishing = item.action === "verify"
  const wallet = !publishing && item.signer === "wallet"
  const [walletData, setWalletData] = useState<Hex>()
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState(false)
  const [sourceHash, setSourceHash] = useState("")
  const dependencies = artifact.dependencies ?? []
  const [dependencyHashes, setDependencyHashes] = useState<Record<string, string>>({})
  const [argsHash, setArgsHash] = useState<string>(artifact.argumentCount === 0 ? artifact.constructorArgsSha256 : "")
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const matches =
    dependencies.every((file) => dependencyHashes[file.path] === file.sha256) &&
    sourceHash === artifact.sourceSha256 &&
    argsHash === artifact.constructorArgsSha256
  const canApprove = checked && matches && item.enabled && !busy
  async function submit(decision: "approve" | "decline") {
    if (busy || (decision === "approve" && !canApprove)) {
      return
    }
    setBusy(true)
    try {
      const response = await fetch("/connect/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deploymentId: item.deploymentId,
          action: item.action,
          digest: item.digest,
          challenge: item.challenge,
          decision,
          ...(decision === "approve"
            ? {
                sourceSha256: sourceHash,
                constructorArgsSha256: argsHash,
                dependencyHashes: dependencies.map((d) => dependencyHashes[d.path]),
              }
            : {}),
        }),
      })
      const result: Outcome & { data?: Hex } = await response.json()
      if (
        response.ok &&
        wallet &&
        result.status === "awaiting_signature" &&
        result.data &&
        matchesQuote(quote, result.data)
      ) {
        setWalletData(result.data)
        return
      }
      setOutcome(result.status || result.message ? result : { message: uncertain })
    } catch {
      setOutcome({ message: uncertain })
    } finally {
      setBusy(false)
    }
  }
  if (outcome) {
    return <RequestStatus id={item.deploymentId} outcome={outcome} />
  }
  if (walletData) {
    return <WalletApproval data={walletData} item={item} />
  }
  const deployAction = wallet ? "Approve and continue to wallet" : "Approve and send"
  const action = publishing ? "Publish source" : deployAction
  const signerWarning = wallet
    ? "Only continue if this is your own disposable testnet account. Your wallet pays gas and calls the constructor. After signing you must choose whether to broadcast. Bytecode and arguments become public when sent."
    : "W3GPT’s testnet account will sign once and pay gas. It will be the constructor caller. Never grant this account control over assets. Bytecode and arguments become public."
  const providerName = item.verificationProvider === "sourcify" ? "Sourcify" : "Etherscan"
  const warning = publishing
    ? `This will permanently release all source files and compiler settings to ${providerName}. Public data can be copied by other explorers. A match does not establish security.`
    : signerWarning
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-2">
        <ShieldCheck className="text-primary size-8" />
        <h1 className="text-2xl font-semibold tracking-tight">
          {publishing ? "Review source publication" : "Review testnet deployment"}
        </h1>
        <p className="text-muted-foreground text-sm">Review expires at {new Date(item.expiresAt).toUTCString()}.</p>
      </div>
      <div className="flex items-start gap-3 rounded-xl bg-amber-50 p-4 text-sm leading-6 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
        <AlertTriangle aria-hidden className="mt-1 size-4 shrink-0" />
        {warning}
      </div>
      <section className="rounded-xl border p-4">
        <h2 className="mb-2 font-semibold">
          {artifact.contractName} · {network.name}
        </h2>
        <Pairs
          entries={{
            "Chain ID": String(quote.chainId),
            "Signing account": quote.account,
            ...(item.sponsor === "w3gpt" ? { "Gas sponsor": "W3GPT shared agent deployer · Sepolia" } : {}),
            "Contract address": quote.expectedAddress,
            "Max network cost": `${formatEther(BigInt(quote.maxCostWei))} ${network.symbol} (${quote.maxCostWei} wei)`,
            "Transaction type": "EIP-1559 creation · 0 wei",
            "Gas limit": quote.gas,
            "Fee cap (wei per gas)": quote.maxFeePerGas,
            "Tip cap (wei per gas)": quote.maxPriorityFeePerGas,
            Nonce: String(quote.nonce),
            Compiler: artifact.compilerVersion,
            "Passed checks": String(item.testsPassed),
            "Source SHA-256": artifact.sourceSha256,
            Artifact: artifact.artifactId,
            "Creation input hash": artifact.initCodeHash,
            ...(item.transactionHash ? { Transaction: item.transactionHash } : {}),
          }}
        />
        <details className="border-t pt-3">
          <summary className="cursor-pointer text-sm font-medium">All transaction and build hashes</summary>
          <Pairs
            entries={{
              Request: item.deploymentId,
              Plan: item.digest,
              "Unsigned transaction": quote.unsignedTxHash,
              "Compiler input": artifact.compilerInputSha256,
              "Constructor inputs": artifact.constructorArgsSha256,
              "Creation bytecode": artifact.creationBytecodeHash,
              [artifact.hasImmutables ? "Runtime bytecode without immutables" : "Runtime bytecode"]:
                artifact.runtimeBytecodeHash,
              Tests: item.testId,
            }}
          />
        </details>
      </section>
      <FileCheck expected={artifact.sourceSha256} id="review-source" onChange={setSourceHash} />
      {dependencies.map((file, index) => (
        <FileCheck
          expected={file.sha256}
          id={`dependency-${index}`}
          key={file.path}
          onChange={(value) => setDependencyHashes((previous) => ({ ...previous, [file.path]: value }))}
          path={file.path}
        />
      ))}
      {artifact.argumentCount > 0 ? (
        <ArgsCheck expected={artifact.constructorArgsSha256} onChange={setArgsHash} />
      ) : null}
      {matches ? (
        <p className="flex items-center gap-2 text-sm text-green-800 dark:text-green-300">
          <CheckCircle2 className="size-4" />
          Review inputs match the build.
        </p>
      ) : null}
      <label className="flex items-start gap-3 text-sm leading-6">
        <input
          checked={checked}
          className="accent-primary mt-1 size-4 shrink-0"
          onChange={(e) => setChecked(e.currentTarget.checked)}
          type="checkbox"
        />
        {publishing
          ? "I have the right to publish this source and agree to make it public."
          : "I approve this exact artifact, chain, signer, transaction and maximum cost."}
      </label>
      {item.enabled ? null : <p className="text-destructive text-sm">This action is disabled on this deployment.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          className="h-11 bg-green-700 text-white hover:bg-green-800"
          disabled={!canApprove}
          onClick={() => submit("approve")}
          type="button"
        >
          {action}
        </Button>
        <Button className="h-11" disabled={busy} onClick={() => submit("decline")} type="button" variant="outline">
          Decline
        </Button>
        {busy ? (
          <span className="text-sm" role="status">
            Recording decision…
          </span>
        ) : null}
      </div>
    </div>
  )
}
