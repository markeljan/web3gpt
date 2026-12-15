import { create } from "zustand"
import type { LastDeploymentData } from "@/lib/types"

type GlobalState = {
  /**
   * The agent of the chat on screen. A wallet deployment made from that chat is
   * attributed to it on chains where the agent has an on-chain identity.
   */
  activeAgentId?: string
  setActiveAgentId: (activeAgentId: string | undefined) => void

  isDeploying: boolean
  setIsDeploying: (isDeploying: boolean) => void

  // last deployment data
  lastDeploymentData?: LastDeploymentData
  setLastDeploymentData: (lastDeploymentData: LastDeploymentData) => void
}

export const useGlobalStore = create<GlobalState>((set) => ({
  activeAgentId: undefined,
  isDeploying: false,

  // last deployment data
  lastDeploymentData: undefined,
  setActiveAgentId: (activeAgentId: string | undefined) => set({ activeAgentId }),
  setIsDeploying: (isDeploying: boolean) => set({ isDeploying }),
  setLastDeploymentData: (lastDeploymentData: LastDeploymentData) => set({ lastDeploymentData }),
}))
