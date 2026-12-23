"use client"
import { useRef, useState } from "react"
import type { Hex } from "viem"
import { formatEther, keccak256 } from "viem"
import type { Outcome } from "@/components/connect/status"
import { Pairs, RequestStatus } from "@/components/connect/status"
import { Button } from "@/components/ui/button"
import type { review } from "@/lib/connect/deployments"
import type { SignOnlyProvider } from "@/lib/connect/transaction"
import { checkedSignature, requestWalletSignature, walletRequest } from "@/lib/connect/transaction"

type Item = Awaited<ReturnType<typeof review>>
const unknown = "The result is uncertain. Check the original request status before taking any further action."
const noMatch =
  "No matching signature was received. Check the account, testnet, expiry and exact transaction. No broadcast was requested."

function download(item: Item, data: Hex) {
  const file = new Blob([JSON.stringify(walletRequest(item.quote, data), null, 2)], { type: "application/json" })
  const url = URL.createObjectURL(file)
  const link = document.createElement("a")
  link.href = url
  link.download = `w3gpt-${item.deploymentId}-unsigned.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function WalletApproval({ item, data }: { item: Item; data: Hex }) {
  const { quote, network } = item
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [signed, setSigned] = useState<Hex>()
  const [outcome, setOutcome] = useState<Outcome>()
  const sent = useRef(false)
  async function sign(file?: File) {
    if (busy || signed || sent.current) {
      return
    }
    if (Date.now() >= item.expiresAt) {
      setMessage("The review expired. Nothing was sent.")
      return
    }
    setBusy(true)
    setMessage("")
    try {
      if (file) {
        const signature = file.size <= 99_504 ? await checkedSignature(quote, data, (await file.text()).trim()) : null
        if (!signature || Date.now() >= item.expiresAt) {
          setMessage(noMatch)
          return
        }
        setSigned(signature)
        return
      }
      const provider = (window as unknown as { ethereum?: SignOnlyProvider }).ethereum
      if (!provider?.request) {
        setMessage("A sign-only browser wallet is unavailable. You can use the offline file option.")
        return
      }
      const result = await requestWalletSignature(provider, quote, data, item.expiresAt)
      if (!result) {
        setMessage(noMatch)
        return
      }
      setSigned(result)
    } catch {
      setMessage(
        "Signing was declined or unavailable. This flow requires eth_signTransaction. No broadcast was requested."
      )
    } finally {
      setBusy(false)
    }
  }
  async function broadcast() {
    if (!signed || sent.current || busy) {
      return
    }
    if (Date.now() >= item.expiresAt) {
      setMessage("The review expired. W3GPT did not send the transaction.")
      return
    }
    sent.current = true
    setBusy(true)
    try {
      const response = await fetch("/connect/broadcast", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          deploymentId: item.deploymentId,
          digest: item.digest,
          challenge: item.challenge,
          signedTransaction: signed,
        }),
      })
      const result: Outcome = await response.json()
      setOutcome(result.status || result.message ? result : { message: unknown })
    } catch {
      setOutcome({ message: unknown })
    } finally {
      setBusy(false)
      setSigned(undefined)
    }
  }
  if (outcome) {
    return <RequestStatus id={item.deploymentId} outcome={outcome} />
  }
  return (
    <section className="mx-auto max-w-2xl space-y-5 rounded-2xl border p-5 sm:p-6">
      <h1 className="text-xl font-semibold">{signed ? "Confirm broadcast" : "Sign with your testnet wallet"}</h1>
      <p className="text-muted-foreground text-sm leading-relaxed">
        Only use a disposable account you control. Your account pays gas and calls the constructor. Review expires at{" "}
        {new Date(item.expiresAt).toUTCString()}. Keep this page open.
      </p>
      <Pairs
        entries={{
          Contract: item.artifact.contractName,
          Testnet: `${network.name} (${quote.chainId})`,
          Account: quote.account,
          "Contract address": quote.expectedAddress,
          "Maximum cost": `${formatEther(BigInt(quote.maxCostWei))} ${network.symbol}`,
          "Creation value": "0 wei",
          Nonce: String(quote.nonce),
          "Gas limit": quote.gas,
          "Maximum fee per gas": `${quote.maxFeePerGas} wei`,
          "Maximum priority fee": `${quote.maxPriorityFeePerGas} wei`,
          Artifact: item.artifact.artifactId,
          "Unsigned transaction": quote.unsignedTxHash,
          ...(signed ? { "Signed transaction": keccak256(signed) } : {}),
        }}
      />
      {signed ? (
        <div className="space-y-3">
          <p className="text-sm leading-relaxed">
            The signed transaction matches your approval. Sending it will publish the bytecode and constructor data.
            W3GPT will submit it once.
          </p>
          <Button className="h-11" disabled={busy} onClick={broadcast} type="button">
            {busy ? "Submitting…" : "Broadcast this exact transaction"}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm">
            Choose the account and chain shown above in a wallet supporting <code>eth_signTransaction</code>. W3GPT
            checks every field before offering to broadcast.
          </p>
          <Button className="h-11" disabled={busy} onClick={() => sign()} type="button">
            {busy ? "Checking…" : "Request wallet signature"}
          </Button>
          <details className="space-y-3 border-t pt-4">
            <summary className="cursor-pointer text-sm font-medium">Use an offline signer</summary>
            <p className="text-muted-foreground text-sm leading-relaxed">
              Sign the unsigned JSON with an independent testnet signer. Import only the signed EIP-1559 hex transaction
              as a plain text file. Never select a keystore, recovery phrase or private key. Keep the signed bytes
              private. Anyone with them can broadcast.
            </p>
            <Button disabled={busy} onClick={() => download(item, data)} type="button" variant="outline">
              Download unsigned JSON
            </Button>
            <label className="block text-sm font-medium">
              Check signed transaction locally
              <input
                accept=".txt,.hex"
                className="mt-2 block w-full text-sm"
                disabled={busy}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ""
                  if (file) {
                    sign(file)
                  }
                }}
                type="file"
              />
            </label>
          </details>
        </div>
      )}
      {message ? (
        <p className="text-destructive text-sm" role="alert">
          {message}
        </p>
      ) : null}
      <p className="text-muted-foreground text-sm">
        Close the page to stop. W3GPT submits only after you choose to broadcast. An existing signature can still be
        valid outside W3GPT.
      </p>
    </section>
  )
}
