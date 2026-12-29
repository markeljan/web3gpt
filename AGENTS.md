# AGENTS.md

The working guide to this codebase for people and coding agents. It covers architecture,
invariants that must not be broken, and conventions. The [README](README.md) covers what the
product is and how to run it.

## What this is

Web3GPT is a single Next.js 16 (App Router) app. AI agents write, compile, deploy and verify
Solidity contracts. People use it in the browser at w3gpt.ai, and other agents use it through
the public skill API (`/api/skill`). On Metis, what users' own wallets launch with an agent is
recorded on the project's own contract, the W3GPT Agent Hub (`contracts/`).

The agents platform that shows the hub, metis.fun, is a separate app in its own repository
(`metis-fun`, not public yet). It reads the hub from the chain itself, sends wallet transactions
to it, and uses this app for everything else: agent profiles and publishing (`/api/metis/*`),
registration files, and the chats in which launches happen. This repository owns the contract,
and metis-fun carries copies of its ABI, creation bytecode and addresses.

| Concern                   | Choice                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Runtime / package manager | Bun, at the version `packageManager` in `package.json` names (`bun.lock` is committed)                        |
| Framework                 | Next.js 16 App Router, React 19, TypeScript (strict)                                                          |
| UI                        | Tailwind CSS 4 (configured in `app/globals.css`), Radix UI, shadcn-style primitives in `components/ui/`       |
| AI                        | Vercel AI SDK 7 (`ai`, `@ai-sdk/react`, `@ai-sdk/openai`), OpenAI Responses API, model from `lib/ai-model.ts` |
| Auth                      | Better Auth, GitHub provider, stateless cookie sessions                                                       |
| Web3                      | viem, wagmi 2 + RainbowKit (wallet deploys), `solc` (compiles)                                                |
| Storage                   | Upstash Redis over REST (`@upstash/redis`; shared client in `lib/redis.ts`)                                   |
| Files                     | Pinata (public IPFS)                                                                                          |
| Lint / format             | Bun's own linter and formatter, set up by Ultracite                                                           |

## Commands

```bash
bun install
bun dev              # :3000
bun run typecheck    # Next's route types, then bun check
bun run test         # builds the worker, then runs the test files in parallel (Node 26 required)
bun run connect:demo # loopback MCP, real solc and EVM, mocked network and explorer
bun run lint         # must report 0 errors and 0 warnings
bun run format       # ultracite fix
bun run build        # no environment variables required

bun scripts/build-agent-hub.ts            # rebuild the hub's artifacts and ABI after changing the contract
bun scripts/deploy-agent-hub.ts --chain 59902   # dry run; --send deploys, --verify verifies
```

