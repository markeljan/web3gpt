import { ArrowUpRight, CheckCircle2 } from "lucide-react"
import { getAddress } from "viem"
import { SUPPORTED_CHAINS } from "@/lib/constants"
import type { SentDeployment } from "@/lib/hooks/use-wallet-deploy"

export const chainName = (chainId: number) => SUPPORTED_CHAINS.find((chain) => chain.id === chainId)?.name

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

/** What became of a transaction the wallet has sent, also when a later step failed. */
export function DeployResult({ deployed, name }: { deployed: SentDeployment; name: string }) {
  const { chainId, contractAddress, explorerUrl, ipfsUrl, transactionExplorerUrl } = deployed
  return (
    <div className="space-y-3 rounded-xl border p-5" role="status">
      {contractAddress ? (
        <>
          <p className="flex items-center gap-2 font-medium text-green-800 dark:text-green-300">
            <CheckCircle2 aria-hidden className="size-5" /> {name} is deployed on {chainName(chainId)}
          </p>
          <code className="block text-sm break-all select-all">{getAddress(contractAddress)}</code>
        </>
      ) : (
        <p className="font-medium">
          Your wallet sent a transaction, but this page saw no new contract. Look at the transaction before you deploy
          again.
        </p>
      )}
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {explorerUrl ? <ResultLink href={explorerUrl}>Contract</ResultLink> : null}
        <ResultLink href={transactionExplorerUrl}>Transaction</ResultLink>
        {ipfsUrl ? <ResultLink href={ipfsUrl}>Source on IPFS</ResultLink> : null}
      </div>
      {contractAddress && !ipfsUrl ? (
        <p className="text-muted-foreground text-sm leading-relaxed">
          W3GPT could not record this deployment, so it is not listed and its source is not verified. The contract
          itself is fine.
        </p>
      ) : null}
    </div>
  )
}
