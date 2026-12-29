"use client"

import type { LucideIcon } from "lucide-react"
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Clipboard,
  CodeXml,
  FlaskConical,
  MessageCircle,
  MessagesSquare,
  Terminal,
} from "lucide-react"
import { useState } from "react"
import { CounterSample } from "@/components/connect/sample"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const clients = [
  { key: "claude", title: "Claude", icon: MessageCircle },
  { key: "chatgpt", title: "ChatGPT", icon: MessagesSquare },
  { key: "claude-code", title: "Claude Code", icon: CodeXml },
  { key: "codex", title: "Codex", icon: Terminal },
] as const
type Client = (typeof clients)[number]["key"]

const prompt =
  "Use W3GPT to compile a Counter for Polygon Amoy (80002). Inspect its ABI, storage and bytecode size. Test that adding one changes the count from 41 to 42 and emits Changed(uint256). Report gas used and check that a forbidden reset reverts. Stop before deployment."
const claudePlugin = "claude plugin install w3gpt --marketplace markeljan/web3gpt"
const codexMarketplace = "codex plugin marketplace add markeljan/web3gpt"
const codexPlugin = "codex plugin add w3gpt@w3gpt-tools"
const codexLink = "codex://plugins/install/w3gpt?marketplace=w3gpt-tools"

/**
 * Opens Claude's "Add custom connector" dialog with the name and address filled in. Nothing is added until
 * the person confirms it there. `customize` adds it to their own account, `admin-settings` is where an owner
 * adds it for an organization.
 * https://claude.com/docs/connectors/building/directory-vs-custom#custom-connector-install-link
 */
function claudeLink(url: string, page: "customize" | "admin-settings") {
  const query = new URLSearchParams({ modal: "add-custom-connector", connectorName: "W3GPT", connectorUrl: url })
  return `https://claude.ai/${page}/connectors?${query}`
}

export function Snippet({
  text,
  label = "Copy command",
  prose = false,
}: {
  text: string
  label?: string
  prose?: boolean
}) {
  const [state, setState] = useState<"ready" | "copied" | "manual">("ready")
  const buttonText = state === "copied" ? "Copied" : label
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setState("copied")
      setTimeout(() => setState("ready"), 2200)
    } catch {
      setState("manual")
    }
  }
  return (
    <div>
      <div
        className={cn(
          "bg-muted/60 flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border p-3 sm:flex-nowrap sm:pl-4",
          prose && "items-start"
        )}
      >
        <code
          className={cn(
            "text-foreground min-w-0 text-sm break-all whitespace-pre-wrap select-all",
            prose && "font-sans leading-relaxed break-normal"
          )}
        >
          {text}
        </code>
        <Button className="bg-background h-9 shrink-0 gap-2" onClick={copy} type="button" variant="outline">
          {state === "copied" ? (
            <Check aria-hidden className="text-primary size-4" />
          ) : (
            <Clipboard aria-hidden className="size-4" />
          )}
          <span aria-live="polite">{buttonText}</span>
        </Button>
      </div>
      {state === "manual" ? (
        <p className="text-muted-foreground mt-2 text-xs" role="status">
          Select the text above and copy it manually.
        </p>
      ) : null}
    </div>
  )
}

function Steps({ steps }: { steps: string[] }) {
  return (
    <ol className="space-y-3">
      {steps.map((step, i) => (
        <li className="flex gap-3 text-sm leading-6" key={step}>
          <span
            aria-hidden
            className="bg-primary/10 grid size-6 shrink-0 place-items-center rounded-full font-mono text-xs font-medium text-green-800 dark:text-green-300"
          >
            {i + 1}
          </span>
          {step}
        </li>
      ))}
    </ol>
  )
}

function Destination({ href, children }: { href: string; children: string }) {
  return (
    <Button
      asChild
      className="h-10 gap-2 bg-green-700 px-5 text-white hover:bg-green-800 dark:bg-green-400 dark:text-green-950 dark:hover:bg-green-300"
    >
      <a href={href} rel="noreferrer" target="_blank">
        {children}
        <ArrowUpRight aria-hidden className="size-4" />
      </a>
    </Button>
  )
}

function Disclosure({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }) {
  return (
    <details className="group border-t pt-4">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
        <Icon aria-hidden className="size-4" />
        {title}
        <ChevronDown aria-hidden className="ml-auto size-4 transition-transform group-open:rotate-180" />
      </summary>
      <div className="mt-4 space-y-4 text-sm">{children}</div>
    </details>
  )
}