CI (`.github/workflows/ci.yml`) runs `bun install --frozen-lockfile`, typecheck and lint on every
PR, then the tests and `next build` side by side. The build needs no environment
variables; the runtime app still requires configuration (see `.env.example`).
A push to `main` is built and deployed by `.github/workflows/deploy.yml` (see
[Builds and releases](#builds-and-releases)).
The commit hook in `.githooks` fixes and formats the staged files. `bun install` turns it on.

## Map

- `app/`
  - `page.tsx`: chat entry point; `?a=<agentId>` selects the agent
  - `chat/[id]`: a signed-in user's saved chat (owner only)
  - `share/[id]`: a published chat (public, read-only)
  - `contracts/`: public dashboard of recorded deployments
  - `connect/`, `mcp/`, `oauth/`: W3GPT Connect, the MCP server for Claude, ChatGPT and Codex
  - `deploy/[cid]`: a contract from W3GPT Connect, loaded from IPFS for people who want to deploy
    it from their own wallet
  - `publish-agent/`: a signed-in creator puts an agent they already have here on-chain. (A new
    agent is published on metis.fun, from any wallet)
  - `sign-in/`: goes straight on to GitHub. Another site's frame, such as Farcaster on the web, opens
    it in a new tab
  - `api/chat`: streaming chat for the browser (AI SDK UI message stream)
  - `api/skill`: public JSON chat API for other agents (`GET`/`POST`, `chatId` is the secret)
  - `api/wallet-deploy/{prepare,finalize}`: compile for, then record, a user-signed deployment
  - `api/cron`: Vercel cron that drives the verification queue
  - `api/metis/agents/{draft,claim}`: reserve an agent, then publish it once its on-chain
    registration is read back. Called by metis.fun's browser pages and by `/publish-agent`
  - `api/metis/agents`: public profiles (name, description, creator, picture) behind on-chain
    agent ids, and which ids are hidden. metis.fun's server reads this
  - `api/metis/stats`: the hub's numbers as public JSON
  - `api/agents/[id]/registration`: an agent's ERC-8004 registration file (its on-chain `agentURI`)
  - `api/stats`, `api/og`, `api/api-docs`, `api/farcaster`, `api/auth/[...all]`
- `components/`
  - `chat/`: chat shell, message rendering (text, reasoning, tool parts), composer
  - `header/`, `sidebar/`: app chrome
  - `miniapp-initializer.ts`: loads the Farcaster SDK, only in a frame or a web view, and tells
    the Farcaster client that the app is ready. Before that it asks wallets to announce
    themselves again: wagmi asks once at the start, when the SDK is not there yet to pass the
    question on to the Farcaster wallet
  - `highlighted-code.tsx`: code with colours. It downloads `code-highlighter.tsx` only once there is
    code to show, so import that file nowhere else. A page that has code in it from the start wraps
    it in `HighlighterProvider`, and then the server sends the colours too
  - `publish-agent-form.tsx`: the one form here that sends a hub transaction
  - `connect/`, `deploy-link/`: the Connect page, and the form at `/deploy/<cid>`
  - `providers/web3-provider.tsx`: wagmi, RainbowKit, React Query
  - `ui/`: shared primitives; change only when the primitive itself must change
- `lib/`
  - `constants.ts`: built-in agents, chains, RPC URLs, compiler default
  - `config.ts`: chain lookup, explorer details, app URLs
  - `agent-chat.ts`: system prompt, history window, `streamAgentReply` / `generateAgentReply`
  - `ai-model.ts`: the OpenAI model and reasoning effort (`gpt-6.1-terra` at medium, model
    overridable with `AI_MODEL`)
  - `tools.ts`: tools the model can call (`deployContract`, `resolveDomain`, `resolveAddress`,
    `createAgent`)
  - `redis.ts`: the one Redis client (reads `UPSTASH_REDIS_REST_*`, falls back to `KV_REST_API_*`)
  - `data/kv.ts`: all persistence, with ownership checks; `data/agents.ts`, `data/ipfs.ts`
  - `solidity/`: import resolution, compiler selection and loading, compile, deploy,
    verification queue
  - `rate-limit.ts`, `deploy-limits.ts`: abuse limits
  - `chat-ownership.ts`: ownership rules for stored chats
  - `agent-hub/`: everything about the W3GPT Agent Hub. `config.ts` (addresses), `abi.ts`
    (generated), `client.ts` (is the hub deployed?), `reads.ts` and `platform.ts` (the hub's
    numbers and the agent profiles the APIs return), `launch-verification.ts` and
    `registration-verification.ts` (reading wallet transactions back from the chain),
    `wallet-launch.ts` (the transactions the browser sends), `gas.ts` (the gas limit they are
    sent with), `platform-site.ts` (links to metis.fun)
  - `data/onchain-agents.ts`: links between agents in Redis and their on-chain identities, drafts
  - `on-demand-wallets.ts`: keeps WalletConnect, MetaMask and Base from downloading before they are needed
  - `auth.ts` (server), `auth-client.ts` (browser)
- `public/skill.md`, `public/openapi.json`: public API docs (keep both in sync with `api/skill`).
  `proxy.ts` serves `skill.md` for `/` when a client sends `Accept: text/markdown`, and a markdown 404 (still status 404, via `app/api/not-found`) for paths with no page. New top-level pages must be added to `KNOWN_SEGMENTS` in `lib/not-found-markdown.ts` (a test enforces it).
  `public/llms.txt` is the entry point that links to them; update it when chains, limits or
  endpoints change.
- `contracts/`: `W3GPTAgentHub.sol`, its pinned build (`build.ts`), the deterministic deployment
  (`deployment.ts`) and committed artifacts. [`contracts/README.md`](contracts/README.md) explains it
- `scripts/`: `build-agent-hub.ts`, `deploy-agent-hub.ts`
- `test/`: unit tests. `test/helpers/` holds an in-memory Metis-like EVM and chain
  (`metis-evm.ts`, `metis-chain.ts`) and a Redis stand-in (`fake-redis.ts`)

## Invariants

These rules come from real incidents or security fixes. Breaking them reintroduces the bug.

### Identity and ownership

- `session.user.id` is the user's numeric GitHub id, the value next-auth used, and every Redis
  key is scoped by it. `mapProfileToUser` copies it to `githubId`, and the `user.create.before`
  hook forces it as the record id, recovering it from the avatar URL if needed. Never let Better
  Auth mint its own ids.
- Chat ids come from the client, and published ids are public. Ownership is always read from the
  stored record (`getChatOwnerId`), never from a request: `storeChat` claims new ids with
  `HSETNX` and refuses foreign ones; share, delete and clear check the stored owner;
  `getPublishedChat` returns nothing for unpublished chats.
- Redis deserializes values automatically (the client in `lib/redis.ts` keeps the options
  `@vercel/kv` used), so numeric ids come back as numbers. Compare owners with `isChatOwner` /
  `normalizeOwnerId`. Never construct a second Redis client; import `redis` from `@/lib/redis`.
- Exported functions in a `"use server"` file are public HTTP endpoints. Modules that only
  server code calls (`lib/actions/deploy-contract.ts`, `lib/actions/verification.ts`) are plain
  `server-only` modules. Real server actions (`lib/actions/chat.ts`) treat every argument as
  attacker-controlled.

### Money and abuse

- Agent deployments are signed by `DEPLOYER_PRIVATE_KEY`, so the server pays. The
  `deployContract` tool is metered per caller (`user:<id>` or `ip:<addr>`) in
  `lib/deploy-limits.ts`. Mainnet is any chain viem doesn't flag `testnet`. It has a per-caller
  and a shared daily budget, and fails closed if Redis is unreachable.
- `/api/chat`, `/api/skill`, `/api/wallet-deploy/*`, `/api/metis/*` and
  `/api/agents/*/registration` are rate limited (`lib/rate-limit.ts`, fixed windows in Redis).
  Meter any new public route or server-wallet tool the same way.
- The model sees only the last 40 messages (`toModelWindow`), and never a client-supplied
  `system` message: those are dropped, because history comes from the client and AI SDK 7 rejects
  system messages in `messages`. The system prompt is built on the server from the agent.
  `/api/chat` caps the body at 1 MB; `/api/skill` caps messages at 50k characters.

### W3GPT Connect

- `/connect` and `/oauth/*` use the signed-in account. `/mcp` requires a scoped, audience-bound
  bearer grant. Never equate the public skill API's chat ID with an account.
- The one account without GitHub is the test account for directory reviewers
  (`lib/connect/reviewer.ts`). It exists only on the consent page, and only while
  `W3GPT_CONNECT_REVIEWER_PASSWORD` is set. Never give it a session: everything else on the site takes
  an account's id for a GitHub id.
- See `lib/connect/`, `scripts/connect-worker.ts`, `public/connect.md` and `docs/connect-operations.md`.
  Keep compiler and EVM jobs in the restricted worker. Do not resolve remote imports, run
  host scripts or echo private source in diagnostics or logs.
- A contract must be fully deployable from the chat. Do not bring back an approval page: since
  version 2.0 `deploy_contract` sends right away from the web chat's wallet, and `verify_contract`
  publishes. Keep `destructiveHint` on every tool that sends or publishes, and say in its description
  that it needs the person's request. Whether the person is asked first is up to their assistant, and
  Claude in Auto mode usually doesn't ask. So never count on a question, and never promise one.
- A `requestId` sends at most one transaction. Keep the order in `lib/connect/deployments.ts`:
  claim the ID, reserve the nonce, store the hash, then send once. Never retry a send or
  overwrite a nonce reservation. Waiting for another nonce is safe only before signing.
- RPC answers can come from nodes that are behind each other. Data that is missing means `pending`,
  never `mismatch` (that needs data that is there and different) and never on its own `dropped`.
- Public endpoints fail often. `onNetwork` (`lib/connect/chain.ts`) then starts an operation again on
  the next one, so use it only for what can be repeated: reads, and what happens before signing. The
  signed transaction goes out once, to the endpoint that estimated it. When the operator set an
  endpoint, no other is asked.
- W3GPT's wallet deploys for Connect on Sepolia and Polygon Amoy only, with zero value, only in
  production, and only while `W3GPT_CONNECT_AGENT` names its address. It is the constructor's
  caller, so the tools tell assistants to pass owners as arguments. Keep the nonce lock it shares
  with the web chat (`lib/solidity/agent-deployer.ts`), the daily budgets
  (`lib/connect/chain.ts`) and the limits of both. Test only with local doubles unless the
  operator explicitly authorizes a live action.
- The source stays private until the person asks for `verify_contract` or `create_deploy_link`.
  No other tool may publish it.
- When a permission starts to allow more than its text said, raise `TERMS` in
  `lib/connect/oauth.ts`. Older connections then keep only the unchanged permissions until the
  person agrees again.
- `/deploy/<cid>` is only for people who ask to use their own wallet. Its `deployment.json` comes
  from the public IPFS gateway: check its shape, show it as text and compile it on the server.
  `exact` keeps every file as it is, so the bytecode is the one that was tested in the chat.
- The test runner charges gas by the current rules of each testnet (`lib/connect/evm.ts`), pinned to
  live measurements in `test/connect-gas-rules.test.ts`. When a testnet upgrades or EthereumJS is
  updated, measure again as `docs/connect-operations.md` describes. A changed rule needs a new runner
  name, because test IDs are bound to it.
- Keep the two marketplaces and host manifests in sync. A local plugin installation is
  independent of public directory publication. Codex skips a server in the plugin's `mcp.json` that has
  a field it doesn't know, so OpenAI's sign-in settings belong only in the ZIP for its portal
  (`docs/connect-operations.md`).

### Wallet connections

- A visitor without a wallet downloads no wallet SDK. That is more than a third of a page's scripts,
  and wagmi would fetch it on every visit, because it asks every connector whether it is still
  connected. `onDemand` (`lib/on-demand-wallets.ts`) lets only the wallets answer that were connected
  in this browser. Wrap every connector in it.
- Those wallets are read from RainbowKit's own list (`rk-recent` in localStorage), and a test checks
  that RainbowKit still keeps it there. wagmi's own note is no help: it is in a session cookie here,
  which is gone after a browser restart.
- The other wallets load when the connect dialog opens (`loadWallets` in `web3-provider.tsx`), not when
  one is picked. RainbowKit asks for the QR code before it connects, and a browser may block Base's
  window when it opens too long after the click.
- metis-fun has a copy of `on-demand-wallets.ts` and its test. Change both.

### Deployments

- A server-side deployment is reported and recorded only after a successful contract-creation
  receipt (`getDeployedContractAddress`).
- Chat and skill turns end at `TURN_TIMEOUT_MS` (270s, under the 300s `maxDuration`), so a
  slow tool can't run until the platform kills the function. `deployContract` checks its
  send-by time (`lib/solidity/deploy-deadline.ts`) only _before_ sending; after the transaction
  is sent nothing may abort it. Everything after the send (receipt, IPFS, records) must fit in
  `POST_SEND_BUDGET_MS`, so give any new post-send step a timeout and budget for it.
- `/api/wallet-deploy/finalize` records only what the chain reports. It re-reads the transaction
  and receipt, requires the creation input to start with the bytecode the server compiled, and
  derives address, deployer and constructor args from the chain. A Redis lock prevents
  double-recording.
- Metis Andromeda is the only mainnet, for agents and for wallets: wallet launches there are the
  point of the hub. Wallet-visible chains (`SUPPORTED_CHAINS`) and agent chains
  (`AGENT_DEPLOY_CHAINS`) hold the same chains today but stay separate lists, because a chain can
  be offered to one and not the other (Polygon mainnet was agent-only until December 2026).
- Chains that are no longer deploy targets go in `RETIRED_CHAINS` (Polygon mainnet, 137; Celo
  Alfajores, 44787): `getChainById` no longer returns them, so nothing can deploy there, but
  `getDisplayChainById` still names them for past records on `/contracts` and `/api/stats`. Keep
  the explorer only while it still shows that chain (Polygonscan does; both Alfajores explorers
  now redirect to another chain). Before adding or keeping a chain, check its RPC answers
  `eth_chainId`.
- `checkDeployAllowance` refuses a chain the server wallet does not deploy to before it counts
  anything. Unknown chains count as mainnet, so metering first would let requests for a removed
  chain use up the day's mainnet budget.

### Solidity

- Remote imports are fetched only from `unpkg.com`, `cdn.jsdelivr.net` and
  `raw.githubusercontent.com` (GitHub blob URLs are rewritten), over https, with timeouts and
  size and count caps. Re-check redirects against the allowlist.
- All four import forms are parsed, multi-line included, and comments are ignored. Rewriting an
  import to its resolved source-unit name changes only the path literal. Bare npm
  paths (`solmate/…`, `forge-std/…`) resolve through unpkg.
- The compiler is chosen from every `pragma solidity` in the contract and its imports. The
  bundled `solc` 0.8.39 (`DEFAULT_COMPILER_VERSION`) is used when it satisfies them. Otherwise
  the newest satisfying release is downloaded from binaries.soliditylang.org, checked against its
  published sha256 (refused without one), and cached per version. Versions before 0.4.11 are
  refused.
- The EVM target is chosen per chain (`getChainEvmTarget`): `shanghai` for Metis Andromeda and
  Metis Sepolia (`PRE_CANCUN_CHAIN_IDS`), `cancun` for everything else. It is never left to
  the compiler's default, because newer solc defaults to osaka, which not every deploy chain
  supports. Metis runs Berlin rules plus `PUSH0`: a contract compiled for cancun fails there,
  at deployment or on its first string read (`MCOPY`). Pass `chainId` to
  `compileContractSource` from any new compile path; a compile without one gets cancun.
- For pre-Cancun chains, `@openzeppelin/contracts` and `-upgradeable` imports without a version
  are pinned to 5.4.0 (`PRE_CANCUN_PACKAGE_PINS`), the last release that compiles for shanghai.
  An import with an explicit version is left alone.
- The full compiler version is stored on each verification record as `compilerVersion`, and
  verification uses it. Records from before that field existed are verified with
  `LEGACY_COMPILER_VERSION` (0.8.29, what they were built with). That constant must never change
  when the bundled compiler is upgraded.

### W3GPT Agent Hub and the Metis platform

- The hub's address is derived from its creation bytecode (CREATE2 through the deterministic
  deployment proxy). The source text, the source file name and the compiler settings all feed
  the bytecode, so changing any of them is a new contract at a new address. After any change run
  `bun scripts/build-agent-hub.ts` and update `lib/agent-hub/config.ts`; never edit
  `contracts/artifacts/` or `lib/agent-hub/abi.ts` by hand. `test/agent-hub-deployment.test.ts`
  enforces all of this. A hub that is already deployed cannot be changed: a new version is a new
  address, and the old one keeps its history.
- Whether the hub exists is asked of the chain (`getAgentHubStatus`), never configured or
  assumed. Until the answer is `live`, wallet deployments are plain deployments and nothing can
  be published. "Not deployed" and "chain unreachable" are different answers; only the first
  may be shown as "not deployed yet".
- Server-wallet deployments (the `deployContract` tool, the skill API) never go through the
  hub. The hub records what users' own wallets do; routing our deployer through it would
  inflate its numbers and is exactly what Metis Rise excludes.
- `launch` (the hub's factory) is used only when the compiled constructor provably never reads
  `msg.sender` or `tx.origin` (`constructorReadsCaller`, conservative: unknown means it does).
  Inside a factory the caller is the hub, so an `Ownable` contract launched that way would be
  owned by the hub forever. Everything else is deployed directly and recorded with
  `recordLaunch`.
- Every transaction a wallet is asked to send to the hub carries a gas limit set by this app,
  never one left to the wallet: the chain's own estimate, asked through the app's connection to
  the chain and not the wallet's, plus headroom (`lib/agent-hub/gas.ts`; `gasLimit` in
  `useHubWrite`, `estimator` in `wallet-launch.ts`). The first registration on Metis Andromeda
  was sent with the 38,597 gas the wallet chose, where the chain's estimate was 318,375, and ran
  out of gas inside the Identity Registry. The estimate is the least gas the call succeeds with,
  which is more than the gas it uses, because every call into another contract keeps 1/64th
  back: never derive a limit from gas used. An estimate that reverts stops the transaction
  before the wallet sees it. An ordinary deployment gets a limit the same way when the chain
  gives one, and is left to the wallet when it does not, as it always was.
- `/api/wallet-deploy/finalize` treats a transaction as a hub launch only when its `to` is the
  hub address from configuration, and records only what `verifyHubLaunch` reads from the chain:
  the `launch` calldata must start with the bytecode the server compiled, and the hub itself
  must have logged the launch for the sending wallet at the CREATE2 address.
- An agent becomes public only after its registration was read back from the chain. The draft
  (`/api/metis/agents/draft`) is bound to one wallet; the claim accepts only the hub's own
  `AgentListed` event with exactly the drafted registration URL and that wallet as owner.
  Registration URLs are not exclusive on-chain, so without the owner check anyone could
  register someone's URL and take over the agent's page. An existing agent can only be drafted
  by its creator's GitHub session, which is why that case has a page here (`/publish-agent`):
  a request from metis.fun is cross-origin and carries no session.
- `/api/metis/*` is called from another origin (metis.fun, in the browser and from its
  server). It must stay public, take no credentials, and keep answering any origin
  (`Access-Control-Allow-Origin: *` in `next.config.ts`). Never make these routes depend on a
  cookie, and never add `Access-Control-Allow-Credentials`: the draft route reads the session
  only to let a signed-in creator keep a new agent under their account.
- `GET /api/metis/agents` is a contract with metis-fun (`lib/profiles.ts` there): the fields
  of each agent, `hidden`, ids as decimal strings and the cap of `MAX_PROFILE_IDS`. It answers
  503 when Redis cannot be read, never an empty list, because metis.fun keeps its last good
  answer on an error but would replace it with an empty one. Change both repositories together.
- `/api/agents/<id>/registration` is stored on-chain as the identity's `agentURI`. The path
  must keep working for every agent ever registered.
- An agent's instructions never leave the server through the platform: `AgentProfile`, the
  registration file, `/api/metis/agents` and `/api/metis/stats` carry name, description,
  picture and creator only. Tests assert this.
- The numbers in `/api/metis/stats` come from the hub's view functions (a snapshot cached for
  20 seconds). Redis only maps an on-chain identity to the Web3GPT agent behind it. If Redis
  fails, the on-chain numbers are still returned. Hiding an identity
  (`SADD onchain-agents:hidden <chainId>:<id>`) is the only moderation; nothing can be removed
  on-chain. metis.fun learns which ids are hidden from `/api/metis/agents`.
