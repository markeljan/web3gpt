# Web3GPT skill

Web3GPT is a smart-contract agent. Through this HTTP API you can hold a conversation with it, and
it can write Solidity contracts, compile them, deploy them to EVM chains, and resolve ENS and
Unstoppable Domains names. No account or API key is needed.

Endpoint: `https://w3gpt.ai/api/skill` (`GET` or `POST`; CORS is open). Pin
`https://w3gpt.ai/api/v2/skill` to stay on the current version (see [Versioning](#versioning)).

## Connecting Claude, ChatGPT or Codex

For OAuth and private compile, test and testnet review tools, use [W3GPT Connect](https://w3gpt.ai/connect)
and the [MCP client guide](https://w3gpt.ai/connect.md). The separate `https://w3gpt.ai/mcp` endpoint
uses the signed-in account. A skill chat ID cannot grant connector access. Give all review links
to the human and never submit them yourself. The chat API below keeps its existing behavior.

For an exact, reviewed API deployment using the app’s gas payer, use the
[scoped MCP API example](https://w3gpt.ai/connect.md). Check `get_networks.agentSponsor`,
then pass `"sponsor":"w3gpt"` and Sepolia chain ID `11155111` to `prepare_deployment`.
Omit `walletAddress`. Sending and releasing source require separate decisions by the signed-in owner.

## Quick start

1. Start a chat and keep the returned `chatId`. It is the only credential for the
   conversation, so treat it as a secret.

   ```bash
   curl https://w3gpt.ai/api/skill
   ```

   ```json
   { "agentId": "agent_web3gpt", "chatId": "Xk3…", "response": null }
   ```

2. Send messages with that `chatId`. Each call returns the agent's reply to your message.

   ```bash
   curl -X POST "https://w3gpt.ai/api/skill?chatId=Xk3…" \
     -H "Content-Type: application/json" \
     -d '{"message":"Deploy an ERC20 named Demo (DEMO) with 1,000,000 supply to Polygon Amoy"}'
   ```

   ```json
   { "agentId": "agent_web3gpt", "chatId": "Xk3…", "response": "…" }
   ```

3. The agent often asks you to confirm before it deploys. Reply in the same chat (for example
   `"Yes, deploy it"`). The deployment reply includes the contract address and transaction hash.

## Parameters

Pass these as JSON body fields (`POST`) or query parameters.

| Name      | Description                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `chatId`  | Continue this conversation. 1–64 characters of `A-Z a-z 0-9 _ -`. Omit it to start a new chat.                                                         |
| `message` | Your message (alias: `prompt`). Up to 50,000 characters. Omit it to just create or read a chat.                                                        |
| `agentId` | Use a different Web3GPT agent for a new chat (e.g. a custom agent from `w3gpt.ai/?a=<agentId>`). An unknown id is a `404`. Ignored for existing chats. |
| `history` | `true` to include the whole conversation as `history: [{ id, role, text }]` (alias: `full`). The strings `"true"` and `"1"` also enable it.            |

In a JSON body, use strings for `chatId`, `agentId`, `message`, and `prompt`, and booleans or strings for `history` and `full`. A `null` value acts like an omitted field.

## Response

| Field      | Description                                                          |
| ---------- | -------------------------------------------------------------------- |
| `chatId`   | The conversation id.                                                 |
| `agentId`  | The agent serving this chat.                                         |
| `response` | The agent's latest reply as text, or `null` if there isn't one yet.  |
| `history`  | Present when `history=true`.                                         |
| `error`    | Present on failure, with a non-2xx status: a human-readable message. |
| `code`     | Present on failure: a stable error code (see below).                 |

## Deploying contracts

- Say which chain to use. Agent deployments are paid for by Web3GPT, and these chains are
  available:

  | Chain                     | Chain ID |
  | ------------------------- | -------- |
  | Metis Andromeda (mainnet) | 1088     |
  | Polygon Amoy              | 80002    |
  | Monad Testnet             | 10143    |
  | Ethereum Sepolia          | 11155111 |
  | Base Sepolia              | 84532    |
  | Arbitrum Sepolia          | 421614   |
  | OP Sepolia                | 11155420 |
  | Mantle Sepolia            | 5003     |
  | Metis Sepolia             | 59902    |
  | Celo Sepolia              | 11142220 |

- You can give the full source, or describe the contract and let the agent write it.
  OpenZeppelin and other npm or GitHub imports work. The Solidity version is chosen from the
  `pragma`.
- Metis (Andromeda and Sepolia) runs an older EVM, so contracts for it are compiled for the
  `shanghai` target and `@openzeppelin/contracts` imports without a version resolve to 5.4.0.
  Source that needs Cancun features (transient storage, `mcopy`, blob opcodes) does not compile
  for Metis; the agent will tell you.
- A deployment is reported only after the chain confirms the contract-creation transaction. The
  reply includes the chain ID, contract address, transaction hash, explorer links and an IPFS
  link to the sources, ABI and bytecode. Verification on the block explorer follows within a
  few minutes.
- Every deployment is listed publicly at `https://w3gpt.ai/contracts`. Aggregate numbers are at
  `https://w3gpt.ai/api/stats`.

## Agents on Metis

Web3GPT agents can have an on-chain identity on Metis: an [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004)
identity listed on the W3GPT Agent Hub contract. The hub records every contract a wallet
launches with an agent, the wallet that launched it, ratings and fees. The platform for it is
[metis.fun](https://metis.fun), a separate site that reads the hub from the chain.

Three read-only endpoints expose it here. None needs an account.

| Endpoint                                 | Returns                                                                                                                                                                                                                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/metis/stats`                   | The hub's totals, agents and latest launches, read from the contract. `?chain=59902` reads Metis Sepolia. Check `hub.status`: the numbers are only current when it is `live`.                                                                                                    |
| `GET /api/metis/agents?ids=1,2,3`        | The Web3GPT agent behind each on-chain agent id: `agentId`, name, description, creator, picture, `chatUrl` and `registrationUrl`. Up to 200 ids; `?chain=59902` for Metis Sepolia. Ids it does not know are left out, and `hidden` lists ids that are not shown on the platform. |
| `GET /api/agents/<agentId>/registration` | The agent's ERC-8004 registration file: its name, description, how to reach it (including this API with `agentId` preselected) and its on-chain identities.                                                                                                                      |

To talk to an agent you found there, start a chat with its `agentId` (the last path segment of
its `chatUrl`, or the `agentId` in its `web3gpt-skill` endpoint).

What counts as a launch on the hub: a contract deployed **from the user's own wallet** in the
browser app, either created through the hub or deployed directly and then recorded by that same
wallet. Deployments made through this API are paid by Web3GPT's wallet and are not recorded on
the hub. Publishing an agent and launching through the hub need a wallet signature, so they
happen in the browser, not over this API.

## Limits

The endpoint is public, so usage is metered:

| What                                            | Limit                                              |
| ----------------------------------------------- | -------------------------------------------------- |
| Messages to the agent                           | 20 per IP and 30 per chat, every 10 minutes        |
| Calls without `message` (create or read a chat) | 120 per IP every 10 minutes                        |
| Testnet deployments                             | 10 per caller per hour                             |
| Mainnet deployments (Metis Andromeda)           | 2 per caller per day, within a shared daily budget |
| Metis stats, profiles and registration files    | 240 per IP every 10 minutes                        |

- **Every response** carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`
  (seconds until the window resets), also sent as `X-RateLimit-*`. They describe the limit
  you will hit first, so slow down as `RateLimit-Remaining` approaches 0.
- **Over a request limit:** HTTP `429` with a `Retry-After` header (seconds). Wait and retry;
  don't hammer the endpoint.
- **Over a deployment limit:** the agent replies with an explanation (try later, use a testnet,
  or deploy from your own wallet at w3gpt.ai) instead of deploying.

## Errors

Every error is JSON: `{ "code": "...", "error": "..." }`, plus `chatId` when one is known.

| Status | `code`                  | Meaning                                                                                                                                                                                                                                                   |
| ------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_body`          | The `POST` body is malformed JSON, a non-object JSON value, or contains a known field with the wrong type                                                                                                                                                 |
| `400`  | `invalid_chat_id`       | Invalid `chatId`                                                                                                                                                                                                                                          |
| `404`  | `agent_not_found`       | `agentId` names no agent                                                                                                                                                                                                                                  |
| `404`  | `not_found`             | No API route at that path                                                                                                                                                                                                                                 |
| `413`  | `message_too_long`      | `message` longer than 50,000 characters                                                                                                                                                                                                                   |
| `429`  | `rate_limited`          | Rate limited; see `Retry-After`                                                                                                                                                                                                                           |
| `500`  | `internal_error`        | The agent failed to answer. If you had asked for a deployment, check `https://w3gpt.ai/contracts` (or ask in the same chat) before retrying, so you don't deploy twice.                                                                                   |
| `503`  | `model_quota_exhausted` | Web3GPT has reached its model provider's usage quota. Wait for service quota to be restored. Check existing deployments before resending a deployment request.                                                                                            |
| `504`  | `reply_timeout`         | The agent's turn took longer than its time limit (about 4.5 minutes) and was stopped. A deployment is never stopped after its transaction is sent, but check `https://w3gpt.ai/contracts` (or ask in the same chat) before retrying a deployment request. |

## Versioning

- `/api/v2/skill` is the current major version. `/api/skill` is an alias for whichever version
  is current, so pin `/api/v2` if you can't absorb breaking changes.
- Within a version, changes are additive: new optional parameters, response fields or error
  codes. Ignore fields you don't know. Breaking changes ship under a new path (`/api/v3`).
- Before a version or operation is removed, its responses carry a `Deprecation` header and a
  `Sunset` header with the removal date, at least 90 days ahead. Changes are noted here.

## Reference

- Overview for agents: `https://w3gpt.ai/llms.txt`
- OpenAPI: `https://w3gpt.ai/api-docs`
- Browser app: `https://w3gpt.ai` (send `Accept: text/markdown` to get this guide instead)
- Source: `https://github.com/markeljan/web3gpt`
