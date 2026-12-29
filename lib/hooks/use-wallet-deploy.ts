import { useCallback } from "react"
import { toast } from "sonner"
import type { Abi, AbiParameter, Address, Hash, Hex } from "viem"
import { isAddressEqual, publicActions } from "viem"
import { useAccount, usePublicClient, useWalletClient } from "wagmi"
import { useGlobalStore } from "@/app/state/global-store"
import type { GasEstimator } from "@/lib/agent-hub/gas"
import type { AgentHubPlan, LaunchClient } from "@/lib/agent-hub/wallet-launch"
import { recordDirectLaunch, sendDeployment } from "@/lib/agent-hub/wallet-launch"
import type { LastDeploymentData, VerifyContractParams } from "@/lib/types"
import { getExplorerUrl } from "@/lib/utils"

type PrepareResult = {
  abi?: Abi
  agentHub?: AgentHubPlan | null
  artifactId?: string
  bytecode?: Hex
  error?: string
  standardJsonInput?: string
}

type FinalizeResult = {
  contractAddress?: Address
  error?: string
  explorerUrl?: string
  ipfsUrl?: string
  verifyContractConfig?: VerifyContractParams
}

type WalletDeployment = {
  contractName: string
  sourceCode: string
  /** Other source files, by the name the contract imports them with. */
  imports?: Record<string, string>
  /** Compile exactly these files: fetch no imports and rename nothing. */
  exact?: boolean
  /** The constructor's values, once the server has compiled the source and its real parameters are known. */
  args: (inputs: readonly AbiParameter[]) => unknown[]
}

/** What is known about a deployment once the wallet has sent it. */
export type SentDeployment = {
  chainId: number
  transactionHash: Hash
  transactionExplorerUrl: string
  /** Missing until the chain confirmed the contract. */
  contractAddress?: Address
  explorerUrl?: string
  /** Missing until W3GPT recorded the deployment. */
  ipfsUrl?: string
}

const postJson = async <T>(url: string, body: unknown): Promise<{ ok: boolean; result: T }> => {
  const response = await fetch(url, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  })
  return { ok: response.ok, result: (await response.json()) as T }
}

/** The connected wallet's client, with read access to its chain. */
const useDeployClient = (): LaunchClient | undefined => {
  const { chainId } = useAccount()
  const { data } = useWalletClient({ chainId })
  return data?.extend(publicActions)
}

/**
 * Asks the wallet to record a direct deployment in the hub. The contract is
 * already deployed and recorded by W3GPT at this point, so nothing here may
 * fail the deployment: declining the second transaction only skips the
 * on-chain credit.
 */
const recordLaunchInHub = async (
  client: LaunchClient,
  launch: { account: Address; deployHash: Hash; estimator: GasEstimator; plan: AgentHubPlan }
) => {
  const recordToast = toast.loading("Confirm in your wallet to record the launch on-chain...")
  try {
    await recordDirectLaunch(client, launch)
    toast.success("Launch recorded on the W3GPT Agent Hub")
  } catch {
    toast.info("Contract deployed. The launch was not recorded on the W3GPT Agent Hub.")
  } finally {
    toast.dismiss(recordToast)
  }
}

/** Compiles on the server; the artifact it stores is what finalize later checks the chain against. */
const prepareDeployment = async (body: Record<string, unknown>) => {
  const { ok, result } = await postJson<PrepareResult>("/api/wallet-deploy/prepare", body)
  if (!(ok && result.artifactId && result.bytecode && result.standardJsonInput)) {
    throw new Error(result.error || "Failed to compile contract")
  }
  const { abi = [], agentHub, artifactId, bytecode, standardJsonInput } = result
  return { abi, artifactId, bytecode, plan: agentHub ?? null, standardJsonInput }
}

/**
 * Waits for the transaction that was mined. The wallet can replace the one it sent, to
 * speed it up or to cancel it, so only the receipt says what happened.
 */
const awaitCreation = async (
  client: LaunchClient,
  { deployHash, expectedAddress, plan }: { deployHash: Hash; expectedAddress?: Address; plan: AgentHubPlan | null }
) => {
  const receipt = await client.waitForTransactionReceipt({ hash: deployHash })
  const isLaunch = plan && receipt.to && isAddressEqual(receipt.to, plan.address)
  return {
    contractAddress: receipt.contractAddress ?? (isLaunch ? expectedAddress : undefined),
    failed: receipt.status !== "success",
    transactionHash: receipt.transactionHash,
  }
}