- Agents created on the platform come from anyone with a wallet. Their fields go through
  `parseNewAgentInput` (bounded, control characters stripped, https pictures only) before
  they are stored, shown, or used as a system prompt.
- The platform's pages used to be the `/metis` section of this app. `next.config.ts` redirects
  `/metis` and everything under it to the same path on metis.fun (temporary redirects, query
  kept). Links to the platform are built with `platformUrl` (`lib/agent-hub/platform-site.ts`);
  do not add platform pages here again.
- When the hub contract changes (a new version is a new address), metis-fun needs the new ABI,
  creation bytecode and addresses copied over. Its tests recompute the addresses from the
  bytecode, so a stale copy fails there.

### Builds and releases

- GitHub Actions does every build and Vercel only hosts. `git.deploymentEnabled` in
  `vercel.json` keeps Vercel's own Git builds off. `deploy.yml` builds `main` and uploads the
  output with the Vercel CLI, then runs the W3GPT Connect smoke check against production.
- `next build` does not check types (`typescript.ignoreBuildErrors`). `bun run typecheck` does, and
  its `next typegen` is what makes it catch a wrongly typed route or layout. The `typescript` package
  has to stay all the same: without it Next.js stops a build in CI.
- `main` is not tested again before it deploys, because the "Require CI on main" ruleset admits
  only what passed CI on top of the newest `main`. If that ruleset goes, add the checks to
  `deploy.yml`.
