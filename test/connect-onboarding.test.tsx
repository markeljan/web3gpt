import { expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { renderToStaticMarkup } from "react-dom/server"
import codex from "@/.agents/plugins/marketplace.json"
import claude from "@/.claude-plugin/marketplace.json"
import { Capabilities } from "@/components/connect/capabilities"
import { ClaudeCodeSetup, Install } from "@/components/connect/install"
import { Consent, Grants } from "@/components/connect/permissions"
import { RequestStatus } from "@/components/connect/status"
import { scopes } from "@/lib/connect/schema"
import { buildPostHogPageviewUrl } from "@/lib/posthog"
import config from "@/next.config"
import claudeManifest from "@/plugins/w3gpt/.claude-plugin/plugin.json"
import claudeMcp from "@/plugins/w3gpt/.mcp.json"
import portable from "@/plugins/w3gpt/mcp.json"
import manifest from "@/plugins/w3gpt/plugin.json"

const canonical = "https://w3gpt.ai/mcp"
test("both marketplace paths resolve to the same version, skill and remote OAuth service", async () => {
  expect(claude.name).toBe("w3gpt-tools")
  expect(codex.name).toBe(claude.name)
  expect(codex.plugins[0].source.path).toBe(claude.plugins[0].source)
  expect(codex.plugins[0].source.path).toBe("./plugins/w3gpt")
  expect(manifest.name).toBe(claudeManifest.name)
  expect(manifest.version).toBe(claudeManifest.version)
  expect(claudeMcp.w3gpt).toEqual({ type: "http", url: canonical })
  const { w3gpt } = portable.mcpServers
  expect(w3gpt.type).toBe("streamable-http")
  expect(w3gpt.url).toBe(canonical)
  expect(w3gpt.extensions["com.openai"].auth).toEqual({
    type: "oauth",
    client: { mode: "dcr" },
    authorizationUrl: "https://w3gpt.ai/oauth/authorize",
    tokenUrl: "https://w3gpt.ai/oauth/token",
    registrationUrl: "https://w3gpt.ai/oauth/register",
    baseScopes: [...scopes],
  })
  const { onboardingSkill } = manifest.extensions["com.openai"]
  const skill = await readFile(`plugins/w3gpt/${onboardingSkill}`, "utf8")
  expect(skill).toContain("Never open a review link")
  expect(skill).toContain("deployment_status")
  expect(skill).toContain("request_verification")
})

test("unconfigured hosts show setup preview and local hosts offer their own URL", () => {
  const preview = renderToStaticMarkup(<Install enabled={false} url={canonical} />)
  expect(preview).toContain("Setup preview")
  expect(preview).not.toContain("Run Counter example")
  expect(preview).toContain("https://claude.ai/customize/connectors")
  const code = renderToStaticMarkup(<ClaudeCodeSetup plugins url={canonical} />)
  expect(code).toContain(`claude mcp add --transport http w3gpt ${canonical}`)
  expect(code).toContain("claude plugin install w3gpt --marketplace markeljan/web3gpt")
  expect(preview).toContain(`claude mcp add --web w3gpt ${canonical}`)
  const local = renderToStaticMarkup(<Install enabled url="http://localhost:3000/mcp" />)
  expect(local).toContain("http://localhost:3000/mcp")
  expect(local).not.toContain("Setup preview")
  expect(local).toContain("Run Counter example")
  expect(local).not.toContain("--web")
  expect(local).not.toContain("markeljan/web3gpt")
})

test("Claude opens its own dialog with the name and address filled in, and a local address keeps the manual steps", async () => {
  const links = (html: string) =>
    Array.from(html.matchAll(/href="(?<href>https:\/\/claude\.ai\/[^"]+)"/gu), (match) =>
      match.groups?.href.replaceAll("&amp;", "&")
    )
  const page = renderToStaticMarkup(<Install enabled url={canonical} />)
  const filled = links(page).filter((href) => href?.includes("?"))
  // The format in https://claude.com/docs/connectors/building/directory-vs-custom: one link for a person,
  // one for the owner of an organization.
  const query = "modal=add-custom-connector&connectorName=W3GPT&connectorUrl=https%3A%2F%2Fw3gpt.ai%2Fmcp"
  expect(filled).toEqual([
    `https://claude.ai/customize/connectors?${query}`,
    `https://claude.ai/admin-settings/connectors?${query}`,
  ])
  expect(page).toContain("Add to Claude")
  expect(page).toContain(`Check that the address is ${canonical}`)
  expect(page).toContain("Copy MCP URL")
  const guide = await readFile("public/connect.md", "utf8")
  for (const link of filled) {
    expect(guide).toContain(`](${link})`)
  }
  // Claude can't reach a local server, so a filled-in link would lead to a connector that never works.
  const local = renderToStaticMarkup(<Install enabled url="http://localhost:3000/mcp" />)
  expect(links(local)).toEqual(["https://claude.ai/customize/connectors"])
  expect(local).not.toContain("add-custom-connector")
  expect(local).toContain("Add custom connector")
})

