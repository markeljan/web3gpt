"use client"

import Link from "next/link"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useAccount, useChains } from "wagmi"
import { useGlobalStore } from "@/app/state/global-store"
import { IconExternalLink, IconSpinner } from "@/components/icons"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { getAgentHub } from "@/lib/agent-hub/config"
import { parseConstructorArgs } from "@/lib/constructor-args"
import { useWalletDeploy } from "@/lib/hooks/use-wallet-deploy"

const CONTRACT_NAME_REGEX = /contract\s+(?<part1>\w+)\s*(?:is|\{)/u
const CONSTRUCTOR_ARGS_REGEX = /constructor\((?<part1>[^)]+)\)/u

export const DeployContractButton = ({ sourceCode, disabled = false }: { disabled?: boolean; sourceCode: string }) => {
  const { deploy: deployWithWallet } = useWalletDeploy()
  const [explorerUrl, setExplorerUrl] = useState<string>("")
  const [ipfsUrl, setIpfsUrl] = useState<string>("")
  const [constructorArgValues, setConstructorArgValues] = useState<string[]>([])
  const [constructorArgNames, setConstructorArgNames] = useState<string[]>([])
  const [isErrorDeploying, setIsErrorDeploying] = useState<boolean>(false)
  const { isDeploying, setIsDeploying } = useGlobalStore()
  const supportedChains = useChains()
  const { chain } = useAccount()
  const [isDialogOpen, setIsDialogOpen] = useState(false)

  const isSupportedChain = useMemo(
    () => !!chain && supportedChains.find((c) => c.id === chain.id),
    [chain, supportedChains]
  )
  // viem marks testnets; anything else spends real funds.
  const isMainnet = Boolean(chain) && chain?.testnet !== true
  // Chains with a W3GPT Agent Hub (Metis): the wallet path is the one that counts on-chain.
  const hasAgentHub = Boolean(getAgentHub(chain?.id))

  const generateConstructorArgs = useCallback(() => {
    const constructorArgsMatch = CONSTRUCTOR_ARGS_REGEX.exec(sourceCode)
    if (!constructorArgsMatch) {
      return []
    }
    const [, constructorArgs] = constructorArgsMatch
    const constructorArgsArray = constructorArgs.split(",")
    return constructorArgsArray.map((arg) => arg.trim())
  }, [sourceCode])

  useEffect(() => {
    const args = generateConstructorArgs()
    setConstructorArgNames(args.map((arg) => arg.split(" ").pop() || ""))
    setConstructorArgValues(args.map(() => ""))
  }, [generateConstructorArgs])

  const handleInputChange = useCallback((index: number, value: string) => {
    setConstructorArgValues((prev) => {
      const newValues = [...prev]
      newValues[index] = value
      return newValues
    })
  }, [])

  const generatedConstructorFields = useMemo(
    () =>
      constructorArgNames.map((arg, index) => (
        <div className="flex flex-col gap-2" key={`${arg}`}>
          <Label className="text-sm font-medium" htmlFor={`constructor-arg-${index}`}>
            {arg}
          </Label>
          <Input
            className="rounded-md border border-gray-300 p-2"
            id={`constructor-arg-${index}`}
            onChange={(e) => {
              e.preventDefault()
              handleInputChange(index, e.target.value)
            }}
            placeholder={arg}
            type="text"
            value={constructorArgValues[index]}
          />
        </div>
      )),
    [constructorArgNames, constructorArgValues, handleInputChange]
  )

  const handleClickDeploy = useCallback(async () => {
    setIsDeploying(true)
    setIsErrorDeploying(false)

    const contractNameMatch = CONTRACT_NAME_REGEX.exec(sourceCode)
    const contractName = contractNameMatch ? contractNameMatch[1] : ""
    try {
      const deploymentData = await deployWithWallet({
        args: (inputs) => parseConstructorArgs(inputs, constructorArgValues, { quoted: true }),
        contractName,
        sourceCode,
      })
      if (!deploymentData) {
        setIsErrorDeploying(true)
        setIsDeploying(false)
        return
      }

      const { explorerUrl: newExplorerUrl, ipfsUrl: newIpfsUrl } = deploymentData
      if (!(newExplorerUrl && newIpfsUrl)) {
        setIsErrorDeploying(true)
        setIsDeploying(false)
        return
      }
      if (newExplorerUrl) {
        setExplorerUrl(newExplorerUrl)
      }
      if (newIpfsUrl) {
        setIpfsUrl(newIpfsUrl)
      }

      setIsDeploying(false)
    } catch {
      setIsErrorDeploying(true)
      setIsDeploying(false)
    }
  }, [deployWithWallet, constructorArgValues, sourceCode, setIsDeploying])

  return (
    <div className="ml-4 flex w-full justify-end">
      <Dialog
        onOpenChange={(isOpen) => {
          setIsDialogOpen(isOpen)
          if (!(isOpen || isDeploying)) {
            setIsErrorDeploying(false)
          }
        }}
        open={isDialogOpen}
      >
        <DialogTrigger asChild>
          <Button
            className="bg-primary/80 text-primary-foreground hover:bg-primary mr-2"
            disabled={disabled || !isSupportedChain}
            onClick={() => {
              setIsDialogOpen(true)
            }}
            size="sm"
            variant="default"
          >
            <p className="hidden sm:flex">Deploy Contract</p>
            <p className="flex sm:hidden">Deploy</p>
          </Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Manually Deploy Contract</DialogTitle>
            <DialogDescription>
              Deploy the contract using your wallet. Must be connected to a supported chain.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 py-4">
            <div className="flex flex-col gap-2">
              <div className="flex">
                <p className="text-sm font-medium">Agent Deploy</p>
                <Badge className="ml-2 rounded" variant="default">
                  RECOMMENDED
                </Badge>
              </div>
              <p className="text-sm text-gray-500">
                {`This method does not require wallet connection. Just use the keyword "deploy" in the chat.`}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex">
                <p className="text-sm font-medium">Deploy with Wallet</p>
                <Badge className="ml-2 rounded" variant={hasAgentHub ? "default" : "destructive"}>
                  {hasAgentHub ? "ON-CHAIN CREDIT" : "ADVANCED"}
                </Badge>
              </div>
              <p className="text-sm text-gray-500">
                Sign and deploy the contract using your own wallet. Be cautious of risks and network fees.
              </p>
              {hasAgentHub ? (
                <p className="text-sm text-gray-500">
                  On {chain?.name}, your wallet owns the contract and the launch is recorded in the W3GPT Agent Hub for
                  this agent once the hub is live. Some contracts need a second confirmation to record it.
                </p>
              ) : null}
              {isMainnet ? (
                <p className="text-destructive text-sm font-medium">
                  {chain?.name} is a mainnet. This deployment spends real {chain?.nativeCurrency.symbol}.
                </p>
              ) : null}
            </div>
            {constructorArgNames.length > 0 ? (
              <div className="flex max-h-48 flex-col gap-4 overflow-y-auto rounded border-2 p-4">
                <DialogTitle className="text-md">Constructor Arguments</DialogTitle>
                {generatedConstructorFields}
              </div>
            ) : null}
          </div>
          <div className="flex flex-col items-center gap-4">
            {isErrorDeploying ? <p className="text-destructive text-sm">Error deploying contract.</p> : null}
            {isDeploying ? <IconSpinner className="size-8 animate-spin text-gray-500" /> : null}
            {explorerUrl ? (
              <Link className="text-sm text-green-500" href={explorerUrl} rel="noopener noreferrer" target="_blank">
                <div className="flex items-center">
                  View on Explorer
                  <IconExternalLink className="ml-1" />
                </div>
              </Link>
            ) : null}
            {ipfsUrl ? (
              <Link className="text-sm text-blue-500" href={ipfsUrl} rel="noopener noreferrer" target="_blank">
                <div className="flex items-center">
                  View on IPFS
                  <IconExternalLink className="ml-1" />
                </div>
              </Link>
            ) : null}
          </div>

          <DialogFooter>
            <Button className="mb-4 p-6 sm:p-4" disabled={isDeploying} onClick={handleClickDeploy} variant="secondary">
              Deploy with Wallet
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