- The workflow signs in to Vercel with its GitHub identity; no token is stored. The OIDC policy
  in the W3GPT team trusts only `deploy.yml` on `main`, so renaming the file stops deployments.
  Never add a policy that a pull request can match: Vercel's `deploy` permission always
  includes production, so any branch could replace the live site without passing CI.
- Previews are started by hand (**Actions > Deploy > Run workflow**, with a branch) and use
  `main`'s copy of the workflow. The branch's code runs in a job that can deploy to production,
  so read it first.
- `NEXT_PUBLIC_*` values are fixed at build time. After changing one in Vercel, run the workflow
  by hand. They must be of type Config, because the workflow cannot read type Secret.
- Vercel sets `VERCEL_*` only on its own build machines, so the build step sets the ones the app
  reads. Without them robots.txt, the sitemap and copied links point to localhost, as they do on
  a preview, which has no address until it is uploaded.
- This repository is public, and so are its logs, artifacts and caches. Never upload `.vercel`: the
  server bundle contains inlined API keys that browsers do not get.
- `build-cache.yml` builds every new `main` from scratch and without settings, and saves Turbopack's
  cache. CI and `deploy.yml` only read it, so they build just what changed since. Never save the cache
  of `deploy.yml`, which holds those keys; its `cache-mode: read` prevents it.