export function DesktopSetup({ client, url }: { client: "claude" | "chatgpt"; url: string }) {
  const claude = client === "claude"
  return (
    <div className="space-y-5">
      {claude ? null : (
        <p className="text-muted-foreground text-sm leading-relaxed">
          For ChatGPT Business, Enterprise and Edu on the web. That’s where{" "}
          <a
            className="text-foreground underline underline-offset-4"
            href="https://help.openai.com/en/articles/12584461"
            rel="noreferrer"
            target="_blank"
          >
            OpenAI lists support
          </a>{" "}
          for servers with tools that write, like W3GPT. On other plans, the option may be missing or only let ChatGPT
          read. Then choose Codex above. The ChatGPT desktop app shares its setup.
        </p>
      )}
      <Snippet label="Copy MCP URL" text={url} />
      <Steps
        steps={[
          claude
            ? "Open Claude Connectors and choose Add → Add custom connector."
            : "Open ChatGPT Plugins and choose + → Add custom MCP server.",
          claude
            ? "Paste the URL and continue. If asked, choose OAuth with Automatic registration (DCR)."
            : "Name it W3GPT, paste the URL, and choose OAuth with dynamic registration.",
          claude
            ? "Add the connector and select Connect. Sign in to W3GPT and choose which tools to allow."
            : "Review the tools, create the plugin and install it. Authorize W3GPT and select it with @ in a new chat.",
        ]}
      />
      <div className="flex flex-wrap items-center gap-3">
        {claude ? (
          <Destination href="https://claude.ai/customize/connectors">Open Claude Connectors</Destination>
        ) : (
          <Destination href="https://chatgpt.com/plugins">Open ChatGPT Plugins</Destination>
        )}
        <span className="text-muted-foreground text-xs">Your workspace may require admin access.</span>
      </div>
    </div>
  )
}

function ClaudeSetup({ url, plugins }: { url: string; plugins: boolean }) {
  const manual = <DesktopSetup client="claude" url={url} />
  // Claude connects from its own servers, so a filled-in link to a local address would never work.
  if (!url.startsWith("https://")) {
    return manual
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Destination href={claudeLink(url, "customize")}>Add to Claude</Destination>
        <span className="text-muted-foreground text-sm">Opens Claude with the name and address filled in.</span>
      </div>
      <Steps
        steps={[
          `Check that the address is ${url} and continue. If asked, choose OAuth with Automatic registration (DCR).`,
          "Add the connector and select Connect.",
          "Sign in to W3GPT and choose which tools to allow.",
        ]}
      />
      <p className="text-muted-foreground text-sm">
        On a Team or Enterprise plan, an owner first{" "}
        <a
          className="text-foreground underline underline-offset-4"
          href={claudeLink(url, "admin-settings")}
          rel="noreferrer"
          target="_blank"
        >
          adds it for the organization
        </a>
        .
      </p>
      <Disclosure icon={Clipboard} title="Add to Claude by hand">
        {manual}
      </Disclosure>
      {plugins ? (
        <Disclosure icon={Terminal} title="Add to Claude from a terminal">
          <p>
            With a paid Claude account signed in to a recent Claude Code CLI, use this command for the web connector.
            Finish in the browser.
          </p>
          <Snippet text={`claude mcp add --web w3gpt ${url}`} />
        </Disclosure>
      ) : null}
    </div>
  )
}

export function ClaudeCodeSetup({ url, plugins }: { url: string; plugins: boolean }) {
  return (
    <div className="space-y-5">
      <Snippet text={`claude mcp add --transport http w3gpt ${url}`} />
      <Steps
        steps={[
          "Run this command in your project directory.",
          "Open Claude Code and use /mcp. Select w3gpt and authenticate in your browser.",
          "Review the permissions in W3GPT and return to Claude Code.",
        ]}
      />
      {plugins ? (
        <div className="space-y-3 border-t pt-4 text-sm">
          <h3 className="font-medium">Include the W3GPT skill</h3>
          <p>For the plugin, use this command instead of adding the server directly. Then authenticate with /mcp.</p>
          <Snippet text={claudePlugin} />
        </div>
      ) : null}
    </div>
  )
}

