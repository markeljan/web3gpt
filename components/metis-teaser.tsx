"use client"

import Link from "next/link"
import { useAccount } from "wagmi"
import { Button } from "@/components/ui/button"
import { AGENT_PLATFORM_CHAIN_ID, getAgentHub } from "@/lib/agent-hub/config"

/**
 * Shown while the wallet is on a Metis chain: a way into the Metis agents
 * platform, on the chain the wallet is connected to.
 */
export const MetisTeaser = () => {
  const { chain } = useAccount()

  if (!(chain && getAgentHub(chain.id))) {
    return null
  }

  return (
    <Button
      asChild
      className="transform rounded-full bg-linear-to-r from-[#1a3a5f] to-[#0099cc] px-4 py-2 font-bold text-white shadow-lg transition duration-300 ease-in-out hover:scale-105"
    >
      <Link href={chain.id === AGENT_PLATFORM_CHAIN_ID ? "/metis" : `/metis?chain=${chain.id}`}>
        <span className="hidden sm:inline">Metis agents</span>
        <span className="sm:hidden">FUN</span>
      </Link>
    </Button>
  )
}
