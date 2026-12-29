# Operating W3GPT Connect

See the [client guide](../public/connect.md) for the install paths, example arguments, scopes, retention and recovery states. The SDK and chat API keep their existing authorization and request formats. The connector deploys from the same account as the web chat, and both reserve nonces in the same store.

## Environment and deployment

Use Bun 1.5 and **Node.js 26** for the build, tests and MCP server. The worker requires the Node permission model with network denial. `bun run build` creates `.connect/worker.cjs` and the compiler that it loads, `.connect/solc.wasm`, before Next.js compiles the routes. `next.config.ts` includes both in the file traces for `/mcp` and `/connect/demo`. The host must support launching that exact executable and bundle as a bounded child process. A missing file or unsupported permission model returns `SANDBOX_FAILED`. Never substitute an unrestricted in-process compiler.

| Variable                                                | Effect                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `W3GPT_CONNECT_ORIGIN`                                  | One canonical HTTPS origin with no path or trailing slash. Use `http://localhost:3000` locally. Only local development permits HTTP on localhost or 127.0.0.1.                                                                                                                                                                          |
| `W3GPT_CONNECT_SECRET`                                  | Independent random encryption key material, at least 32 random bytes encoded as unpadded base64url. Use a secret manager. No `NEXT_PUBLIC_` prefix.                                                                                                                                                                                     |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`, `AUTH_SECRET`   | The existing Better Auth GitHub login and session. For a fork use a separate GitHub OAuth app registered to the local callback described in the repository README.                                                                                                                                                                      |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`    | An isolated Upstash REST store with atomic SET NX and TTLs. The app also supports its existing legacy KV pair. Use a primary with read-after-write consistency and no early eviction. Revocation and nonce safety depend on this.                                                                                                       |
| `W3GPT_CONNECT_AGENT`                                   | The **public address** of the account behind `DEPLOYER_PRIVATE_KEY`. Naming it lets the connector deploy from that account on Sepolia and Polygon Amoy. It must match the key, and only production can use it. The older name `W3GPT_CONNECT_AGENT_SEPOLIA` still works and means the same. Leave both empty to switch deployments off. |
| `PINATA_JWT`, `NEXT_PUBLIC_IPFS_GATEWAY`                | The app’s existing IPFS settings. With them, `create_deploy_link` publishes a build on IPFS for people who want to deploy from their own wallet. Previews refuse it.                                                                                                                                                                    |
| `POLYGON_AMOY_RPC_URL`, `W3GPT_CONNECT_SEPOLIA_RPC_URL` | Optional trusted HTTPS RPC overrides for `80002` and `11155111`. A configured endpoint is the only one that is asked, and an invalid one fails closed. Otherwise the app uses public HTTPS endpoints for that chain, the next one when one fails. The provider sees each deployment’s creation data, constructor arguments included.    |
| `W3GPT_CONNECT_VERIFY`, `ETHERSCAN_API_KEY`             | Set `sourcify` for Sourcify V2 without an API key or `etherscan` with a private server-side Etherscan V2 key. Unset disables new submissions. Preserve access for existing status reads. Previews refuse publication.                                                                                                                   |
| `W3GPT_CONNECT_REVIEWER_PASSWORD`                       | Turns on the test account for [directory reviews](#directory-reviews). 32 to 128 letters, digits, `-` and `_`; with anything else the account stays off. Use a secret manager.                                                                                                                                                          |

Leave the connector origin and secret unset for a disabled setup preview. With those set, configure the existing login and Redis before inviting users. The MCP tools call no inference provider and need no WalletConnect ID. Only `create_deploy_link` needs Pinata. The broader app has its own configuration requirements.

### Production check

The Deploy workflow runs this check after every production deployment. To run it yourself, use `node scripts/connect-smoke.mjs` with Node.js 26 from a clean checkout. It needs no install or credentials. The command only contacts `https://w3gpt.ai`, refuses redirects and sends no cookies. It checks the unauthenticated MCP initialize POST, OAuth metadata, the separate tool-call account-linking challenge, pinned artifact and runtime hashes, the amount in the Counter event, the returned value, the revert and the three execution gas measurements. It exits nonzero with only a stage name on failure. If a compiler or fixture changes, verify the hashes and gas locally before updating the expected values. The command does not prove login, connection renewal, RPC availability, signing or publication.

Use `GET /connect/demo` without arguments to check that the deployed restricted worker can compile the bundled two-file Counter and check its event, gas budget, typed return and custom error. It only serves the fixed fixture. A successful response includes a timestamp and a cache indicator. Results expire after five minutes and are keyed by deployment. The endpoint shares a limit of twelve cold runs every ten minutes, plus thirty reads per client IP per ten minutes. It never calls a chain, stores customer inputs or accepts a test ID. For a private integration test, use your own OAuth grant from the chosen client.

### Staged acceptance

1. **Offline.** Run `bun install --frozen-lockfile`, `bun run typecheck`, `bun run test`, `bun run lint`, `bun run connect:demo` and `NEXT_TELEMETRY_DISABLED=1 bun run build`. Use local plugin validation in the [client guide](../public/connect.md). The demo uses test doubles and a real isolated compiler and EVM.
2. **Preview.** Start one with **Actions > Deploy > Run workflow** and the branch. Use a separate store, secret and sign-in configuration. A Vercel preview only accepts its own `https://<VERCEL_URL>` origin. Preview deployments refuse deployments, links and publication even if credentials are inherited. No production data is required. Test `/connect`, both discovery documents, an unauthenticated `/mcp` challenge, registration, S256, narrowed consent, compile, tests, revocation and expiry with a clean client. Confirm the actual host can launch the worker before enabling access. Hosted clients need a reachable HTTPS server. Keep preview protection in place unless its owner authorizes access.
3. **Production.** Leave `W3GPT_CONNECT_AGENT` and `W3GPT_CONNECT_VERIFY` unset until the endpoint providers, the account and its test funds are ready. Then enable one at a time. Deploy one small contract on each testnet from a connected chat and check the address, the cost and `deployment_status`. Publish the source only with permission. This implementation has no mainnet path.
4. **Distribution.** Install the default-branch marketplaces only after the branch is merged and the host is ready. Test a clean Claude Code and Codex profile. Check ChatGPT custom plugin and Claude web authorization with approved test accounts. Directory submission, OAuth provider review and public release are separate operations.

## Test runner changes

Each ordered case runs as a separate transaction for EVM access warmth, transient storage and original SSTORE values. Persistent contract state and balances carry across calls. The gas metric is execution gas before refunds, excluding intrinsic transaction costs. Only sandbox cases can specify simulated value. No RPC accepts this option.

The runner follows the gas rules of the build’s testnet (`lib/connect/evm.ts`). Sepolia uses Glamsterdam, where state has its own price per byte ([EIP-8037](https://eips.ethereum.org/EIPS/eip-8037)). Polygon Amoy uses Osaka with the prices of its Chicago upgrade ([PIP-88](https://github.com/maticnetwork/Polygon-Improvement-Proposals/blob/main/PIPs/PIP-88.md)). Contracts are still compiled for `cancun`, which both networks run. `test/connect-gas-rules.test.ts` pins what both networks charged on 2026-12-28.

Measure again when either testnet upgrades and before you update EthereumJS. Send the creation and the calls of that test’s contract to `eth_simulateV1` on a public endpoint of each network, one call per simulated block, and subtract the intrinsic gas of each transaction. The call is read-only and needs no account or funds. If a price changed, correct the rules and give that network’s runner a new name in `lib/connect/artifacts.ts`.

Test IDs bind to a runner revision. A new revision invalidates earlier pass records for new deployments. Existing deployments keep their status and verification. Unset `W3GPT_CONNECT_AGENT` before rolling back to a version with different runner semantics.

## Deployments from W3GPT’s wallet

`deploy_contract` signs with the web chat’s account and sends right away. There is no approval on this site: the person asks in the chat, and their assistant decides whether to ask back. The tool carries `destructiveHint`, but that is only a hint. [ChatGPT](https://developers.openai.com/api/docs/guides/custom-mcp-server.md) on the web and the [Codex](https://learn.chatgpt.com/docs/agent-approvals-security.md) CLI ask by default. In the ChatGPT desktop app, Codex starts with [Approve for me](https://learn.chatgpt.com/docs/permission-modes.md), where a second AI decides. In a test it approved a `deploy_contract` call without asking the person. [Claude](https://claude.com/docs/cowork/safety) in Auto mode, where most of its plans start, runs its own safety check instead and usually doesn’t ask (all read on 2026-12-29). So never count on a question. What protects the wallet and the person is on the server:

- Only production signs, only on Sepolia and Polygon Amoy, only when `W3GPT_CONNECT_AGENT` names the account of the key, and never with value.
- Only a build that passed `run_tests` can be deployed, by the account and client that made it.
- The request ID makes a deployment happen at most once. It is claimed first, the nonce is reserved, the transaction hash is stored, and only then the transaction is sent, exactly once. A lost answer is never a reason to send again. Raw signed bytes are neither stored nor logged.
- Every later answer is read from the chain.

| Limit (`lib/connect/chain.ts`)  | Sepolia    | Polygon Amoy |
| ------------------------------- | ---------- | ------------ |
| Most gas for one deployment     | 20,000,000 | 3,000,000    |
| Highest estimated fee per gas   | 150 gwei   | 500 gwei     |
| Highest cost of one deployment  | 0.005 ETH  | 0.5 POL      |
| Shared budget for one day (UTC) | 0.25 ETH   | 2.5 POL      |
| One user’s share of that budget | 0.1 ETH    | 1 POL        |

Both daily limits count the highest cost of a deployment until the network says what it took, and then only that. When nothing was sent, all of it comes back. On top of that each user has the web chat’s limit of 10 testnet deployments per hour, counted together with the chat (`TESTNET_DEPLOY_HOURLY_LIMIT_PER_CALLER`). A deployment counts there once the network has estimated it and the wallet can pay for it. Watch the balances: `WALLET_EMPTY` means that the account can’t pay for a deployment, and the web chat uses the same funds.

The web chat and the connector reserve each nonce with an atomic SET NX for five minutes before signing. That is long enough for a sent transaction to reach the pending pool, where the next nonce counts it. When the nonce is taken, both wait for the next one, and nothing has been signed at that point. Never delete a reservation to force a deployment. Protect this shared store.

A transaction without a receipt stays `pending` for these five minutes. Afterwards it is `dropped` when another transaction used its nonce, or when the network neither knows it nor counts anything as waiting with its nonce. A new `requestId` is safe then: it gets the same nonce or a later one, and the chain accepts each nonce only once.

A public RPC address stands for many nodes, and some are a few blocks behind. What such a node doesn’t have yet leaves a deployment `pending`. Only data that is there and differs from the build is a `mismatch`.

Public endpoints also fail, and some answer single requests but refuse the six that a deployment needs. `onNetwork` in `lib/connect/chain.ts` then starts the operation again on the next endpoint. It does so only for reads and for what happens before signing. The signed transaction goes out once, to the endpoint that estimated it. If no endpoint answers, the tool returns `NETWORK_UNAVAILABLE`. Nothing was sent then, no nonce is reserved, and no limit counts the attempt. The public endpoints are in `lib/solidity/deployment-transport.ts`. Before you add one, send it all requests of a deployment at once, several times.

A constructor that uses `msg.sender` as owner leaves the contract with W3GPT’s account. `compile_contract` returns a `deployerNote` in that case, and the tool descriptions tell the assistant to pass owners as arguments. Run `bun run connect:demo` for the disposable ownership comparison, and `bun test --isolate test/connect-deploy.test.ts test/connect-agent-nonce.test.ts` after it for the signer and nonce checks. Neither makes a live request.

To switch deployments off, unset `W3GPT_CONNECT_AGENT` and `W3GPT_CONNECT_AGENT_SEPOLIA` and redeploy. Status, receipt reads and publication keep working.

## Deployments from a person’s own wallet

`create_deploy_link` is only for people who ask for it. It uploads the build to Pinata’s public network, with the same files as every recorded deployment plus `deployment.json`, and returns `/deploy/<cid>`. That page loads the file through the public gateway, shows the parameters, the network and every source file, and deploys from the connected wallet through the web app’s wallet flow (`/api/wallet-deploy/*`). The server compiles exactly the given files, so the bytecode matches the build.

Anyone can write such a file, but the page only opens folder CIDs, and the gateway only serves what W3GPT pinned. The content is shown as text and compiled again. Limits are 10 links per user and hour and 300 per day for everyone. Publication on IPFS can’t be undone.

## Source publication

`verify_contract` publishes the source of a confirmed deployment when the person asks for it. A submission stays with the provider it went to, also when the setting changes later. It is recorded as `unknown` before it is sent, so that a lost answer never makes a source look private that may be public. Keep publication disabled unless the operator accepts the data release policy.

The [Sourcify V2 API](https://docs.sourcify.dev/docs/api/) accepts Standard JSON and a creation hash for [supported testnets](https://docs.sourcify.dev/docs/chains/). A 202 ticket does not establish success. `verify_contract` waits about 25 seconds for the result, and each submission is read at most once every three seconds. After `failed` the person can submit again, at most 10 times per hour. Respect provider backoff and keep any ambiguous outcome read-only. Require [contract readback](https://docs.sourcify.dev/blog/apiv2-lookup-endpoints/) to match both bytecodes exactly, the current transaction, runtime hash, compiler, fully qualified name and complete set of source hashes. Cache terminal readback results for five minutes and still recheck live chain evidence. A verification says nothing about security.

## Build review and code checks

`compare_artifacts` works on private encrypted builds. It compares ABI, slots, nested type layout, bytecode size and gas. Existing 24-hour records can lack a storage digest. A null layout comparison can persist until the older record expires. Recompile both inputs after expiry. No data migration is required.

`check_deployed_code` is read-only and requires both read and build scopes. It sends only public network identifiers to the configured RPC, has a limit of 20 checks per user per ten minutes, and is disabled on preview hosts. It uses the block behind the head, checks that the canonical block hash is stable and, when supplied, compares the direct creation transaction and receipt. It never polls an explorer, publishes a file or changes deployment state. A matching response does not establish that the source was published.

### Read-only contract calls

`read_deployment` needs both read and build scopes and an unexpired, same-client build and deployment. There is no new secret or grant. Previews disable it. A confirmed creation and matching runtime are checked again on the configured testnet. The caller cannot set an address, RPC URL, raw calldata, signing account, gas limit, state override or value. Only static ABI scalars are supported. Calls use the zero address with 300,000 gas and a limit of 20 per user per ten minutes. The provider sees the selector and public arguments.

Use an RPC with EIP-1898 support for `eth_getCode` and `eth_call`, including historical state for deployment-block reads. Both queries require the same canonical hash. Another endpoint can only repeat the whole read under the same rules. No unpinned fallback or offchain lookup is attempted. Unavailable state, changed runtime, a revert or malformed data yields no value. Revert the feature commit to remove the tool without changing existing grants, receipts or nonce records.

## Boundaries to maintain

- MCP is authenticated Streamable HTTP at `/mcp`. The application provides resource discovery, issuer metadata, dynamic registration and a single-resource authorization server at `/oauth/*`. Return addresses are an exact allowlist in `lib/connect/oauth.ts`: the web addresses of ChatGPT, Claude, VS Code and Cursor, Cursor's own `cursor://` link, and loopback `/callback` paths or the `http://127.0.0.1` root on any port. One unknown address refuses the whole registration, so adding a client means adding every address it registers. The issuer echoes `iss`. Secrets are never accepted as tool arguments. Do not add secret material to static plugin JSON.
- The normal browser session identifies the user, with [one exception](#directory-reviews). Consent also requires the initiating browser’s HttpOnly cookie. Browser writes require the exact configured Origin. Framing is forbidden. All requested permissions are selected on the consent page, and each says what it allows. `contracts.deploy` lets the token deploy to testnets from W3GPT’s wallet within the limits above, and `contracts.verify` lets it publish the person’s own builds. Raise `TERMS` in `lib/connect/oauth.ts` when a permission starts to allow more than its text said. Older connections then keep only what did not change until the person agrees again.
- Build input is limited to a Solidity entry file and bounded inline dependencies. Tests are typed call assertions, with no project install, host scripts, remote imports or arbitrary provider URLs. Two workers may run per process. Each uses a 160 MiB V8 old-space limit, a separate WebAssembly memory cap, a 512 KiB output limit and a 12-second wall clock. These limits complement host isolation and do not cap total RSS. Budget host CPU, memory and outbound access separately.
- Keep request bodies, full URLs with query strings, callback parameters, credentials, compiler output, child stderr and raw provider errors out of access logs, APM and session replay. Audit the hosting provider’s own logging and retention settings before rollout. Track aggregate results by safe code and chain ID only.
- Creation transactions are restricted to zero-value EIP-1559 data. The app checks the RPC chain, grant, account, code, pending nonce, balance, gas estimate and upper fee bound. Before recording a test pass, the local EVM checks the installed runtime against the compiler output, and at least one case must check a result. A plan binds the artifact, tests, transaction and account. A one-use request ID and an account/chain/nonce reservation precede signing. The server persists the transaction hash before the single broadcast attempt.
- A confirmed result needs the canonical successful creation receipt, transaction fields and runtime hash with at least two confirmations. Immutable slots are zeroed before hashing (`lib/connect/runtime.ts`), and the creation input fixes the arguments that set them. Publishing needs its own permission and a confirmed deployment. Provider acceptance or an existing similar match does not establish verification. Readback checks the exact source bytes, contract name and compiler against the artifact. Verification provides no security audit.

## Storage, recovery and rollback

There is no schema migration or backfill. Connector keys use the independent `connect:v1:` namespace and hashed origin-specific identifiers. Confidential records use AES-256-GCM with a per-origin derived key and authenticated key name. Counters and the expiry index use ordinary Redis operations with opaque identifiers. Dynamic registrations live up to a year, consent requests ten minutes, codes 90 seconds, access tokens 15 minutes and renewable grants up to 90 days. Build, test and deployment records expire after 24 hours and nonce reservations after five minutes. Published source and chain history are permanent.

1. On a timeout, keep the deployment UUID and read `deployment_status` from the same account and client. Check the public transaction hash on the explorer of the right network. A missing receipt, conflicting transaction, reorg, unknown status or store error never authorizes another broadcast. Do not clear a nonce reservation or attempt an automated replacement.
2. For a rollback, unset `W3GPT_CONNECT_AGENT`, `W3GPT_CONNECT_AGENT_SEPOLIA` and `W3GPT_CONNECT_VERIFY` first. Preserve the store and keep status access available until open deployments and publications are settled. A sent transaction or published source cannot be recalled. Versions before 2.0 still read the deployments that 2.0 sent, but report their publication as `unrequested`.
3. Revoke connections on `/connect`. To disable the surface, clear the connector origin or secret, or restore the prior app revision. Existing skill and SDK clients need no migration. Keep the old secret protected while resolving prior records. A new secret makes old encrypted records unreadable, including client registrations and open deployments. Do not restore a stale Redis snapshot over live nonce or revocation records.
4. For a compromised credential, disable the affected capability immediately, isolate the signer, revoke active access and rotate through the operator’s secret manager. Reconcile pending transactions independently before re-enabling. Restrict the new account to disposable test funds.

## Directory reviews

The people who review plugins for OpenAI need a user name and a password that work at once, without a code by email or text message ([submission guide](https://developers.openai.com/plugins/deploy/submission)). GitHub can’t give them that. So `W3GPT_CONNECT_REVIEWER_PASSWORD` turns on a test account with the user name `reviewer` (`lib/connect/reviewer.ts`). The consent page then has a link to it, and the form behind that link asks for both. The account has no session, and the rest of the site doesn’t know it.

- After setting the password, deploy. Enter it in the directory’s review details and nowhere else, above all not in the plugin package.
- Each connection has builds, deployments and limits of its own, and at most 60 can be made in a day. So reviewers don’t see each other’s work. Someone who gets hold of the password reaches no one’s data, but can use up the day’s shared budget for testnet deployments.
- A new password ends all connections of the old one, and removing it ends the account. Keep it for as long as W3GPT is listed, because updates are reviewed too.
- The review details link to a recording of the review cases, `https://w3gpt.ai/connect-demo.mp4` (`public/connect-demo.mp4`). Record the cases again when their answers no longer match what W3GPT does.
- OpenAI reads the tools of a published plugin again every day, and `/mcp` answers only to a connection. The one that the portal uses ends after 90 days, so connect there again before that.

OpenAI’s portal returns to the same address as ChatGPT, but asks for less. Other servers’ maintainers saw in December 2026 that it names no `resource` and no `scope`, and that its `state` is longer than 512 characters. W3GPT therefore takes a missing resource as its only one, a missing scope as every permission with `offline_access`, and a state of up to 4,096 characters. The person still chooses the permissions on the consent page.

The ZIP for OpenAI’s portal needs the sign-in settings as well. They go into its `mcp.json`, under `extensions["com.openai"].auth` of the server ([package guide](https://developers.openai.com/plugins/build/plugins)): `type` is `oauth`, `client.mode` is `dcr`, the three addresses are the ones in `/.well-known/oauth-authorization-server`, and `baseScopes` names every scope and `offline_access`, because a connection without it ends after 15 minutes. Add them to that ZIP only. Codex installs the plugin from this repository, and version 0.180.0 skips a server whose entry has a field besides `type`, `url` and `headers`. The plugin then looks installed but has no tools, and only Codex’s log says why. To check it, install the plugin in an empty profile (`CODEX_HOME`) and look for W3GPT in `codex mcp list`.

## MCP registry

The [MCP registry](https://registry.modelcontextprotocol.io) lists Connect as `ai.w3gpt/solidity`. It takes that name only from someone who controls this site, and reads the proof from `/.well-known/mcp-registry-auth`. The private half of the key there was deleted after its one use. A published version can’t be edited, so each change to the listing is a new version with a new key:

1. Make an Ed25519 key as the registry’s [HTTP authentication](https://modelcontextprotocol.io/registry/authentication#http-authentication) guide describes. Put the public record in `app/.well-known/mcp-registry-auth/route.ts` and deploy it.
2. Start from the published `server.json` and raise its `version`.
3. Run `mcp-publisher login http --domain w3gpt.ai` with the private key, then `mcp-publisher validate` and `mcp-publisher publish`.
4. Run `mcp-publisher logout` and delete the private key.

## Reference

- [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)
- [OpenAI plugin authentication](https://developers.openai.com/plugins/build/auth) and [plugin formats](https://developers.openai.com/plugins/build/plugins)
- [Claude Code MCP](https://code.claude.com/docs/en/mcp) and [Claude connector authorization](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- [Etherscan V2 submission](https://docs.etherscan.io/api-reference/endpoint/verifysourcecode), [status](https://docs.etherscan.io/api-reference/endpoint/checkverifystatus) and [source readback](https://docs.etherscan.io/api-reference/endpoint/getsourcecode)
- [Node.js permissions](https://nodejs.org/api/permissions.html) and [Vercel Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)