test("availability and copy prompts show what the host actually enables", () => {
  const panel = renderToStaticMarkup(
    <Capabilities
      available={{
        walletDeploymentEnabled: false,
        codeCheckEnabled: true,
        deploymentReadEnabled: false,
        estimationEnabled: false,
        deploymentEnabled: false,
        verificationEnabled: false,
        verificationProvider: null,
      }}
    />
  )
  expect(panel).not.toContain("sponsored preview")
  const account = "0x0000000000000000000000000000000000000001"
  const sponsor = renderToStaticMarkup(
    <Capabilities
      available={{
        agentSponsor: { account, chainId: 11_155_111, maxCostWei: "1000000000000000" },
        walletDeploymentEnabled: false,
        codeCheckEnabled: true,
        deploymentReadEnabled: true,
        estimationEnabled: false,
        deploymentEnabled: false,
        verificationEnabled: true,
        verificationProvider: "sourcify",
      }}
    />
  )
  expect(sponsor).toContain(account)
  expect(sponsor).toContain("Request a sponsored preview")
  expect(sponsor).toContain("0.001 test ETH")
  expect(sponsor).toContain("Publish via Sourcify")
  expect(sponsor.match(/>Enabled</gu)).toHaveLength(7)
  expect(sponsor).toContain("Read a confirmed deployment")
  expect(sponsor).toContain("read_deployment")
  expect(panel).not.toContain("Read a confirmed deployment")
  expect(panel).toContain("Inspect and compare builds")
  expect(panel.match(/>Enabled</gu)).toHaveLength(3)
  expect(panel.match(/>Off</gu)).toHaveLength(5)
  const page = renderToStaticMarkup(<Install enabled url={canonical} />)
  expect(page).toContain("compare_artifacts")
  expect(page).toContain("check_deployed_code")
})
test("default consent is limited to read and build, with a revocation form for the owner", () => {
  const form = renderToStaticMarkup(
    <Consent
      id="test-only"
      request={{
        label: "Claude",
        redirect: "https://claude.ai/api/mcp/auth_callback",
        scope: [...scopes],
        offline: true,
      }}
      user="Developer"
    />
  )
  expect(form).toContain('action="/oauth/authorize"')
  expect(form).toContain('value="deny"')
  const inputs = form.match(/<input [^>]*>/gu) ?? []
  for (const scope of scopes) {
    const input = inputs.find((field) => field.includes(`name="${scope}"`))
    expect(input).toBeDefined()
    expect(input?.includes("checked")).toBe(scope === "contracts.read" || scope === "contracts.build")
  }
  const grants = renderToStaticMarkup(
    <Grants items={[{ id: "owner-grant", label: "Claude", expiresAt: 1000, scope: ["contracts.read"] }]} />
  )
  expect(grants).toContain('action="/connect/revoke"')
  expect(grants).toContain('value="owner-grant"')
})

test("the review page prohibits framing and keeps an Origin on same-site native consent forms", async () => {
  const routes = await config.headers?.()
  const headers = routes?.find((entry) => entry.source === "/connect/:path*")?.headers
  expect(headers).toContainEqual({ key: "X-Frame-Options", value: "DENY" })
  expect(headers).toContainEqual({ key: "Referrer-Policy", value: "strict-origin" })
  expect(buildPostHogPageviewUrl("https://w3gpt.ai", "/connect", "consent=a&deploy=b&verify=c&status=d")).toBe(
    "https://w3gpt.ai/connect"
  )
})

test("closed sponsor quotes explain recovery without offering approval or claiming a send", () => {
  const id = "9946fba4-c64c-4450-b965-2936b404a068"
  const closed = renderToStaticMarkup(
    <RequestStatus
      id={id}
      outcome={{
        status: "expired",
        expiryReason: "fee_cap_exceeded",
        message:
          "The new network fee estimate exceeds the reviewed fee cap. Nothing was signed or sent for this request.",
      }}
    />
  )
  expect(closed).toContain("Quote expired before signing")
  expect(closed).toContain("Nothing was signed or sent for this request")
  expect(closed).toContain(`href="/connect?status=${id}"`)
  expect(closed).not.toContain("Approve and send")
  expect(closed).not.toContain("/connect?deploy=")
  const waiting = renderToStaticMarkup(
    <RequestStatus id={id} outcome={{ status: "awaiting_approval", expiresAt: 10_000 }} />
  )
  expect(waiting).toContain("Review open until Thu, 01 Jan 1970 00:00:10 GMT")
  const expired = renderToStaticMarkup(<RequestStatus id={id} outcome={{ status: "expired" }} />)
  expect(expired).toContain("This review has closed")
  expect(expired).not.toContain("before signing")
})

test("status refresh is read-only and offers source links only for a confirmed match", () => {
  const id = "9946fba4-c64c-4450-b965-2936b404a068"
  const transactionUrl = "https://explorer.invalid/tx/example"
  const sourceUrl = "https://explorer.invalid/address/contract#code"
  const render = (status: string, verification: string) =>
    renderToStaticMarkup(
      <RequestStatus
        id={id}
        outcome={{
          status,
          verification,
          transactionUrl,
          sourceUrl,
          address: "contract-address",
          network: { name: "Polygon Amoy", chainId: 80_002, symbol: "POL" },
          confirmations: "2",
          blockNumber: "16",
          costWei: "1000000000000000",
        }}
      />
    )
  const pending = render("pending", "verified")
  expect(pending).toContain(`href="/connect?status=${id}"`)
  expect(pending).toContain(transactionUrl)
  expect(pending).not.toContain("contract-address")
  expect(pending).not.toContain(sourceUrl)
  expect(render("confirmed", "mismatch")).not.toContain(sourceUrl)
  const confirmed = render("confirmed", "verified")
  expect(confirmed).toContain("contract-address")
  expect(confirmed).toContain("0.001 POL")
  expect(confirmed).toContain("Receipt block")
  expect(confirmed).toContain(sourceUrl)
  expect(confirmed).toContain("No audit was performed")
  expect(confirmed).not.toContain("Approve and send")
  expect(confirmed).not.toContain("/connect/decision")
})