/** Has the server read the deployment back from the chain, upload the artifacts and queue verification. */
const finalizeDeployment = async (body: Record<string, unknown>) => {
  const finalizeLoadingToast = toast.loading("Uploading to IPFS and queuing verification...")
  try {
    const { ok, result } = await postJson<FinalizeResult>("/api/wallet-deploy/finalize", body)
    if (!(ok && result.ipfsUrl && result.verifyContractConfig)) {
      throw new Error(result.error || "Contract deployed, but failed to persist metadata")
    }
    const { contractAddress, explorerUrl, ipfsUrl, verifyContractConfig } = result
    return { contractAddress, explorerUrl, ipfsUrl, verifyContractConfig }
  } finally {
    toast.dismiss(finalizeLoadingToast)
  }
}

export function useWalletDeploy() {
  const { chain: viemChain, address, chainId } = useAccount()
  const { activeAgentId, setLastDeploymentData } = useGlobalStore()
  const walletClient = useDeployClient()
  // Gas limits are asked of the chain through this app's own connection, not the wallet's
  // (lib/agent-hub/gas.ts). The wallet's is only the fallback for a chain this app has no
  // connection to.
  const publicClient = usePublicClient({ chainId })

  const deploy = useCallback(
    async ({
      contractName,
      sourceCode,
      imports,
      exact,
      args,
    }: WalletDeployment): Promise<SentDeployment | undefined> => {
      if (!(viemChain && walletClient && address && chainId)) {
        toast.error("Connect your wallet to a supported network first")
        return
      }
      const linkTo = (hash: Hash, type: "address" | "tx") => getExplorerUrl({ hash, type, viemChain })
      const deployLoadingToast = toast.loading("Deploying contract...")
      // Nothing takes a sent transaction back. If a later step fails, the caller still gets
      // what is known, so that nobody pays for the same contract twice.
      let sent: SentDeployment | undefined

      try {
        const { abi, artifactId, bytecode, plan, standardJsonInput } = await prepareDeployment({
          ...(activeAgentId ? { agentId: activeAgentId } : {}),
          chainId,
          contractName,
          sourceCode,
          ...(imports ? { sources: imports } : {}),
          ...(exact ? { exact } : {}),
        })

        const estimator = publicClient ?? walletClient
        const { deployHash, expectedAddress } = await sendDeployment(walletClient, {
          abi,
          account: address,
          args: args(abi.find((item) => item.type === "constructor")?.inputs ?? []),
          bytecode,
          estimator,
          plan,
        })
        sent = { chainId, transactionExplorerUrl: linkTo(deployHash, "tx"), transactionHash: deployHash }

        const created = await awaitCreation(walletClient, { deployHash, expectedAddress, plan })
        if (created.failed) {
          toast.error("The transaction failed on the network, so there is no contract.")
          return
        }
        const { contractAddress: createdAddress, transactionHash } = created
        const transactionExplorerUrl = linkTo(transactionHash, "tx")
        sent = { chainId, transactionExplorerUrl, transactionHash }
        if (!createdAddress) {
          throw new Error("The transaction succeeded but did not create a contract")
        }
        const explorerUrl = linkTo(createdAddress, "address")
        sent = { ...sent, contractAddress: createdAddress, explorerUrl }

        // Not awaited: the second wallet prompt must not hold up the links below.
        if (plan?.launchPath === "direct") {
          const launch = { account: address, deployHash: transactionHash, estimator, plan }
          recordLaunchInHub(walletClient, launch).catch(() => undefined)
        }

        const finalized = await finalizeDeployment({
          artifactId,
          chainId,
          contractAddress: createdAddress,
          deployHash: transactionHash,
        })
        toast.success("Uploaded to IPFS successfully!")

        const deploymentData: LastDeploymentData = {
          abi,
          chainId,
          // The server read the address back from the chain; prefer its answer.
          contractAddress: finalized.contractAddress ?? createdAddress,
          explorerUrl: finalized.explorerUrl || explorerUrl,
          ipfsUrl: finalized.ipfsUrl,
          sourceCode,
          standardJsonInput,
          transactionExplorerUrl,
          transactionHash,
          verifyContractConfig: finalized.verifyContractConfig,
          walletAddress: address,
        }

        setLastDeploymentData(deploymentData)
        toast.success("Contract deployed successfully!")
        return deploymentData
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0] : "Failed to deploy contract"
        toast.error(message)
        return sent
      } finally {
        toast.dismiss(deployLoadingToast)
      }
    },
    [viemChain, walletClient, publicClient, address, setLastDeploymentData, chainId, activeAgentId]
  )

  return { deploy }
}
