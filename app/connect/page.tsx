import { Blocks, ExternalLink, ShieldCheck } from "lucide-react"
import type { Metadata } from "next"
import { cookies } from "next/headers"
import Link from "next/link"
import { z } from "zod"
import { Capabilities } from "@/components/connect/capabilities"
import { Install } from "@/components/connect/install"
import { Consent, Grants } from "@/components/connect/permissions"
import { Review } from "@/components/connect/review"
import { RequestStatus } from "@/components/connect/status"
import { LoginButton } from "@/components/header/login-button"
import { getSession } from "@/lib/auth"
import { features, review, statusForOwner } from "@/lib/connect/deployments"
import { connections, consentCookie, consentView } from "@/lib/connect/oauth"
import { connectOrigin, failure, messages } from "@/lib/connect/storage"

type Params = Record<string, string | string[] | undefined>
type Props = { searchParams: Promise<Params> }
const consentId = z.string().regex(/^[A-Za-z0-9_-]{43}$/u)
const actions = ["consent", "deploy", "verify", "status"] as const

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const params = await searchParams
  return {
    title: "Connect your AI assistant",
    description:
      "Use W3GPT in Claude, ChatGPT or Codex. Compile Solidity, run EVM tests and review every testnet deployment.",
    alternates: { canonical: "/connect" },
    ...(actions.some((action) => action in params) ? { robots: { index: false, follow: false } } : {}),
  }
}

function Unavailable({ message }: { message: string }) {
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Review unavailable</h1>
      <p>{message}</p>
      <p className="text-muted-foreground text-sm leading-relaxed">
        For a connection, restart authorization from your assistant. For a deployment, check the existing request ID
        with <code>deployment_status</code> before doing anything else.
      </p>
      <Link className="inline-block text-sm underline underline-offset-4" href="/connect">
        Back to connections
      </Link>
    </div>
  )
}

async function Receipt({ owner, id }: { owner: string; id: string }) {
  try {
    const result = await statusForOwner(owner, id)
    return <RequestStatus id={id} outcome={result} />
  } catch (error) {
    return <Unavailable message={failure(error).message} />
  }
}

async function Action({ params }: { params: Params }) {
  const action = actions.find((key) => key in params)
  if (!action || Object.keys(params).length !== 1) {
    return <Unavailable message={messages.INVALID_REQUEST} />
  }
  const parsed = (action === "consent" ? consentId : z.uuid()).safeParse(params[action])
  if (!parsed.success) {
    return <Unavailable message={messages.INVALID_REQUEST} />
  }
  if (!connectOrigin()) {
    return <Unavailable message={messages.NOT_CONFIGURED} />
  }
  const id = parsed.data
  const user = (await getSession())?.user
  if (!user) {
    return (
      <div className="mx-auto max-w-md space-y-5 rounded-2xl border p-6 shadow-sm">
        <ShieldCheck className="text-primary size-8" />
        <h1 className="text-2xl font-semibold tracking-tight">
          {action === "status" ? "Sign in to check this request" : "Sign in to review this request"}
        </h1>
        <p className="text-muted-foreground text-sm leading-relaxed">
          Use your W3GPT account. You’ll see the details before you decide. Signing in grants no access and sends no
          transactions.
        </p>
        <LoginButton callbackURL={`/connect?${action}=${id}`} className="h-11 w-full" text="Continue with GitHub" />
      </div>
    )
  }
  try {
    if (action === "consent") {
      const browser = (await cookies()).get(consentCookie())?.value
      const request = await consentView(id, browser)
      return <Consent id={id} request={request} user={user.name || user.id} />
    }
    if (action === "status") {
      return <Receipt id={id} owner={user.id} />
    }
    const item = await review(user.id, id, action)
    return <Review item={item} key={item.challenge} />
  } catch (error) {
    const { code, message } = failure(error)
    if (
      (code === "ALREADY_USED" && action === "verify") ||
      (action === "deploy" && (code === "ALREADY_USED" || code === "STALE_PLAN"))
    ) {
      return <Receipt id={id} owner={user.id} />
    }
    return <Unavailable message={message} />
  }
}

async function Manage() {
  const user = (await getSession())?.user
  if (!user) {
    return <LoginButton callbackURL="/connect" className="h-10" text="Sign in to manage connections" />
  }
  try {
    const items = await connections(user.id)
    return <Grants items={items} />
  } catch {
    return (
      <p className="text-destructive text-sm" role="alert">
        Couldn’t load your connections. Reload this page to try again.
      </p>
    )
  }
}

function Setup({ disconnected }: { disconnected: boolean }) {
  const origin = connectOrigin()
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-sm font-medium text-green-800 dark:text-green-300">
          <Blocks aria-hidden className="size-5" /> W3GPT for MCP
        </div>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Connect your AI assistant</h1>
        <p className="text-muted-foreground max-w-xl text-base leading-relaxed">
          Compile Solidity, run private EVM tests and compare builds from Claude, ChatGPT or Codex. Check the bytecode
          of a deployed contract without sharing your project with a network provider.
        </p>
      </div>
      <Install enabled={Boolean(origin)} url={`${origin ?? "https://w3gpt.ai"}/mcp`} />
      {origin ? <Capabilities available={features()} /> : null}
      <section className="space-y-3 border-t pt-6" id="permissions">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <ShieldCheck aria-hidden className="text-primary size-5" /> Your permissions
        </h2>
        <p className="text-muted-foreground text-sm leading-relaxed">
          Start with read and build access. W3GPT keeps builds encrypted for up to 24 hours. A gas estimate shares
          creation bytecode and arguments with a network provider. Contract reads share the function selector and public
          arguments with that provider. Sending a transaction and publishing source each require your separate approval.
          Check the publication provider before releasing any source. Never paste a wallet key or seed phrase.
        </p>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <Link className="underline underline-offset-4" href="/privacy">
            Privacy policy
          </Link>
          <a
            className="inline-flex items-center gap-1 underline underline-offset-4"
            href="/connect.md"
            rel="noreferrer"
            target="_blank"
          >
            Developer guide <ExternalLink aria-hidden className="size-3.5" />
          </a>
        </div>
      </section>
      {origin ? (
        <section className="space-y-3 border-t pt-6">
          <h2 className="text-lg font-semibold">Your connections</h2>
          {disconnected ? (
            <p className="text-sm text-green-800 dark:text-green-300" role="status">
              Connection revoked.
            </p>
          ) : null}
          <Manage />
        </section>
      ) : null}
    </div>
  )
}

export default async function ConnectPage({ searchParams }: Props) {
  const params = await searchParams
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl px-4 pt-8 pb-20 sm:px-8 sm:pt-12">
        {actions.some((action) => action in params) ? (
          <Action params={params} />
        ) : (
          <Setup disconnected={params.disconnected === "1"} />
        )}
      </div>
    </div>
  )
}