function CodexSetup({ url, plugins }: { url: string; plugins: boolean }) {
  return (
    <div className="space-y-5">
      <Snippet text={`codex mcp add w3gpt --url ${url}`} />
      <Steps
        steps={[
          "Run the command in your terminal and follow the browser sign-in.",
          "Choose permissions on W3GPT. If sign-in didn’t start, run codex mcp login w3gpt.",
          "Start a new Codex session and check /mcp for w3gpt.",
        ]}
      />
      <details className="rounded-xl border p-3 text-sm">
        <summary className="cursor-pointer font-medium">Allow deployment and verification later</summary>
        <div className="mt-3 space-y-3">
          <p>
            If W3GPT says that this connection may not deploy or verify yet, sign in again with this command. It asks
            for every permission.
          </p>
          <Snippet text="codex mcp login w3gpt --oauth-client-registration dcr --scopes contracts.read,contracts.build,contracts.deploy,contracts.verify,offline_access" />
          <p>
            Codex supplies the resource automatically. Remove a duplicate <code>oauth_resource</code> setting if sign-in
            reports <code>invalid_request</code>.
          </p>
        </div>
      </details>
      {plugins ? (
        <Disclosure icon={CodeXml} title="Install the Codex plugin with its skill">
          <p>Use this option instead of adding the server directly. First, add the W3GPT marketplace.</p>
          <Snippet text={codexMarketplace} />
          <div className="flex flex-wrap items-center gap-3">
            <Destination href={codexLink}>Add to Codex</Destination>
            <p className="text-muted-foreground text-xs">Requires the desktop app and the marketplace above.</p>
          </div>
          <p>In the CLI, finish installation with this command.</p>
          <Snippet text={codexPlugin} />
          <p>Then sign in and choose permissions on W3GPT.</p>
          <Snippet text="codex mcp login w3gpt" />
        </Disclosure>
      ) : null}
    </div>
  )
}

export function Install({ url, enabled }: { url: string; enabled: boolean }) {
  const [chosen, setChosen] = useState<Client>("claude")
  const plugins = url === "https://w3gpt.ai/mcp"
  return (
    <>
      <section aria-label="Set up a client" className="bg-card rounded-2xl border p-4 shadow-sm sm:p-6">
        <div className="bg-muted mb-6 grid grid-cols-2 gap-1 rounded-xl p-1 sm:grid-cols-4">
          {clients.map(({ key, title, icon: Icon }) => (
            <button
              aria-pressed={chosen === key}
              className={cn(
                "text-muted-foreground hover:text-foreground flex h-11 cursor-pointer items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors",
                chosen === key && "bg-background text-foreground shadow-sm ring-1 ring-black/5"
              )}
              key={key}
              onClick={() => setChosen(key)}
              type="button"
            >
              <Icon aria-hidden className="hidden size-4 sm:block" />
              {title}
            </button>
          ))}
        </div>
        {enabled ? null : (
          <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            Setup preview. This host has no active connector. These instructions show the planned production URL.
          </p>
        )}
        {chosen === "codex" ? <CodexSetup plugins={plugins} url={url} /> : null}
        {chosen === "claude-code" ? <ClaudeCodeSetup plugins={plugins} url={url} /> : null}
        {chosen === "claude" ? <ClaudeSetup plugins={plugins} url={url} /> : null}
        {chosen === "chatgpt" ? <DesktopSetup client="chatgpt" url={url} /> : null}
      </section>
      {enabled ? <CounterSample /> : null}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <FlaskConical className="text-primary size-5" />
          Try a private build
        </h2>
        <p className="text-muted-foreground text-sm">
          Paste this into your connected assistant. The test runs in a disposable EVM without a wallet or gas.
        </p>
        <Snippet label="Copy prompt" prose text={prompt} />
        <details className="group rounded-xl border p-3">
          <summary className="cursor-pointer text-sm font-medium">Compare two versions</summary>
          <div className="mt-3">
            <Snippet
              label="Copy prompt"
              prose
              text="Use W3GPT to compile two versions of Counter on Amoy (80002). Rename increment() to addOne() and insert a packed field before count. Compare the builds with compare_artifacts. Show the removed selector, moved fields, runtime size change and gas estimates. Stop before deployment."
            />
          </div>
        </details>
        <details className="rounded-xl border p-3">
          <summary className="cursor-pointer text-sm font-medium">Check a contract I deployed</summary>
          <div className="mt-3">
            <Snippet
              label="Copy prompt"
              prose
              text="Ask me for my W3GPT artifact ID, testnet chain ID, public contract address and optional creation transaction hash. Use check_deployed_code to compare the bytecode and receipt. Show the block and explorer links. Do not publish my source, request a signature or send a transaction."
            />
          </div>
        </details>
      </section>
    </>
  )
}
