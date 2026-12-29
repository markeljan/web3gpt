"use client"

import { ArrowUpRight, CheckCircle2, ChevronRight, Loader2 } from "lucide-react"
import type { ReactNode } from "react"
import { useState } from "react"
import { toast } from "sonner"
import type { AbiParameter } from "viem"
import { getAddress } from "viem"
import { useAccount, useSwitchChain } from "wagmi"
import { ConnectButton } from "@/components/connect-button"
import { SoliditySource } from "@/components/deploy-link/solidity-source"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { SUPPORTED_CHAINS } from "@/lib/constants"
import { parseConstructorArgs } from "@/lib/constructor-args"
import type { DeployLink } from "@/lib/data/deploy-link"
import { useWalletDeploy } from "@/lib/hooks/use-wallet-deploy"

type Deployed = NonNullable<Awaited<ReturnType<ReturnType<typeof useWalletDeploy>["deploy"]>>>

const chainName = (chainId: number) => SUPPORTED_CHAINS.find((chain) => chain.id === chainId)?.name

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 border-t pt-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function ResultLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      className="inline-flex items-center gap-1 underline underline-offset-4"
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {children}
      <ArrowUpRight aria-hidden className="size-3.5" />
    </a>
  )
}

function Result({ deployed, name }: { deployed: Deployed; name: string }) {
  return (
    <div className="space-y-3 rounded-xl border p-5" role="status">
      <p className="flex items-center gap-2 font-medium text-green-800 dark:text-green-300">
        <CheckCircle2 aria-hidden className="size-5" /> {name} is deployed on {chainName(deployed.chainId)}
      </p>
      <code className="block text-sm break-all select-all">{getAddress(deployed.contractAddress)}</code>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <ResultLink href={deployed.explorerUrl}>Contract</ResultLink>
        <ResultLink href={deployed.transactionExplorerUrl}>Transaction</ResultLink>
        <ResultLink href={deployed.ipfsUrl}>Source on IPFS</ResultLink>
      </div>
    </div>
  )
}

/** The page can only offer what the compiled contract asks for. Its fields came from IPFS. */
const assertSameParameters = (inputs: readonly AbiParameter[], shown: DeployLink["parameters"]) => {
  const signature = (parameters: readonly { name?: string; type: string }[]) =>
    parameters.map(({ name = "", type }) => `${type} ${name}`).join(",")
  if (signature(inputs) !== signature(shown)) {
    throw new Error("The source takes other constructor parameters than this link says. Nothing was sent.")
  }
}

export function DeployFromWallet({ link }: { link: DeployLink }) {
  const { contractName, parameters } = link
  const { [`${contractName}.sol`]: entry, ...imports } = link.sources
  const { address, chainId: walletChainId } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  const { deploy } = useWalletDeploy()
  const [values, setValues] = useState(() => parameters.map(({ value }) => value))
  const [chainId, setChainId] = useState<number>(() =>
    chainName(link.chainId) ? link.chainId : SUPPORTED_CHAINS[0].id
  )
  const [busy, setBusy] = useState(false)
  const [deployed, setDeployed] = useState<Deployed>()
  const chain = SUPPORTED_CHAINS.find(({ id }) => id === chainId)
  const onChain = walletChainId === chainId

  const handleDeploy = async () => {
    try {
      // Say what is wrong with a value before the server compiles anything.
      parseConstructorArgs(parameters, values)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Check the constructor parameters")
      return
    }
    const result = await deploy({
      args: (inputs) => {
        assertSameParameters(inputs, parameters)
        return parseConstructorArgs(inputs, values)
      },
      contractName,
      exact: true,
      imports,
      sourceCode: entry,
    })
    if (result) {
      setDeployed(result)
    }
  }

  const handleClick = async () => {
    setBusy(true)
    try {
      await (onChain ? handleDeploy() : switchChainAsync({ chainId }))
    } catch {
      toast.error(`Switch your wallet to ${chain?.name} to continue`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight break-words sm:text-3xl">Deploy {contractName}</h1>
        <p className="text-muted-foreground leading-relaxed">
          Your wallet signs, pays the network fee and is the deployer. If you want W3GPT to deploy it for you, go back
          to your assistant and ask for that.
        </p>
      </div>

      <Section title="Constructor parameters">
        {parameters.length ? (
          parameters.map(({ name, type }, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: parameters keep their order, and names can repeat or be empty.
            <div className="space-y-2" key={index}>
              <Label className="flex flex-wrap items-baseline gap-x-2 gap-y-1" htmlFor={`parameter-${index}`}>
                <span className="break-all">{name || `Parameter ${index + 1}`}</span>
                <code className="text-muted-foreground text-xs font-normal">{type}</code>
              </Label>
              <Input
                autoComplete="off"
                className="font-mono"
                disabled={busy}
                id={`parameter-${index}`}
                onChange={({ target }) =>
                  setValues((current) => current.map((value, i) => (i === index ? target.value : value)))
                }
                spellCheck={false}
                value={values[index]}
              />
            </div>
          ))
        ) : (
          <p className="text-muted-foreground text-sm">This contract takes no constructor parameters.</p>
        )}
      </Section>

      <Section title="Network">
        <select
          aria-label="Network"
          className="border-input bg-background h-10 w-full rounded-md border px-3 text-sm sm:max-w-xs"
          disabled={busy}
          onChange={({ target }) => setChainId(Number(target.value))}
          value={chainId}
        >
          {SUPPORTED_CHAINS.map(({ id, name, testnet }) => (
            <option key={id} value={id}>
              {testnet ? name : `${name} (mainnet)`}
            </option>
          ))}
        </select>
        {chain?.testnet ? null : (
          <p className="text-destructive text-sm font-medium">
            {chain?.name} is a mainnet. This deployment spends real {chain?.nativeCurrency.symbol}.
          </p>
        )}
      </Section>

      <Section title="Source code">
        <p className="text-muted-foreground text-sm leading-relaxed">
          Anyone can make a link like this one. Read the code before you sign. W3GPT compiles exactly these files.
        </p>
        <div className="space-y-2">
          {Object.entries({ [`${contractName}.sol`]: entry, ...imports }).map(([path, source]) => (
            <details className="group overflow-hidden rounded-xl border" key={path}>
              <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium">
                <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform group-open:rotate-90" />
                <span className="font-mono break-all">{path}</span>
              </summary>
              <SoliditySource value={source} />
            </details>
          ))}
        </div>
      </Section>

      <div className="space-y-4 border-t pt-6">
        {address ? (
          <Button className="h-11 gap-2 px-6" disabled={busy} onClick={handleClick} type="button">
            {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
            {onChain ? `${deployed ? "Deploy again" : "Deploy"} on ${chain?.name}` : `Switch wallet to ${chain?.name}`}
          </Button>
        ) : (
          // The wrapper keeps the space below. RainbowKit resets the button's own margins.
          <div>
            <ConnectButton />
          </div>
        )}
        <p className="text-muted-foreground text-sm leading-relaxed">
          W3GPT then lists the deployment publicly and submits the source to the block explorer for verification.
        </p>
        {deployed ? <Result deployed={deployed} name={contractName} /> : null}
      </div>
    </div>
  )
}