- Share only `.next/cache/turbopack`. Beside it Next.js keeps keys (`.previewinfo` and `.rscinfo`)
  that the next build uses again, so with the whole folder the live site's keys would be public.
- If a cached build ever looks wrong, delete the entries under **Actions > Caches** and deploy again.

### Verification queue

- `/api/cron` runs every minute. Selection is pure and tested
  (`lib/solidity/verification-queue.ts`): fresh deployments go first, retries back off
  exponentially, and records are retired after 10 attempts, when malformed, or when an
  explorer says "Fail - Unable to verify". Retired records move to `verification-failed:*` with
  a 7-day TTL, so they never block the queue.
- Scans of `verification:*` and `deployment:*` survive a key that isn't a hash: @upstash/redis
  throws on WRONGTYPE inside a `keepErrors` pipeline, so `readHashes` falls back to key-by-key
  reads and counts or skips the bad key. Network errors still throw.

### Chat persistence

- `/api/chat` stores the exact UI messages the client rendered (`toUIMessageStream` with
  `originalMessages` and `onFinish`), tool results included. The UI stream is teed and the server
  drains its own copy, so a client disconnect can't truncate what is stored. Stored messages
  from AI SDK 6 load unchanged under v7. Some old stored chats still use the v4 `content` shape;
  `toUIMessages` (`lib/chat-utils.ts`) converts them.
