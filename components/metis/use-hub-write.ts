"use client"

import { useRouter } from "next/navigation"
import { useCallback, useState } from "react"
import { toast } from "sonner"
import type { Hash, TransactionReceipt } from "viem"
import { useAccount, usePublicClient, useSwitchChain } from "wagmi"

const firstLine = (error: unknown) =>
  error instanceof Error ? error.message.split("\n")[0] : "The transaction could not be sent"

/**
 * Runs one transaction against the W3GPT Agent Hub from the connected wallet:
 * moves the wallet to the right chain, sends, waits for the receipt and reports
 * each step. Resolves to the receipt, or to null when anything stopped it (the
 * reason has been shown). `refresh` re-reads the page's on-chain data afterwards.
 */
export function useHubWrite(chainId: number) {
  const { address, chainId: walletChainId } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  const publicClient = usePublicClient({ chainId })
  const router = useRouter()
  const [isPending, setIsPending] = useState(false)

  const run = useCallback(
    async (
      send: () => Promise<Hash>,
      { refresh = true, success }: { refresh?: boolean; success?: string } = {}
    ): Promise<TransactionReceipt | null> => {
      if (!(address && publicClient)) {
        toast.error("Connect a wallet first")
        return null
      }
      setIsPending(true)
      const progress = toast.loading("Confirm the transaction in your wallet")
      try {
        if (walletChainId !== chainId) {
          await switchChainAsync({ chainId })
        }
        const hash = await send()
        toast.loading("Waiting for the transaction to confirm", { id: progress })
        const receipt = await publicClient.waitForTransactionReceipt({ hash })
        if (receipt.status !== "success") {
          throw new Error("The transaction reverted")
        }
        if (success) {
          toast.success(success)
        }
        if (refresh) {
          router.refresh()
        }
        return receipt
      } catch (error) {
        toast.error(firstLine(error))
        return null
      } finally {
        toast.dismiss(progress)
        setIsPending(false)
      }
    },
    [address, chainId, publicClient, router, switchChainAsync, walletChainId]
  )

  return { address, isPending, run }
}
