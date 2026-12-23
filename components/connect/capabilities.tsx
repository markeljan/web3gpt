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
        <Capability
          enabled={available.estimationEnabled || available.walletDeploymentEnabled}
          label="Estimate network gas"
        />
        <Capability enabled={available.walletDeploymentEnabled} label="Your testnet wallet" />
        <Capability enabled={available.deploymentEnabled} label="W3GPT testnet signer" />
        <Capability
          enabled={available.verificationEnabled}
          label={available.verificationEnabled ? publication : "Publish source"}
        />
      </dl>
      <p className="text-muted-foreground text-sm leading-relaxed">
        Polygon Amoy (80002) and Ethereum Sepolia (11155111) only. An assistant can request a review. Only you can
        approve a transaction or release source.
      </p>
    </section>
  )
}
