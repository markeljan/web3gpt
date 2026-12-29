// The MCP registry reads this record to check that whoever publishes `ai.w3gpt/*` controls
// this site. It is the public half of a key that was used once and then deleted, so a new
// version of the listing needs a new key here (docs/connect-operations.md).
const RECORD = "v=MCPv1; k=ed25519; p=eYn69iqxHmGCj8C24KMT1tMsuKLTT9ytI2aa0Cjuhew="

export const GET = () => new Response(`${RECORD}\n`, { headers: { "Content-Type": "text/plain; charset=utf-8" } })
