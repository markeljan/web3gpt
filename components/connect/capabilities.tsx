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

function WalletOfW3gpt({ deployer }: { deployer: string }) {
  return (
    <div className="space-y-3 rounded-xl border p-4 text-sm">
      <h3 className="font-medium">W3GPT deploys for you</h3>
      <p className="text-muted-foreground leading-relaxed">
        Tell your assistant to deploy, and it answers with the contract’s address. W3GPT’s wallet signs and pays on both
        testnets, up to a limit for each deployment and for each day. This wallet also calls the constructor, so name
        your own address as the owner.
      </p>
      <code className="block text-xs break-all">{deployer}</code>
      <Snippet
        label="Copy prompt"
        prose
        text="Use W3GPT to write a token named Demo with a fixed supply of one million that goes to my address. Ask me for that address first. Test the contract, deploy it to Ethereum Sepolia (11155111) and show me its address and explorer link."
      />
    </div>
  )
}

export function Capabilities({ available }: { available: Availability }) {
  const publication = available.verificationProvider === "sourcify" ? "Verify on Sourcify" : "Verify on Etherscan"
  return (
    <section aria-labelledby="capabilities" className="space-y-3">
      <h2 className="text-lg font-semibold" id="capabilities">
        Available on this host
      </h2>
      <dl className="grid gap-x-10 gap-y-2 rounded-xl border p-4 sm:grid-cols-2">
        <Capability enabled label="Compile and test" />
        <Capability enabled label="Inspect and compare builds" />
        <Capability enabled={available.deploymentEnabled} label="Deploy with W3GPT’s wallet" />
        <Capability
          enabled={available.verificationEnabled}
          label={available.verificationEnabled ? publication : "Verify the source"}
        />
        <Capability enabled={available.codeCheckEnabled} label="Check deployed code" />
        <Capability enabled={available.deploymentReadEnabled} label="Read contract values" />
        <Capability enabled={available.deployLinkEnabled} label="Links for your own wallet" />
      </dl>
      {available.deployer ? <WalletOfW3gpt deployer={available.deployer} /> : null}
      {available.deployLinkEnabled ? (
        <details className="rounded-xl border p-4 text-sm">
          <summary className="cursor-pointer font-medium">Deploy from your own wallet instead</summary>
          <div className="mt-3 space-y-3">
            <p className="text-muted-foreground leading-relaxed">
              Ask your assistant for a link. It opens a page with your contract and its constructor values filled in.
              You can change the values there, connect your wallet and deploy. The link puts your source on IPFS, where
              it stays public.
            </p>
            <Snippet
              label="Copy prompt"
              prose
              text="I want to deploy this contract from my own wallet. Make me a W3GPT link for it."
            />
          </div>
        </details>
      ) : null}
      {available.deploymentReadEnabled ? (
        <details className="rounded-xl border p-4 text-sm">
          <summary className="cursor-pointer font-medium">Read a confirmed deployment</summary>
          <div className="mt-3 space-y-3">
            <p className="text-muted-foreground leading-relaxed">
              Check a counter, owner or role at deployment and at the latest block. The network provider sees the
              function selector and public arguments.
            </p>
            <Snippet
              label="Copy prompt"
              prose
              text="Use W3GPT to check my confirmed deployment. Read count() or owner() at the deployment block and at the latest block. Show both block numbers and values. Do not deploy or publish anything."
            />
          </div>
        </details>
      ) : null}
      <p className="text-muted-foreground text-sm leading-relaxed">
        Polygon Amoy (80002) and Ethereum Sepolia (11155111) only. A verified source is a match with the deployed code,
        not a security audit.
      </p>
    </section>
  )
}