- `/api/skill` builds its reply from `result.responseMessages` (all steps), not
  `result.response.messages`, which in v7 covers only the final step.
- History is converted with `toModelMessages` (`ignoreIncompleteToolCalls`): a turn that was cut
  off leaves a tool call without a result in the client's history, and passing it to the model
  fails every later turn of that chat.
- Only signed-in users with a `chatId` are persisted in the browser flow. Skill chats are stored
  by `chatId` regardless.

### IPFS

- Artifacts go to Pinata's **public** network (group `W3GPT`). The dedicated gateway
  (`ipfs.w3gpt.ai`) must not have Gateway Access Controls: a gateway key makes every public
  `ipfsUrl` return 401.
- `NEXT_PUBLIC_IPFS_GATEWAY` includes the protocol (links are built from it). The SDK gets the
  bare domain.

### History

- The OpenAI Assistants API is gone. Legacy `thread_*` chats and `asst_*` agents were migrated
  into Redis and are ordinary records. Never reintroduce `openai.beta`.

## Auth details

- The `oAuthProxy` plugin bounces GitHub callbacks through the origin registered on the OAuth
  app. `OAUTH_CALLBACK_ORIGIN` in `lib/auth.ts`:
  - **On Vercel:** `PRODUCTION_URL`, derived from `VERCEL_PROJECT_PRODUCTION_URL`. This holds for
    previews and forks too.
  - **Locally, with this project's OAuth app:** `PRODUCTION_URL`.
  - **Locally, with any other OAuth app:** the local origin, so forks sign in directly against
    `http://localhost:3000/api/auth/callback/github`.
