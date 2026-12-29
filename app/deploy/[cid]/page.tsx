import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { cache } from "react"
import { DeployFromWallet } from "@/components/deploy-link/deploy-from-wallet"
import { loadDeployLink } from "@/lib/data/deploy-link"

type Props = { params: Promise<{ cid: string }> }

const load = cache(loadDeployLink)

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const result = await load((await params).cid)
  return {
    description: "Deploy a contract from your own wallet, with its source and constructor parameters filled in.",
    robots: { follow: false, index: false },
    title: result.state === "found" ? `Deploy ${result.link.contractName}` : "Deploy a contract",
  }
}

// For people who told their assistant that they want to use their own wallet
// (create_deploy_link in W3GPT Connect). Everybody else deploys from the chat.
export default async function DeployLinkPage({ params }: Props) {
  const result = await load((await params).cid)
  if (result.state === "missing") {
    notFound()
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl px-4 pt-8 pb-20 sm:px-8 sm:pt-12">
        {result.state === "found" ? (
          <DeployFromWallet link={result.link} />
        ) : (
          <div className="space-y-3">
            <h1 className="text-2xl font-semibold tracking-tight">Couldn’t load this contract</h1>
            <p className="text-muted-foreground" role="alert">
              IPFS didn’t answer in time. Your link is fine. Reload this page in a moment.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
