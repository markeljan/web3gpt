"use client"

import { useState } from "react"
import type { Address } from "viem"
import { isAddressEqual } from "viem"
import { useWriteContract } from "wagmi"
import { useHubWrite } from "@/components/metis/use-hub-write"
import { agentHubAbi } from "@/lib/agent-hub/abi"

/** The hub stores 0 to 100; five steps are enough to choose from. */
const SCORES = [20, 40, 60, 80, 100]
/**
 * `rate` also writes to the ERC-8004 Reputation Registry and refuses to run
 * with too little gas left for that, so the limit is set here, not estimated.
 */
const RATE_GAS = 900_000n

/**
 * Lets the wallet that made a launch rate the agent it used, once. Renders
 * nothing for anyone else: the hub would refuse them anyway.
 */
export function RateLaunch({
  chainId,
  hubAddress,
  launcher,
  launchId,
}: {
  chainId: number
  hubAddress: Address
  launcher: Address
  launchId: string
}) {
  const { writeContractAsync } = useWriteContract()
  const { address, isPending, run } = useHubWrite(chainId)
  // The score this wallet just gave, shown until the page has re-read the hub.
  const [given, setGiven] = useState<number | null>(null)
  if (given !== null) {
    return <span className="text-mf-signal">rated {given} of 100</span>
  }
  if (!(address && isAddressEqual(address, launcher))) {
    return null
  }

  const rate = async (score: number) => {
    const receipt = await run(
      () =>
        writeContractAsync({
          abi: agentHubAbi,
          address: hubAddress,
          args: [BigInt(launchId), score],
          chainId,
          functionName: "rate",
          gas: RATE_GAS,
        }),
      { success: "Rating recorded" }
    )
    if (receipt) {
      setGiven(score)
    }
  }

  return (
    <span className="text-mf-ink flex items-center gap-1.5">
      Rate the agent
      {SCORES.map((score) => (
        <button
          aria-label={`Rate ${score} of 100`}
          className="border-mf-line hover:border-mf-blue hover:bg-mf-surface rounded border px-1.5 py-0.5 tabular-nums disabled:opacity-50"
          disabled={isPending}
          key={score}
          onClick={() => rate(score)}
          type="button"
        >
          {score}
        </button>
      ))}
    </span>
  )
}