- `PROJECT_GITHUB_CLIENT_ID` is public; only the secret is sensitive.
- Start every sign-in with `signInWithGithub` (`lib/github-sign-in.ts`). GitHub refuses to be shown in
  a frame, so a frame that goes there loses the app. The app stays signed out inside another site's
  frame, because the session cookie is `SameSite=Lax`.
- `app/layout.tsx` is `force-dynamic` because it reads the session from request headers.

## Testing

- Tests use `bun:test` in `test/*.test.ts` and colocated `*.test.ts` files. Run them with
  `bun run test`, which runs the files in parallel and gives each its own modules
  (`--isolate=modules`). `mock.module` is process-wide in Bun, so without isolation one file's mock
  leaks into others depending on file discovery order. That happened in CI, and it differs between
  machines.
- What parallel files still share: the exports of Node's own modules (never replace one, as in
  `fs.readFileSync = ...`), ports and paths (let the system pick a port, use a temporary folder). With
  every core busy a test takes several times as long as alone, so the limit is 30 s instead of
  Bun's 5 s.
- `test/timings.json` holds how long each file takes, so that the slowest ones start first. Files that
  it doesn't list start before the others, so it only needs an update when a slow file is added or
  changes a lot: `bun run test --update-timings`.
- Pure logic (selection, limits, ownership, compiler choice, import parsing) gets direct unit
  tests. Route handlers are tested with in-memory fakes: mock `@/lib/redis` (export `{ redis }`)
  and use `MockLanguageModelV4` from `ai/test`, as `test/chat-persistence.test.ts` does.
