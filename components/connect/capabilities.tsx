import { Snippet } from "@/components/connect/install"
import type { features } from "@/lib/connect/deployments"

type Availability = ReturnType<typeof features>

function Capability({ label, enabled }: { label: string; enabled: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-2 text-sm">
      <dt>{label}</dt>
      <dd className={enabled ? "font-medium text-green-800 dark:text-green-300" : "text-muted-foreground"}>
        {enabled ? "Enabled" : "Off"}
      </dd>
    </div>
  )
}

export function Capabilities({ available }: { available: Availability }) {
  const publication = available.verificationProvider === "sourcify" ? "Publish via Sourcify" : "Publish via Etherscan"
  return (
    <section aria-labelledby="capabilities" className="space-y-3">
      <h2 className="text-lg font-semibold" id="capabilities">
        Available on this host
      </h2>
      <dl className="grid gap-x-10 gap-y-2 rounded-xl border p-4 sm:grid-cols-2">
        <Capability enabled label="Compile and test" />
        <Capability enabled label="Inspect and compare builds" />
        <Capability enabled={available.codeCheckEnabled} label="Check deployed code" />
        <Capability enabled={available.deploymentReadEnabled} label="Read contract values" />
        <Capability
          enabled={available.estimationEnabled || available.walletDeploymentEnabled || Boolean(available.agentSponsor)}
          label="Estimate network gas"
        />
        <Capability enabled={available.walletDeploymentEnabled} label="Your testnet wallet" />
        <Capability
          enabled={available.deploymentEnabled || Boolean(available.agentSponsor)}
          label="W3GPT testnet signer"
        />
        <Capability
          enabled={available.verificationEnabled}
          label={available.verificationEnabled ? publication : "Publish source"}
        />
      </dl>
      {available.deploymentReadEnabled ? (
        <details className="rounded-xl border p-4 text-sm">
          <summary className="cursor-pointer font-medium">Read a confirmed deployment</summary>
          <div className="mt-3 space-y-3">
            <p className="text-muted-foreground">
              Check a counter, owner or role at deployment and at the latest block. The network provider sees the
              function selector and public arguments. This uses read and build access without a wallet.
            </p>
            <Snippet
              label="Copy prompt"
              prose
              text="Use W3GPT to check my confirmed deployment. Ask for the deployment ID and chain if needed. Read deployment_status and inspect the matching artifact’s ABI. Use read_deployment to check count() or owner() at the deployment block and latest block, if available. Show both block numbers, hashes and values. Use only public arguments. Do not sign, send or publish."
            />
          </div>
        </details>
      ) : null}
      {available.agentSponsor ? (
        <div className="space-y-1 rounded-xl border p-4 text-sm">
          <h3 className="font-medium">W3GPT can pay Sepolia gas</h3>
          <p className="text-muted-foreground">
            Ask for a W3GPT-sponsored preview with <code>sponsor: "w3gpt"</code>. Review the exact transaction before
            sending. This shared account calls the constructor. Keep ownership and privileged roles with an address you
            control.
          </p>
          <code className="block text-xs break-all">{available.agentSponsor.account}</code>
          <details className="pt-2">
            <summary className="cursor-pointer font-medium">Request a sponsored preview</summary>
            <div className="mt-3 space-y-3">
              <p>
                An estimate shares the creation bytecode and constructor arguments with the Sepolia RPC. W3GPT caps gas
                at 0.001 test ETH per transaction.
              </p>
              <Snippet
                label="Copy prompt"
                prose
                text="Use W3GPT on Sepolia (11155111). Check get_networks for agentSponsor. Compile my reviewed contract and run its tests. If they pass, use prepare_deployment with sponsor set to w3gpt, no walletAddress and a fresh requestId. Show the gas limit, maximum fee, hashes, account, expected address and review link. Stop there. I will approve sending and publishing separately."
              />
            </div>
          </details>
        </div>
      ) : null}
      <p className="text-muted-foreground text-sm leading-relaxed">
        Polygon Amoy (80002) and Ethereum Sepolia (11155111) only. An assistant can request a review. Only you can
        approve a transaction or release source.
      </p>
    </section>
  )
}
