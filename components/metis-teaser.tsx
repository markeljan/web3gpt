"use client"

import { useAccount } from "wagmi"
import { Button } from "@/components/ui/button"
import { getAgentHub } from "@/lib/agent-hub/config"
import { platformUrl } from "@/lib/agent-hub/platform-site"

/**
 * Shown while the wallet is on a Metis chain: a way to metis.fun, the agents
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
      <a href={platformUrl("", chain.id)} rel="noopener noreferrer" target="_blank">
        <span className="hidden sm:inline">Metis agents</span>
        <span className="sm:hidden">FUN</span>
      </a>
    </Button>
  )
}
