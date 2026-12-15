import { useCallback } from "react"
import { toast } from "sonner"
import type { Abi, Address, Hash, Hex } from "viem"
import { publicActions } from "viem"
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

const LIST_ARGUMENT_REGEX = /(?<=\[)(?=[^"'])(?:.*)(?<=[^"'])(?=\])/u

const parseConstructorArg = (arg: string): unknown => {
  if (arg.startsWith("[") && arg.endsWith("]") && LIST_ARGUMENT_REGEX.test(arg)) {
    return arg
      .slice(1, -1)
      .split(",")
      .map((item) => item.trim())
  }
  try {
    return JSON.parse(arg)
  } catch {
    return arg
  }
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
      constructorArgs,
      imports,
    }: {
      contractName: string
      sourceCode: string
      constructorArgs: string[]
      imports?: Record<string, string>
    }) => {
      if (!(viemChain && walletClient && address && chainId)) {
        return
      }
      const deployLoadingToast = toast.loading("Deploying contract...")

      try {
        const { abi, artifactId, bytecode, plan, standardJsonInput } = await prepareDeployment({
          ...(activeAgentId ? { agentId: activeAgentId } : {}),
          chainId,
          contractName,
          sourceCode,
          ...(imports ? { sources: imports } : {}),
        })

        const estimator = publicClient ?? walletClient
        const { deployHash, expectedAddress } = await sendDeployment(walletClient, {
          abi,
          account: address,
          args: constructorArgs.map(parseConstructorArg),
          bytecode,
          estimator,
          plan,
        })

        const transactionReceipt = await walletClient.waitForTransactionReceipt({
          hash: deployHash,
        })

        if (transactionReceipt.status !== "success") {
          toast.error("Failed to receive enough confirmations")
          return
        }

        const createdAddress = transactionReceipt.contractAddress ?? expectedAddress
        if (!createdAddress) {
          throw new Error("The transaction succeeded but did not create a contract")
        }

        // Not awaited: the second wallet prompt must not hold up the links below.
        if (plan?.launchPath === "direct") {
          recordLaunchInHub(walletClient, { account: address, deployHash, estimator, plan }).catch(() => undefined)
        }

        const finalized = await finalizeDeployment({
          artifactId,
          chainId,
          contractAddress: createdAddress,
          deployHash,
        })
        toast.success("Uploaded to IPFS successfully!")

        // The server read the address back from the chain; prefer its answer.
        const contractAddress = finalized.contractAddress ?? createdAddress
        const deploymentData: LastDeploymentData = {
          abi,
          chainId,
          contractAddress,
          explorerUrl: finalized.explorerUrl || getExplorerUrl({ hash: contractAddress, type: "address", viemChain }),
          ipfsUrl: finalized.ipfsUrl,
          sourceCode,
          standardJsonInput,
          transactionExplorerUrl: getExplorerUrl({ hash: deployHash, type: "tx", viemChain }),
          transactionHash: deployHash,
          verifyContractConfig: finalized.verifyContractConfig,
          walletAddress: address,
        }

        setLastDeploymentData(deploymentData)
        toast.success("Contract deployed successfully!")
        return deploymentData
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0] : "Failed to deploy contract"
        toast.error(message)
      } finally {
        toast.dismiss(deployLoadingToast)
      }
    },
    [viemChain, walletClient, publicClient, address, setLastDeploymentData, chainId, activeAgentId]
  )

  return { deploy }
}
