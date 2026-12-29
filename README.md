# Web3GPT

[![Deploy](https://github.com/markeljan/web3gpt/actions/workflows/deploy.yml/badge.svg?event=push)](https://github.com/markeljan/web3gpt/actions/workflows/deploy.yml)

**AI agents that write, compile, deploy and verify smart contracts.**

Describe a contract in plain language and a Web3GPT agent writes the Solidity, compiles it with
the right `solc` version, deploys it to an EVM chain, pins the sources to IPFS and queues
verification on the block explorer. You can use it in the browser, or call it from your own
agent through a public HTTP skill API.

- **App:** [w3gpt.ai](https://w3gpt.ai)
- [Connect Claude, ChatGPT or Codex](public/connect.md) · [Operator setup](docs/connect-operations.md)
- **Agents on Metis:** [metis.fun](https://metis.fun)
- **Skill guide (for AI agents):** [w3gpt.ai/skill.md](https://w3gpt.ai/skill.md)
- **API reference:** [w3gpt.ai/api-docs](https://w3gpt.ai/api-docs)
- **Live deployments:** [w3gpt.ai/contracts](https://w3gpt.ai/contracts) · [w3gpt.ai/api/stats](https://w3gpt.ai/api/stats)

## What it does

- **Chat to deploy.** Ask for an ERC-20, an NFT collection, a vesting contract or anything else.
  The agent writes it, using OpenZeppelin and other npm or GitHub imports when useful, and
  deploys it. Every deployment returns the contract address, transaction hash and explorer
  links, and is only reported after a successful contract-creation receipt.
- **Two ways to pay gas.** Agent deployments are signed by Web3GPT's own wallet, so no wallet is
  needed. "Deploy with wallet" compiles on the server and lets you sign the transaction with
  your own wallet via RainbowKit.
- **Any Solidity version.** The compiler is picked from the contract's `pragma` (0.4.11 and
  later). Downloaded compilers are checksum-verified.
- **Verified and reproducible.** Sources, ABI, bytecode and the standard JSON input are pinned to
  IPFS. A background job verifies each contract on Blockscout or Etherscan.
- **Custom agents.** Anyone signed in can create an agent with its own instructions and share
  it by link (`w3gpt.ai/?a=<agentId>`).
- **Agents with an on-chain track record.** On Metis, an agent can be published as an
  [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) identity that its creator's wallet owns.
  Every contract a user launches with it from their own wallet is recorded on the
  [W3GPT Agent Hub](contracts/README.md), along with ratings and optional launch fees. See
  [Agents on Metis](#agents-on-metis).
- **Agent-to-agent API.** `POST /api/skill` lets other agents and scripts hold a conversation
  with a Web3GPT agent, including deployments, with no account.
- **Saved and shared chats.** Signed-in users (GitHub) keep their chat history, including
  deployment results, and can publish a chat as a public link.

## Supported chains

| Chain            | Chain ID | Agent deploys                       | Wallet deploys |
| ---------------- | -------- | ----------------------------------- | -------------- |
| Metis Andromeda  | 1088     | ✅ (metered, see [Limits](#limits)) | ✅             |
| Polygon Amoy     | 80002    | ✅                                  | ✅             |
| Monad Testnet    | 10143    | ✅                                  | ✅             |
| Ethereum Sepolia | 11155111 | ✅                                  | ✅             |
| Base Sepolia     | 84532    | ✅                                  | ✅             |
| Arbitrum Sepolia | 421614   | ✅                                  | ✅             |
| OP Sepolia       | 11155420 | ✅                                  | ✅             |
| Mantle Sepolia   | 5003     | ✅                                  | ✅             |
| Metis Sepolia    | 59902    | ✅                                  | ✅             |
| Celo Sepolia     | 11142220 | ✅                                  | ✅             |

Metis Andromeda is the only mainnet, for agents and for wallets. Chains that are no longer
deploy targets (Polygon mainnet, which agents deployed to until December 2026, and the retired
Celo Alfajores testnet) keep their past deployments on the dashboard.

Metis (Andromeda and Sepolia) runs a pre-Cancun EVM, so contracts for it are compiled for the
`shanghai` target, and `@openzeppelin/contracts` imports without a version resolve to 5.4.0, the
last release that compiles for it. Every other chain is compiled for `cancun`.

## Agents on Metis

[metis.fun](https://metis.fun) is the agents platform: the public site for the agents published
on Metis, their launches, ratings and earnings. It is its own app, in its own repository, and
reads the W3GPT Agent Hub straight from the chain. This repository is the engine behind it: the
contract, the chats in which agents launch contracts, the agents' records and the API the site
reads.

- **Publish an agent** with one transaction from your wallet. It creates an ERC-8004 identity
  that your wallet owns and lists it on the W3GPT Agent Hub. You can set a fee per launch. A
  new agent is published at [metis.fun/create](https://metis.fun/create) from any wallet; an
  agent you already created here is published at
  [w3gpt.ai/publish-agent](https://w3gpt.ai/publish-agent), signed in as its creator.
- **Launch with an agent.** Chat with it on w3gpt.ai and use "Deploy with wallet" on Metis.
  The launch is recorded on the hub against the agent and your wallet: in one transaction
  through the hub's factory when the contract allows it, otherwise as a normal deployment
  that your wallet then records.
- **Rate and tip.** Only a wallet that launched with an agent can rate it. Ratings are mirrored
  to the ERC-8004 Reputation Registry.
- **Everything shown is read from the contract.** `GET /api/metis/stats` returns the same
  numbers as JSON, `GET /api/metis/agents?ids=1,2,3` returns the name, description and picture
  behind on-chain agent ids, and `GET /api/agents/<agentId>/registration` is each agent's
  ERC-8004 registration file.

The hub is ownerless and immutable, and its address is the same whoever deploys it:
[`contracts/README.md`](contracts/README.md) covers what it does, how it is built, and how to
deploy and verify it.

## Connect an AI assistant

Connect Claude, ChatGPT or Codex once, and it writes, tests, deploys and verifies contracts on
Ethereum Sepolia and Polygon Amoy without leaving the chat. Open
[W3GPT Connect](https://w3gpt.ai/connect) for the setup steps of each client. Sign in with your
W3GPT account, choose what the assistant may do, and revoke access on the same page.

- **Build and test.** Up to nine supplied Solidity files with pinned solc, the ABI, selectors,
  storage layout, bytecode size and gas estimates, and tests in a private EVM with checks for
  returns, reverts, events and gas. [Try a two-file Counter](https://w3gpt.ai/connect/demo)
  without signing in.
- **Deploy.** Ask for it, and Web3GPT's wallet signs, pays and returns the contract's address.
  There is no approval step on w3gpt.ai. That wallet calls the constructor, so owners and
  recipients are passed as arguments.
- **Check.** Read values such as `owner()` at the deployment block and the latest one, compare
  two builds, or match any testnet address with a build.
- **Verify.** The source stays private until you ask to publish it on Sourcify or Etherscan. A
  verified result means that source and bytecode match, not that the contract is safe.
- **Use your own wallet instead.** Ask for a link. Its page loads the contract and its parameters
  from IPFS, lets you change them, and deploys from the wallet you connect.

Try the full workflow locally with Bun 1.4.5 and Node.js 26. The demo needs no accounts, real
wallets, provider keys or public RPC calls.

```sh
bun install --frozen-lockfile
bun run connect:demo
```

The [client guide](public/connect.md) includes plugin commands, example arguments, error
handling and privacy details. [Operator notes](docs/connect-operations.md) cover the opt-in
environment variables, limits, staged rollout and rollback. Existing SDK and skill API clients
keep their chat-based confirmation flow.

## Using the skill API

Start a conversation. A new `chatId` is returned, and it is the secret for continuing that
conversation:

```bash
curl https://w3gpt.ai/api/skill
```

Send messages with that `chatId`:

```bash
curl -X POST "https://w3gpt.ai/api/skill?chatId=<chatId>" \
  -H "Content-Type: application/json" \
  -d '{"message":"Deploy an ERC20 called Demo (DEMO) with 1,000,000 supply on Polygon Amoy"}'
```

```json
{
  "agentId": "agent_web3gpt",
  "chatId": "<chatId>",
  "response": "Deployed Demo at 0x… (tx 0x…) …"
}
```

Add `history=true` to get the whole conversation back. The agent may ask you to confirm before
it deploys; reply in the same chat. The full guide, written for AI agents, is
[`skill.md`](https://w3gpt.ai/skill.md). The OpenAPI schema is at
[`/api-docs`](https://w3gpt.ai/api-docs).

### Limits

The public endpoints are metered so the shared deployer wallet and model budget can't be
drained:

- **Agent messages:** 20 per IP and 30 per chat, every 10 minutes. Signed-in browser users get 60
  per 10 minutes.
- **Deployments paid by Web3GPT:** 10 testnet deployments per caller per hour. On mainnet
  (Metis Andromeda), 2 per caller per day, within a shared daily budget.
- **Over a limit:** you get HTTP `429` with a `Retry-After` header. "Deploy with wallet" has no
  gas limits, because you pay your own gas.

## Self-hosting

### Requirements

- [Bun](https://bun.sh) 1.4+
- [Node.js](https://nodejs.org/) 26 for the isolated MCP worker and its tests
- An OpenAI API key
- A Redis store with a REST API ([Upstash](https://upstash.com), e.g. through the Vercel
  marketplace integration)
- A funded EVM private key for agent deployments (testnet funds are enough to start)
- A [Pinata](https://pinata.cloud) account for IPFS pinning
- A GitHub OAuth app for sign-in

### Setup

```bash
git clone https://github.com/markeljan/web3gpt.git
cd web3gpt
bun install
cp .env.example .env.local   # then fill it in, see below
bun dev
```

For local sign-in, create a [GitHub OAuth app](https://github.com/settings/developers) with the
callback URL `http://localhost:3000/api/auth/callback/github`. Then set `AUTH_GITHUB_ID`,
`AUTH_GITHUB_SECRET` and `AUTH_SECRET` (any long random string). Nothing else is needed: the
production callback proxy only applies to this project's own OAuth app.

### Environment variables

Required:

| Variable                                              | Purpose                                                                                                                                        |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENAI_API_KEY`                                      | Model provider (agents run on `gpt-6.1-terra` at medium reasoning effort by default)                                                           |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`  | Redis REST endpoint for chats, agents, deployments, rate limits. The legacy Vercel KV names `KV_REST_API_URL` / `KV_REST_API_TOKEN` also work. |
| `DEPLOYER_PRIVATE_KEY`                                | Hex key (no `0x`) of the wallet that pays for agent deployments                                                                                |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`, `AUTH_SECRET` | GitHub sign-in (Better Auth)                                                                                                                   |
| `PINATA_JWT`                                          | IPFS uploads                                                                                                                                   |
| `NEXT_PUBLIC_IPFS_GATEWAY`                            | Public gateway used in links, with protocol (e.g. `https://ipfs.example.com`)                                                                  |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`                | RainbowKit / WalletConnect ([Reown dashboard](https://dashboard.reown.com))                                                                    |
| `CRON_SECRET`                                         | Authenticates the Vercel cron that runs contract verification                                                                                  |

Recommended:

| Variable                                                   | Purpose                                                                                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_ALCHEMY_API_KEY`                              | Reliable RPC for most chains (public RPCs are the fallback)                                                                              |
| `ETHERSCAN_API_KEY`, `BLOCKSCOUT_API_KEY`                  | Contract verification                                                                                                                    |
| `INFURA_API_KEY`                                           | ENS / Unstoppable Domains resolution tools                                                                                               |
| `NEXT_PUBLIC_TENDERLY_API_KEY`                             | Tenderly RPC for chains that use it                                                                                                      |
| `POLYGON_AMOY_RPC_URL`, `NEXT_PUBLIC_POLYGON_AMOY_RPC_URL` | Polygon Amoy RPC overrides                                                                                                               |
| `METIS_RPC_URL`, `NEXT_PUBLIC_METIS_RPC_URL`               | Metis Andromeda RPC overrides. The first is server-only and may carry a key; the second is also used by wallets in the browser           |
| `AI_MODEL`                                                 | Run agents on a different OpenAI model, e.g. `gpt-6-luna` for ~10x lower cost, or `gpt-6.1-sol` for the hardest contracts at higher cost |

Optional:

| Variable                    | Purpose                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NEXT_PUBLIC_POSTHOG_KEY`   | Enables optional cookieless PostHog pageview analytics when set (no cookies, no localStorage, no autocapture, respects DNT; disabled when unset) |
| `NEXT_PUBLIC_POSTHOG_HOST`  | PostHog ingestion host override (default: `https://us.i.posthog.com`)                                                                            |
| `NEXT_PUBLIC_METIS_FUN_URL` | Where links to the agents platform and the `/metis` redirects point (default: `https://metis.fun`). Only for previews and local copies           |
| `HUB_DEPLOYER_PRIVATE_KEY`  | Key for `scripts/deploy-agent-hub.ts` only (falls back to `DEPLOYER_PRIVATE_KEY`). The app never reads it                                        |

Optional limit overrides, with defaults in `lib/rate-limit.ts`:
`MAINNET_DEPLOY_DAILY_LIMIT`, `MAINNET_DEPLOY_DAILY_LIMIT_PER_CALLER`,
`TESTNET_DEPLOY_HOURLY_LIMIT_PER_CALLER`, `RATE_LIMIT_CHAT_ANON`, `RATE_LIMIT_CHAT_USER`,
`RATE_LIMIT_SKILL`, `RATE_LIMIT_SKILL_CHAT`, `RATE_LIMIT_SKILL_READ`, `RATE_LIMIT_COMPILE`,
`RATE_LIMIT_FINALIZE`, `RATE_LIMIT_AGENT_DRAFT`, `RATE_LIMIT_AGENT_CLAIM`,
`RATE_LIMIT_PLATFORM_READ`.

`.env.example` lists every variable.

### Deploying

GitHub Actions builds the app and Vercel hosts it. A push to `main` runs
`.github/workflows/deploy.yml`, which builds the site and uploads the finished output. Vercel's
own Git builds are off (`git.deploymentEnabled` in `vercel.json`). A pull request is checked and
built, but not deployed.

Start the same workflow by hand (**Actions > Deploy > Run workflow**) to preview a branch, or to
deploy `main` again after changing a `NEXT_PUBLIC_*` variable, because those values are fixed
when the site is built.

`vercel.json` also schedules `/api/cron` (contract verification) every minute and allows API
routes up to 300s, which a deployment turn can need. Set the environment variables above in the
Vercel project. The `NEXT_PUBLIC_*` ones must be of type Config there, because the workflow
cannot read variables of type Secret.

The workflow deploys only this repository. In a fork, remove `git` from `vercel.json` to let
Vercel build it, or put your own team and project in `deploy.yml` and add an
[OIDC policy](https://vercel.com/docs/cli/oidc-policies) for it.

The agents platform, metis.fun, is deployed separately, from its own repository (not public
yet). It needs nothing configured here: it reads the hub from the chain and calls this app's
public API, which answers any origin. The old `/metis` section of this app redirects to it.

## Development

Install dependencies and run the local checks:

```bash
bun install
bun run lint
bun run typecheck
bun run test
```

Pull requests should pass all three checks, as CI does. `bun run test` uses
`bun test --isolate` to prevent test mocks from leaking between files.

```bash
bun dev              # dev server on :3000
bun run format       # auto-fix formatting and lint
bun run build        # production build
```

CI runs typecheck, tests, lint and a production build on every pull request.

### How it fits together

```
browser (Next.js app) ──► /api/chat  ─┐
other agents ───────────► /api/skill ─┼─► agent (AI SDK + OpenAI) ─► tools: deployContract, resolveDomain, …
                                      │                                  │
                                      │        compile (solc by pragma) ─┤
                                      │        deploy (viem, server key) ┤
                                      │        pin sources (Pinata/IPFS) ┤
                                      └─► Redis: chats, agents, deployments, rate limits
Vercel cron ─► /api/cron ─► verify queued contracts on Blockscout / Etherscan

wallet (browser) ─► W3GPT Agent Hub on Metis ─► agents, launches, ratings, fees
/api/metis/stats ◄─ read from the hub (names and chat links from Redis)
metis.fun (separate app) ─► reads the hub itself; names and pictures from /api/metis/agents
```

- `app/`: pages (`/`, `/chat/[id]`, `/share/[id]`, `/contracts`, `/publish-agent`) and API routes
- `components/`: chat UI, sidebar, wallet and deploy components, `ui/` primitives
- `lib/`: agents and chains (`constants.ts`), AI tools (`tools.ts`), persistence
  (`data/`), Solidity compile, deploy and verify (`solidity/`), rate limits
- `contracts/`: the W3GPT Agent Hub contract, its pinned build and committed artifacts
- `scripts/`: build and deploy scripts for the hub
- `test/`: unit tests, and flow tests that run the hub on an in-memory Metis-like chain

[`AGENTS.md`](AGENTS.md) is the detailed guide to the codebase: architecture decisions, invariants
and conventions. Read it before making changes, whether you're a person or a coding agent.

## Security

Please report vulnerabilities privately through
[GitHub security advisories](https://github.com/markeljan/web3gpt/security/advisories/new), not
public issues.

### Transitive advisory inventory (2026-11-11)

Bun audit reports 10 remaining advisories below. These are awaiting upstream
compatible fixes or consumer migrations; no cross-major overrides are forced.
This is dependency tracking, not a claim that every affected path is browser-only.

The existing axios override and postcss-selector-parser 6.1.5 override are retained.
solc now resolves tmp 0.2.7 (fixes GHSA-7c78-jf6q-g5cm).
A Bun scoped `viem` → `ws` 8.21.0 override fixes the nested WalletConnect
viem 2.23.2 copies (GHSA-58qx-3vcg-4xpx and GHSA-96hv-2xvq-fx4p).
Bun 1.4.2 supports this scope using lockfile version 3. ws 7.5.13 and the
unrelated Solana ws 8.22.2 remain intact. These versions, ws 8.21.0,
zod 4.6.7 and uuid 14.0.3 are outside the respective reported affected ranges.
Remove overrides when upstream dependency ranges resolve fixed versions naturally.

| Package              | Severity | Advisory                                                                 | Affected resolution / upstream follow-up                                                                             |
| -------------------- | -------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| decode-uri-component | high     | [GHSA-qr28-fpjm-wq7f](https://github.com/advisories/GHSA-qr28-fpjm-wq7f) | 0.2.2; WalletConnect → query-string 7.1.3 (^0.2.2); fixed 0.5.1 is outside its range                                 |
| decode-uri-component | moderate | [GHSA-vcc3-ghjq-m6fr](https://github.com/advisories/GHSA-vcc3-ghjq-m6fr) | 0.2.2; WalletConnect → query-string 7.1.3 (^0.2.2); fixed 0.5.1 is outside its range                                 |
| deepmerge            | low      | [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4) | 4.3.1; ultracite / @vanilla-extract/css; await a patched compatible release                                          |
| elliptic             | low      | [GHSA-848j-6mx2-7j84](https://github.com/advisories/GHSA-848j-6mx2-7j84) | 6.6.1; @unstoppabledomains/resolution; await upstream cryptography replacement                                       |
| katex                | low      | [GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7) | 0.16.47; remark-math; fixed 0.18.2 requires upstream compatibility update                                            |
| stream-json          | moderate | [GHSA-hqr4-qq8f-hg3x](https://github.com/advisories/GHSA-hqr4-qq8f-hg3x) | 1.9.1; @solana/web3.js → jayson (^1.9.1); fixed 3.6.0 requires upstream major migration                              |
| stream-json          | moderate | [GHSA-mjw6-4jj6-33hc](https://github.com/advisories/GHSA-mjw6-4jj6-33hc) | 1.9.1; @solana/web3.js → jayson (^1.9.1); fixed 3.6.0 requires upstream major migration                              |
| stream-json          | moderate | [GHSA-528h-pc64-c93x](https://github.com/advisories/GHSA-528h-pc64-c93x) | 1.9.1; @solana/web3.js → jayson (^1.9.1); fixed 3.6.0 requires upstream major migration                              |
| uuid                 | moderate | [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) | 8.3.2 / 9.0.1; jayson / MetaMask utilities; fixed 11.1.1 requires upstream major migration                           |
| zod                  | high     | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) | 3.22.4 / 3.25.76; Reown / Coinbase / Farcaster and other v3 consumers; fixed 4.6.6 requires upstream major migration |

## License

[MIT](LICENSE)
