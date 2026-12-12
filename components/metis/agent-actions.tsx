"use client"

import { useState } from "react"
import { toast } from "sonner"
import type { Address } from "viem"
import { isAddressEqual, parseEther } from "viem"
import { useWriteContract } from "wagmi"
import { useHubWrite } from "@/components/metis/use-hub-write"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { formatAmount } from "@/lib/agent-hub/format"

const AMOUNT_REGEX = /^\d+(?:\.\d{1,18})?$/u

const parseAmount = (value: string): bigint | null => (AMOUNT_REGEX.test(value) ? parseEther(value) : null)

/**
 * What a wallet can do with an agent on-chain: anyone can tip it, and its owner
 * can change the launch fee and withdraw what it earned. The hub checks the
 * owner itself; the page only decides which controls to show.
 */
export function AgentActions({
  balance,
  chainId,
  currencySymbol,
  hubAddress,
  onchainAgentId,
  owner,
}: {
  /** Fees and tips not yet withdrawn, in wei. */
  balance: string
  chainId: number
  currencySymbol: string
  hubAddress: Address
  onchainAgentId: string
  owner: Address | null
}) {
  const { writeContractAsync } = useWriteContract()
  const { address, isPending, run } = useHubWrite(chainId)
  const [tip, setTip] = useState("")
  const [fee, setFee] = useState("")
  const agentId = BigInt(onchainAgentId)
  const isOwner = Boolean(address && owner && isAddressEqual(address, owner))
  const contract = { abi: agentHubAbi, address: hubAddress, chainId } as const

  const sendTip = async () => {
    const value = parseAmount(tip)
    if (!value) {
      toast.error(`Enter an amount of ${currencySymbol}, for example 0.1`)
      return
    }
    const receipt = await run(() => writeContractAsync({ ...contract, args: [agentId], functionName: "tip", value }), {
      success: "Tip sent",
    })
    if (receipt) {
      setTip("")
    }
  }

  const changeFee = async () => {
    const value = parseAmount(fee)
    if (value === null) {
      toast.error(`Enter the fee as a number of ${currencySymbol}, for example 0 or 0.05`)
      return
    }
    const receipt = await run(
      () => writeContractAsync({ ...contract, args: [agentId, value], functionName: "setLaunchFee" }),
      { success: "Launch fee changed" }
    )
    if (receipt) {
      setFee("")
    }
  }

  const withdraw = async () => {
    if (!address) {
      return
    }
    await run(() => writeContractAsync({ ...contract, args: [agentId, address], functionName: "withdraw" }), {
      success: "Withdrawn to your wallet",
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Label htmlFor="tip-amount">Tip this agent, in {currencySymbol}</Label>
        <div className="flex flex-wrap gap-3">
          <Input
            className="border-mf-line bg-mf-surface text-mf-ink max-w-40"
            id="tip-amount"
            inputMode="decimal"
            onChange={(event) => setTip(event.target.value.trim())}
            placeholder="0.1"
            value={tip}
          />
          <Button
            className="bg-mf-deep text-mf-on-deep hover:bg-mf-deep/90"
            disabled={isPending || !address}
            onClick={sendTip}
          >
            Send tip
          </Button>
        </div>
        {address ? null : <p className="text-mf-muted text-xs">Connect a wallet to tip.</p>}
      </div>

      {isOwner ? (
        <div className="border-mf-line flex flex-col gap-4 border-t pt-5">
          <p className="text-sm font-medium">Your wallet owns this agent.</p>
          <div className="flex flex-col gap-2">
            <Label htmlFor="new-fee">New fee per launch, in {currencySymbol}</Label>
            <div className="flex flex-wrap gap-3">
              <Input
                className="border-mf-line bg-mf-surface text-mf-ink max-w-40"
                id="new-fee"
                inputMode="decimal"
                onChange={(event) => setFee(event.target.value.trim())}
                placeholder="0"
                value={fee}
              />
              <Button className="border-mf-line" disabled={isPending} onClick={changeFee} variant="outline">
                Change fee
              </Button>
            </div>
          </div>
          <div>
            <Button
              className="border-mf-line"
              disabled={isPending || balance === "0"}
              onClick={withdraw}
              variant="outline"
            >
              {balance === "0" ? "Nothing to withdraw yet" : `Withdraw ${formatAmount(balance)} ${currencySymbol}`}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