- Flows that need real services (Redis, OpenAI, RPC, explorers) also need a targeted manual
  check. The fastest end-to-end check is a skill-API conversation that deploys a small contract
  to Polygon Amoy.
- Anything that touches the hub is tested against the real contract on an in-memory EVM set up
  like Metis (`test/helpers/metis-evm.ts`: Berlin rules plus `PUSH0`). Contract behaviour goes in
  `test/agent-hub-contract.test.ts`. Flows go through `MetisChain` (`test/helpers/metis-chain.ts`),
  which answers the JSON-RPC methods viem uses, so routes, hub reads and the browser's
  transaction code run unchanged (`test/metis-platform.test.ts`,
  `test/metis-wallet-launch.test.ts`). Do not test hub logic on a newer EVM: it hides the
  failures Metis has.
- `MetisChain` handles gas the way a node and a wallet do: `eth_estimateGas` is the least gas
  the transaction succeeds with, a transaction's limit pays its intrinsic cost first, and the
  wallet behind `eth_sendTransaction` keeps the limit a request carries. Set `walletGasLimit` to
  make that wallet choose badly for a request that carries none (`test/agent-hub-gas.test.ts`
  does, with the number a real wallet chose).

## Conventions

- Bun for everything; `@/` imports; semicolon-free formatting; let `bun run format` fix style.
- Styling is Tailwind 4: theme tokens, plugins and animations live in `app/globals.css` (there
  is no `tailwind.config.ts`). Colour tokens are full colours, so write `var(--primary)`, never
  `hsl(var(--primary))`.
- Lint is at zero warnings and every rule is an error. The rules are in `oxlint.config.ts` and the
  formatting in `oxfmt.config.ts`, which Bun's tools read. Suppress a rule only with a targeted
  `eslint-disable-next-line <rule> -- <reason>`.
- `bun lint` runs the `lint` script. `bun lint --no-script <files>` is Bun's linter itself.
- Keep client and server boundaries explicit: `lib/data/*` and `lib/solidity/*` are server-only;
  wallet and chat UI code lives in client components and hooks.
- When changing deployment logic, trace all three paths: the agent tool (`lib/tools.ts` →
  `lib/solidity/deploy.ts`), the wallet flow (`api/wallet-deploy/*` +
  `lib/hooks/use-wallet-deploy.ts`) and W3GPT Connect (`lib/connect/deployments.ts`).
- When changing the public API, update `public/skill.md` and `public/openapi.json` together.
- Commits use conventional-commit subjects with a body that explains why. PRs say what was
  tested and what still needs checking in production.

## Checklist by area

- **Chat:** `components/chat/*`, `app/api/chat/route.ts`, `app/api/skill/route.ts`,
  `lib/agent-chat.ts`, `lib/chat-utils.ts`.
- **Auth:** `lib/auth.ts`, `lib/auth-client.ts`, every `getSession()` caller.
- **Chains / deploys:** `lib/constants.ts`, `lib/config.ts`, `lib/solidity/deploy.ts`,
  explorers (`lib/blockscout.ts`, `lib/etherscan.ts`), `lib/deployment-analytics.ts`.
- **Hub / Metis platform:** `contracts/`, `lib/agent-hub/*`, `lib/data/onchain-agents.ts`,
  `app/api/metis/*`, `app/api/wallet-deploy/*`, `lib/agent-hub/wallet-launch.ts` (browser side),
  `app/publish-agent`, and the metis-fun repository for anything the site shows or the API it
  reads.
- **Data model:** `lib/types.ts` and `lib/data/kv.ts` before any route or UI.
- **Dependencies:** wagmi stays on 2.x until RainbowKit ships wagmi 3 support (RainbowKit 2.2.x
  peers on `wagmi ^2.9.0`); check its peer range before upgrading wagmi. Then remove the patch in
  `patches/`, which is in wagmi 3 already.

## DeltaV weekly updates

After shipping meaningful progress (a feature, milestone, launch, or real traction), proactively
prompt the user—at most about once a week—to post a short, factual weekly update (in the founder's
voice, no marketing fluff) to DeltaV. Never post without the user's explicit ok, and never commit
`DELTAV_API_KEY` to the repo. On the first update, ask the user to set `DELTAV_API_KEY` in their
environment, then post with:

```bash
curl -sS --fail-with-body -X POST https://deltav.monad.xyz/api/v1/weekly-updates \
  -H "Authorization: Bearer $DELTAV_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"content": "<short factual update>", "xLink": "<optional X post URL>"}'
```
