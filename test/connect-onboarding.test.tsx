import { expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { renderToStaticMarkup } from "react-dom/server"
import codex from "@/.agents/plugins/marketplace.json"
import claude from "@/.claude-plugin/marketplace.json"
import { Capabilities } from "@/components/connect/capabilities"
import { ClaudeCodeSetup, DesktopSetup, Install } from "@/components/connect/install"
import { Consent, Grants } from "@/components/connect/permissions"
import { scopes, tools } from "@/lib/connect/schema"
import { buildPostHogPageviewUrl } from "@/lib/posthog"
import config from "@/next.config"
import claudeManifest from "@/plugins/w3gpt/.claude-plugin/plugin.json"
import claudeMcp from "@/plugins/w3gpt/.mcp.json"
import portable from "@/plugins/w3gpt/mcp.json"
import manifest from "@/plugins/w3gpt/plugin.json"

const canonical = "https://w3gpt.ai/mcp"
// Tools and fields of the approval step that ended with version 2.0.
const retired = /prepare_deployment|request_verification|agentSponsor|walletAddress/u

test("both marketplace paths resolve to the same version, skill and remote OAuth service", async () => {
  expect(claude.name).toBe("w3gpt-tools")
  expect(codex.name).toBe(claude.name)
  expect(codex.plugins[0].source.path).toBe(claude.plugins[0].source)
  expect(codex.plugins[0].source.path).toBe("./plugins/w3gpt")
  expect(manifest.name).toBe(claudeManifest.name)
  expect(manifest.version).toBe(claudeManifest.version)
  expect(claudeMcp.w3gpt).toEqual({ type: "http", url: canonical })
  // Codex skips a server whose entry has a field that it doesn’t know, such as `extensions`.
  expect(portable.mcpServers).toEqual({ w3gpt: { type: "streamable-http", url: canonical } })
  const { onboardingSkill } = manifest.extensions["com.openai"]
  const skill = await readFile(`plugins/w3gpt/${onboardingSkill}`, "utf8")
  expect(manifest.description).toBe(claudeManifest.description)
  expect(claude.plugins[0].description).toBe(manifest.description)
  // Skill and guide name every tool, and none that is gone.
  const guide = await readFile("public/connect.md", "utf8")
  for (const text of [skill, guide]) {
    for (const name of Object.keys(tools)) {
      expect(text).toContain(`\`${name}\``)
    }
    expect(text).not.toMatch(retired)
  }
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

test("ChatGPT’s steps say which plans they are for, and Claude’s don’t", async () => {
  const page = renderToStaticMarkup(<DesktopSetup client="chatgpt" url={canonical} />)
  const guide = await readFile("public/connect.md", "utf8")
  for (const text of [page, guide]) {
    expect(text).toContain("ChatGPT Business, Enterprise and Edu on the web")
    expect(text).toContain("https://help.openai.com/en/articles/12584461")
  }
  expect(renderToStaticMarkup(<DesktopSetup client="claude" url={canonical} />)).not.toContain("ChatGPT")
})

test("availability and copy prompts show what the host actually enables", () => {
  const off = {
    deploymentEnabled: false,
    verificationEnabled: false,
    verificationProvider: null,
    deployLinkEnabled: false,
    codeCheckEnabled: true,
    deploymentReadEnabled: false,
  }
  const panel = renderToStaticMarkup(<Capabilities available={off} />)
  expect(panel).toContain("Inspect and compare builds")
  expect(panel.match(/>Enabled</gu)).toHaveLength(3)
  expect(panel.match(/>Off</gu)).toHaveLength(4)
  expect(panel).not.toContain("W3GPT deploys for you")
  expect(panel).not.toContain("Read a confirmed deployment")
  expect(panel).not.toContain("your own wallet instead")

  const deployer = "0x0000000000000000000000000000000000000001"
  const everything = renderToStaticMarkup(
    <Capabilities
      available={{
        deployer,
        deploymentEnabled: true,
        verificationEnabled: true,
        verificationProvider: "sourcify",
        deployLinkEnabled: true,
        codeCheckEnabled: true,
        deploymentReadEnabled: true,
      }}
    />
  )
  expect(everything.match(/>Enabled</gu)).toHaveLength(7)
  expect(everything).not.toContain(">Off<")
  expect(everything).toContain(deployer)
  expect(everything).toContain("W3GPT deploys for you")
  expect(everything).toContain("Verify on Sourcify")
  expect(everything).toContain("Read a confirmed deployment")
  expect(everything).toContain("Deploy from your own wallet instead")
  const page = renderToStaticMarkup(<Install enabled url={canonical} />)
  expect(page).toContain("compare_artifacts")
  expect(page).toContain("check_deployed_code")
})

test("consent offers every requested permission with what it allows, and the owner can revoke it", () => {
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
    expect(input).toContain("checked")
  }
  expect(form).toContain("the transaction is sent right away")
  expect(form).toContain("It stays public")
  // An assistant can deploy without asking first, so the page must not promise that it will.
  expect(form).toContain("W3GPT asks for no other approval after this. Whether your assistant asks you")
  const grants = renderToStaticMarkup(
    <Grants items={[{ id: "owner-grant", label: "Claude", expiresAt: 1000, scope: ["contracts.read"] }]} />
  )
  expect(grants).toContain('action="/connect/revoke"')
  expect(grants).toContain('value="owner-grant"')
})

test("pages that ask for a permission or a signature can’t be framed, and consent forms keep an Origin", async () => {
  const routes = await config.headers?.()
  const headers = routes?.find((entry) => entry.source === "/connect/:path*")?.headers
  expect(headers).toContainEqual({ key: "X-Frame-Options", value: "DENY" })
  expect(headers).toContainEqual({ key: "Referrer-Policy", value: "strict-origin" })
  const own = routes?.find((entry) => entry.source === "/deploy/:path*")?.headers
  expect(own).toContainEqual({ key: "X-Frame-Options", value: "DENY" })
  expect(own?.find(({ key }) => key === "Content-Security-Policy")?.value).toContain("frame-ancestors 'none'")
  expect(buildPostHogPageviewUrl("https://w3gpt.ai", "/connect", "consent=a&deploy=b&verify=c&status=d")).toBe(
    "https://w3gpt.ai/connect"
  )
})
