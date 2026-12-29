import { expect, test } from "bun:test"
import { GET } from "@/app/.well-known/mcp-registry-auth/route"

const PROOF_RECORD = /^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/]{43}=\n$/u

// The registry accepts nothing but one proof record as the whole body.
test("the MCP registry can read the public key of this site", async () => {
  const response = GET()
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toContain("text/plain")
  expect(await response.text()).toMatch(PROOF_RECORD)
})
