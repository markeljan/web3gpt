import { Blocks, ExternalLink, ShieldCheck } from "lucide-react"
import type { Metadata } from "next"
import { cookies } from "next/headers"
import Link from "next/link"
import type { ReactNode } from "react"
import { z } from "zod"
import { Capabilities } from "@/components/connect/capabilities"
import { Install } from "@/components/connect/install"
import { Consent, Grants } from "@/components/connect/permissions"
import { LoginButton } from "@/components/header/login-button"
import { getSession } from "@/lib/auth"
import { features } from "@/lib/connect/deployments"
import { connections, consentCookie, consentView } from "@/lib/connect/oauth"
import { reviewerEnabled } from "@/lib/connect/reviewer"
import { connectOrigin, failure, messages } from "@/lib/connect/storage"

type Params = Record<string, string | string[] | undefined>
type Props = { searchParams: Promise<Params> }
const consentId = z.string().regex(/^[A-Za-z0-9_-]{43}$/u)
// Links from before version 2, when each deployment and publication was approved here.
const retired = ["deploy", "verify", "status"]
const isAction = (params: Params) => ["consent", ...retired].some((key) => key in params)

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const params = await searchParams
  return {
    title: "Connect your AI assistant",
    description:
      "Use W3GPT in Claude, ChatGPT or Codex. Write, test, deploy and verify Solidity contracts on testnets from the chat.",
    alternates: { canonical: "/connect" },
    ...(isAction(params) ? { robots: { index: false, follow: false } } : {}),
  }
}

function Note({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children}
      <Link className="inline-block text-sm underline underline-offset-4" href="/connect">
        Back to connections
      </Link>
    </div>
  )
}

function Unavailable({ message }: { message: string }) {
  return (
    <Note title="Couldn’t open this connection request">
      <p>{message}</p>
      <p className="text-muted-foreground text-sm leading-relaxed">Start the connection again from your assistant.</p>
    </Note>
  )
}

function Retired() {
  return (
    <Note title="You no longer approve anything here">
      <p>
        W3GPT now deploys and publishes straight from the chat with your assistant, so there is nothing left to approve
        on this page.
      </p>
      <p className="text-muted-foreground text-sm leading-relaxed">
        Go back to the chat and ask your assistant to deploy the contract. For one that you approved here before, ask it
        to check the deployment’s status.
      </p>
    </Note>
  )
}

/** People who review W3GPT for a plugin directory can't use GitHub (lib/connect/reviewer.ts). */
function ReviewerNote({ id }: { id: string }) {
  return reviewerEnabled() ? (
    <p className="text-muted-foreground text-xs">
      Reviewing W3GPT for a plugin directory?{" "}
      <a className="underline underline-offset-4" href={`/connect?consent=${id}&reviewer=1`}>
        Use the test account
      </a>
    </p>
  ) : null
}

async function Action({ params }: { params: Params }) {
  if (!("consent" in params)) {
    return <Retired />
  }
  const { consent, reviewer, ...others } = params
  const parsed = consentId.safeParse(consent)
  if (!parsed.success || Object.keys(others).length > 0) {
    return <Unavailable message={messages.INVALID_REQUEST} />
  }
  if (!connectOrigin()) {
    return <Unavailable message={messages.NOT_CONFIGURED} />
  }
  const id = parsed.data
  const asReviewer = reviewer !== undefined && reviewerEnabled()
  const user = asReviewer ? undefined : (await getSession())?.user
  if (!(user || asReviewer)) {
    return (
      <div className="mx-auto max-w-md space-y-5 rounded-2xl border p-6 shadow-sm">
        <ShieldCheck className="text-primary size-8" />
        <h1 className="text-2xl font-semibold tracking-tight">Sign in to connect your assistant</h1>
        <p className="text-muted-foreground text-sm leading-relaxed">
          Use your W3GPT account. You choose what the assistant may do on the next page. Signing in alone grants it no
          access.
        </p>
        <LoginButton callbackURL={`/connect?consent=${id}`} className="h-11 w-full" text="Continue with GitHub" />
        <ReviewerNote id={id} />
      </div>
    )
  }
  try {
    const browser = (await cookies()).get(consentCookie())?.value
    const request = await consentView(id, browser)
    return (
      <>
        <Consent id={id} request={request} retry={reviewer === "retry"} user={user ? user.name || user.id : null} />
        {user ? (
          <div className="mx-auto mt-6 max-w-xl">
            <ReviewerNote id={id} />
          </div>
        ) : null}
      </>
    )
  } catch (error) {
    return <Unavailable message={failure(error).message} />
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
          Write, test, deploy and verify Solidity contracts on testnets, all in your chat with Claude, ChatGPT or Codex.
          W3GPT’s wallet signs and pays, so you need no wallet and no test tokens.
        </p>
      </div>
      <Install enabled={Boolean(origin)} url={`${origin ?? "https://w3gpt.ai"}/mcp`} />
      {origin ? <Capabilities available={features()} /> : null}
      <section className="space-y-3 border-t pt-6" id="permissions">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <ShieldCheck aria-hidden className="text-primary size-5" /> Your permissions
        </h2>
        <p className="text-muted-foreground text-sm leading-relaxed">
          You connect an assistant once and choose what it may do. After that, it deploys and publishes when you ask for
          it in the chat, without another approval here. Your assistant may ask you first, depending on its own
          settings. Deployments go to testnets only. W3GPT keeps builds encrypted for up to 24 hours, and your source
          stays private until you ask to publish it. Bytecode, constructor values and the arguments of contract reads go
          to a network provider. Never paste a wallet key or seed phrase.
        </p>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <Link className="underline underline-offset-4" href="/privacy">
            Privacy policy
          </Link>
          <Link className="underline underline-offset-4" href="/terms">
            Terms of service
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
        {isAction(params) ? <Action params={params} /> : <Setup disconnected={params.disconnected === "1"} />}
      </div>
    </div>
  )
}
