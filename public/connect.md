# W3GPT for Claude, ChatGPT and Codex

[Set up or revoke a connection](https://w3gpt.ai/connect) · [Privacy](https://w3gpt.ai/privacy) · [Terms](https://w3gpt.ai/terms) · [Source](https://github.com/markeljan/web3gpt)

Write, test, deploy and verify Solidity contracts on testnets without leaving the chat with your assistant. W3GPT’s wallet signs and pays. You open w3gpt.ai once, to connect.

The remote Model Context Protocol (MCP) endpoint is `https://w3gpt.ai/mcp`. Check the [Connect page](https://w3gpt.ai/connect) on your host first. A **Setup preview** banner means the service is disabled there. The plugin manifests point at the canonical production URL. A marketplace installation does not publish a directory listing or enable a server.

The [skill API](https://w3gpt.ai/skill.md) and existing `w3gpt` SDK keep their own chat and confirmation flow. A chat ID cannot authorize MCP. Connect through your W3GPT account and choose what the assistant may do.

## Try a fixed example on the host

On [Connect](https://w3gpt.ai/connect), choose **Run Counter example**. The public example compiles a fixed two-file Counter, checks the increment event and gas budget, reads 42 and checks that reset reverts with `NotAllowed()`. It uses the same restricted worker as the private tools. It takes no arguments, needs no account, and creates no personal build or public transaction. Results can be shared for up to five minutes on the same revision.

```sh
curl --fail --silent --show-error https://w3gpt.ai/connect/demo
```

A successful result includes `broadcast: false`, the compiler version, build and runtime hashes, a timestamp and gas used for each call. To test your own source, authorize the build tools below.

## Run a local demo first

In a checkout with Bun 1.5 and Node.js 26 on your PATH, run

```sh
bun install --frozen-lockfile
bun run connect:demo
```

The demo uses no credentials or public services. It exercises OAuth handlers with a test identity, a real MCP client on loopback, pinned solc and a disposable EVM. It calls every tool, including the exact Counter JSON below, all four inspection views, an ABI comparison and a direct creation check. It increments a Counter from 41 to 42 and rejects a deliberately wrong assertion. It then deploys the Counter with one call. An ephemeral test account signs once, even when the same call is repeated or arrives twice. A local RPC fixture executes the creation, models the receipt and checks that a lost answer never leads to a second transaction. The client reads the confirmed Counter through its ABI at the deployment block and a later block. An ownership fixture compares the intended owner and admin roles with the account that paid gas. A mock explorer demonstrates failed, mismatched and successful publication. A second client goes from sign-in to a verified source on a simulated Sepolia network, with token rotation, provider changes and rate limits, and matches every file with a simulated Sourcify V2 response. No public transaction, source upload or model call occurs.

## Choose one installation path

Use either the direct MCP configuration or a plugin in a client. Installing both can duplicate tools. Hosted assistants need a publicly reachable HTTPS address. Use the direct CLI commands with your own URL for a development server. The desktop app and web product may have different workspace policies.

### Claude web and desktop

1. Open [Add W3GPT to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=W3GPT&connectorUrl=https%3A%2F%2Fw3gpt.ai%2Fmcp). Claude shows its **Add custom connector** dialog with the name and address filled in, and a notice that they came from a link. Continue only if the address is `https://w3gpt.ai/mcp`.
2. If Claude asks how to sign in, choose **OAuth** with **Automatic registration (DCR)**. Add the connector and select **Connect**.
3. Sign in to W3GPT in the browser, check the return address and allow the permissions you want.

On a Team or Enterprise plan, an owner first [adds it for the organization](https://claude.ai/admin-settings/connectors?modal=add-custom-connector&connectorName=W3GPT&connectorUrl=https%3A%2F%2Fw3gpt.ai%2Fmcp). To fill in the dialog yourself, open [Claude Connectors](https://claude.ai/customize/connectors), select **Add** → **Add custom connector** and paste `https://w3gpt.ai/mcp`.

If you are signed in to a recent Claude Code CLI with an eligible paid Claude account, this command starts the **web connector** setup. Finish in your browser.

```sh
claude mcp add --web w3gpt https://w3gpt.ai/mcp
```

See [Claude’s custom connector guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) and [terminal setup](https://claude.com/changelog/add-connectors-from-your-terminal).

### Claude Code

For an MCP server scoped to the current project, run

```sh
claude mcp add --transport http w3gpt https://w3gpt.ai/mcp
```

For the plugin with its bundled workflow skill, use this alternative.

```sh
claude plugin install w3gpt --marketplace markeljan/web3gpt
```

Open Claude Code, run `/mcp`, select W3GPT and authenticate. To review the package locally before merging, run `claude plugin validate plugins/w3gpt --strict --profile directory` and `claude plugin install w3gpt --marketplace "$PWD"` from the checkout in an isolated profile. See [Claude Code MCP](https://code.claude.com/docs/en/mcp) and the [plugin reference](https://code.claude.com/docs/en/plugins/manifest-reference).

### ChatGPT

These steps are for ChatGPT Business, Enterprise and Edu on the web. That’s where OpenAI [lists support](https://help.openai.com/en/articles/12584461) for custom servers with tools that write, like W3GPT. On other plans, **Add custom MCP server** may be missing, or ChatGPT may use only tools that read. That isn’t enough to compile, test or deploy. Use the desktop app or [Codex](#codex) instead.

1. Open [ChatGPT Plugins](https://chatgpt.com/plugins). Choose **+** → **Add custom MCP server** where available. Workspace owners may need to enable custom plugins or developer access.
2. Name the server W3GPT, paste `https://w3gpt.ai/mcp` and choose OAuth with dynamic registration.
3. Review the tools, create the plugin, install it and authorize in W3GPT. Select it with `@` in a new chat.

In the ChatGPT desktop app, open **Settings** → **MCP servers** and select **Add server**. Choose **Streamable HTTP**, paste `https://w3gpt.ai/mcp`, save and restart. Then select **Authenticate**. The app shares this setup with the Codex CLI and the IDE extension, so you add W3GPT only once. [OpenAI’s guide](https://learn.chatgpt.com/docs/extend/mcp) describes this without naming any plan.

This is a custom installation. A public listing requires a separate submission and review. See [Connect to ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt) and [OpenAI authentication](https://developers.openai.com/plugins/build/auth).

### Codex

```sh
codex mcp add w3gpt --url https://w3gpt.ai/mcp
```

Complete the browser sign-in. If it did not start, run `codex mcp login w3gpt`. Start a new session and check `/mcp`.

If W3GPT says that a connection may not deploy or verify yet, sign in again with the command below. It asks for every permission, and you choose on W3GPT which ones to allow.

```sh
codex mcp login w3gpt --oauth-client-registration dcr --scopes contracts.read,contracts.build,contracts.deploy,contracts.verify,offline_access
```

Codex sends the MCP resource automatically. Avoid setting `--oauth-resource` or an extra `oauth_resource` in the W3GPT config. A repeated resource causes `invalid_request`. Remove the override, save the file and start a new login. Never share the callback URL.

For the plugin with its workflow skill, use the following alternative.

```sh
codex plugin marketplace add markeljan/web3gpt
codex plugin add w3gpt@w3gpt-tools
codex mcp login w3gpt
```

If Codex doesn’t find W3GPT for the last command, run `codex plugin marketplace upgrade` and try again.

The **Add to Codex** button on W3GPT starts the desktop install flow **after** the client knows `w3gpt-tools`. The CLI also accepts `codex plugin marketplace add "$PWD"` from a local checkout, followed by the same plugin add command. See [building plugins](https://developers.openai.com/plugins/build/plugins), [MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) and [desktop link requirements](https://learn.chatgpt.com/docs/reference/commands).

### VS Code

1. Run **MCP: Add Server** from the Command Palette and choose **HTTP**.
2. Paste `https://w3gpt.ai/mcp` and name the server `w3gpt`.
3. Choose **Allow** when VS Code says that the server wants to authenticate to W3GPT. Finish in the browser.

The return address is `http://127.0.0.1:33418/`, with another port if that one is taken. A remote window (SSH, WSL or a container) uses `https://vscode.dev/redirect`. See [MCP servers in VS Code](https://code.visualstudio.com/docs/agent-customization/mcp-servers).

### Cursor

Cursor is now called Grok Build. Add W3GPT to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` in one project. Without other servers, the whole file is `{ "mcpServers": { "w3gpt": { "url": "https://w3gpt.ai/mcp" } } }`.

Restart the app, open **Customize** → **MCPs** and sign in to W3GPT in the browser. For the `agent` command, run

```sh
agent mcp enable w3gpt
agent mcp login w3gpt
```

The return address is `http://localhost:8787/callback` or `https://www.cursor.com/agents/mcp/oauth/callback`. Older versions and the iOS app use `cursor://anysphere.cursor-mcp/oauth/callback`. See [MCP in Grok Build](https://docs.grok.com/build/agents-window/mcp).

## Try a build

No wallet or gas is needed for any of these tools. Your assistant can generate a short source file or submit one you have authorized. Keep private keys, tokens, wallet seeds and unrelated project files out of the prompt, source and arguments.

> Use W3GPT to compile a Counter for Polygon Amoy (80002). Inspect its ABI, storage and bytecode size. Test that adding one changes the count from 41 to 42 and emits Changed(uint256). Report gas used and check that a forbidden reset reverts. Stop before deployment.

The following examples are MCP tool arguments. Use a Streamable HTTP client, discover the tools with `tools/list` and send them through `tools/call`. Error results include `isError` and a safe `structuredContent.code`. Read the structured fields instead of parsing explanatory text.

**1. Check the host.** `get_networks` takes `{}` and reports the compiler, W3GPT’s wallet, the most it pays for one deployment and which capabilities are on. This connector supports Polygon Amoy (`80002`) and Ethereum Sepolia (`11155111`). Mainnets are refused.

**2. Compile a project.** Give `compile_contract` an entry file and up to eight imported files. Only submit files the user authorized. The entry name is `<contractName>.sol`. Include each imported file under its exact source-unit path, such as `lib/CounterMath.sol` or `@openzeppelin/contracts/utils/Address.sol`, including transitive imports. Parent traversal, duplicate paths and missing imports fail. The worker never downloads dependencies, reads a repository or runs build scripts. External library linking is unsupported.

The combined source limit is 49,152 UTF-8 bytes within a 96 KiB JSON-RPC request. Supply up to 16 positional scalar `constructorArgs` as strings. Use decimal integers, `true` or `false`, 0x-prefixed bytes or addresses, or plain text.

```json
{
  "chainId": 80002,
  "contractName": "Counter",
  "constructorArgs": ["41"],
  "dependencies": [
    {
      "path": "lib/CounterMath.sol",
      "source": "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.30;\nlibrary CounterMath {\n    function add(uint256 a, uint256 b) internal pure returns (uint256) { return a + b; }\n}"
    }
  ],
  "source": "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.30;\nimport \"./lib/CounterMath.sol\";\ncontract Counter {\n    event Changed(uint256 count);\n    error NotAllowed();\n    uint256 public count;\n    constructor(uint256 n) { count = n; }\n    function add(uint256 amount) external {\n        count = CounterMath.add(count, amount);\n        emit Changed(count);\n    }\n    function reset() external pure { revert NotAllowed(); }\n}"
}
```

Keep each file byte-for-byte, including line endings. The worker uses `v0.8.39+commit.ce47f2c8`, the `cancun` EVM target and 200 optimizer runs. The result includes `artifactId`, the entry digest, a sorted `dependencies` manifest, SHA-256 digests of the Standard JSON compiler input and constructor string array, Keccak-256 hashes of creation bytecode, runtime bytecode and complete creation input, and the expiry time in Unix milliseconds. A changed file creates a new artifact. Diagnostics identify a file, 1-based line and column, UTF-8 byte offsets and hints for common errors. Source excerpts and raw revert data stay out of responses.

The worker also runs the constructor once. If creation fails, the first diagnostic is a warning of kind `Constructor`. Its code says how: `CONSTRUCTOR_REVERTED`, `CONSTRUCTOR_OUT_OF_GAS`, `CONSTRUCTOR_CODE_TOO_LARGE`, `CONSTRUCTOR_HALTED` or `CONSTRUCTOR_OTHER_CODE`. The build can still be inspected, compared and checked against deployed code. Tests and deployment refuse it. A constructor that needs another deployed contract reverts here, because the local EVM holds no other contracts. A library on its own is reported as `CONSTRUCTOR_OTHER_CODE`, because creation writes its address into the code. Test it through a contract that uses it.

**3. Inspect the artifact.** Use `inspect_artifact` on the same connection. Each result includes initialization and runtime sizes and remaining bytes before EVM limits. Page with `offset` and `limit` (1–40), following `nextOffset` until it is null.

```json
{
  "artifactId": "<artifactId from compile_contract>",
  "section": "abi",
  "limit": 20
}
```

| Section   | What to use it for                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `abi`     | Get function inputs, return types, custom errors, selectors and event topics for client bindings.                                                      |
| `methods` | Map canonical signatures to four-byte function selectors.                                                                                              |
| `storage` | Check top-level slot, offset, type, encoding and width before changing state variables. This alone cannot establish upgrade safety.                    |
| `gas`     | Compare static solc execution estimates. Null indicates an unavailable or unbounded estimate. Actual network fees depend on the transaction and chain. |

**4. Run tests privately.** Give `run_tests` 1–12 ordered cases. Each suite starts with a fresh constructor. Calls keep persistent storage and balances while starting a new transaction for gas accounting, access warmth, original storage values and transient storage. Each call has 3,000,000 gas. Creation has 10,000,000, and on Sepolia another 50,000,000 for new state. No RPC or user-supplied JavaScript runs.

Gas follows the current rules of the build’s testnet, so the same call can cost a different amount on the other one. Since the Glamsterdam upgrade, Sepolia charges several times more than before for everything that adds state, such as a new storage slot, account or contract. Amoy charges more for cold storage and some precompiles since its Chicago upgrade.

```json
{
  "artifactId": "<artifactId from compile_contract>",
  "cases": [
    {
      "call": "add(uint256)",
      "args": ["1"],
      "expect": "success",
      "emits": "Changed(uint256)",
      "eventArgs": ["42"],
      "maxGas": 50000
    },
    {
      "call": "count()",
      "expect": "return",
      "returns": ["42"]
    },
    {
      "call": "reset()",
      "expect": "revert",
      "revertWith": "NotAllowed()",
      "revertArgs": []
    }
  ]
}
```

Use canonical signatures such as `add(uint256)` with scalar `args`. Pass a synthetic `from` address to test access restrictions, for example `"0x2222222222222222222222222222222222222222"`. Calls default to the constructor sender `0x1000000000000000000000000000000000000001`. Use raw 0x calldata without `args` for tuples, arrays and fallback calls.

- `success` requires a normal return. With `emits`, an event with that topic must come from the tested contract. Add `eventArgs` to require all indexed and non-indexed values in declaration order on the same log. Supply scalar values as strings. For indexed strings or bytes, send the original text or 0x bytes. The worker computes the topic hash.
- `return` compares scalar `returns` encoded against the ABI or exact raw `output` bytes. Choose one. Use `output` with raw calldata.
- `revert` requires an explicit revert. Add `revertWith` to check a declared custom error, `Error(string)`, `Panic(uint256)` or a 4-byte selector. To check the complete payload, use a named signature with `revertArgs`, for example `{"call":"withdraw(uint256)","args":["8"],"expect":"revert","revertWith":"Limit(uint256)","revertArgs":["8"]}`. Pass `[]` to require a zero-argument error with no trailing bytes. Running out of gas is not a revert.
- `exception` requires a call that stops without returning or reverting. Add `exception` with `OUT_OF_GAS`, `INVALID_OPCODE` or `OTHER` to require one kind, for example `{"call":"spin()","expect":"exception","exception":"OUT_OF_GAS"}` for an endless loop.
- `maxGas` caps measured execution gas per independent call before refunds, up to 3,000,000. It excludes intrinsic gas such as transaction base cost and calldata. Use a network estimate before deployment.
- `simulatedValueWei` tests payable calls locally. Pass a decimal string from `"0"` to `"1000000000000000000"`. The synthetic caller is topped up to the call value when short. Reverting an EVM call rolls back its transfer. The field is rejected in deployment requests, which always create contracts with zero value.

For example, call a payable function on your own local test artifact with `{"call":"deposit()","simulatedValueWei":"7","expect":"success"}`. Follow with `{"call":"total()","expect":"return","returns":["7"]}` if the contract exposes that balance through `total()`.

Each result shows gas used, outcome, the kind of exception and a failure reason when applicable. `creationGasUsed` covers the constructor and storing the code, without the transaction’s base cost and calldata. `EVENT_ARGUMENTS` or `REVERT_ARGUMENTS` means the signature matched but the encoded values did not. Missing events and wrong selectors have separate reasons. No log data or revert bytes leave the worker. Only a passing suite yields a `testId`, and at least one of its cases must check a result: a returned value, a revert, an exception or an event. Calls that only have to succeed or stay below `maxGas` earn none. The ID is bound to the artifact, cases and runner version. After a runner change, rerun the tests. Check existing transaction status before preparing any new request. The disposable EVM has no live balances or external contracts. Use local Foundry or Hardhat tests as well for forks, fuzzing, integration and full transaction costs.

For contracts with Solidity `immutable` fields, the compiler returns a runtime template with zeros where the values go. W3GPT checks that the constructor fills only the compiler-declared slots and uses one consistent value per immutable, both in tests and on the network. Every other byte must match the template. The template hash (`runtimeBytecodeHash`, with `runtimeBytecodeKind` set to `immutable_template`) is therefore not the hash of the deployed code.

### Compare revisions

Call `compare_artifacts` with `{"before":"<original artifact ID>","after":"<candidate artifact ID>"}`. Both builds must be on the same chain and belong to the same account and client. Use `offset` and `limit` for subsequent pages. The summary covers all changes, even when the entries span several pages.

- `changes.removedOrModifiedAbi` counts previously exposed signatures that disappeared or changed. The comparison includes argument names, indexed event fields, outputs, tuple shapes and mutability. Inspect the related ABI entries before regenerating clients.
- `changes.layoutChanged` checks nested storage types and labels too. A rename can change it, even if the slot stays the same. Null means an older artifact needs recompilation. Slot and byte-offset rows only cover top-level fields.
- `sizes.runtimeDelta` and `sizes.initCodeDelta` measure growth in bytes. The gas section compares static estimates. Always rerun functional tests on the new artifact. A diff cannot certify an upgrade.

### Check an existing testnet contract

Use `check_deployed_code` to check a contract created with another tool, such as Foundry. Compile the same project with identical file names, compiler settings and constructor arguments first. Only public network identifiers go to the RPC. This requires read and build access together. Check `get_networks.codeCheckEnabled` for availability.

```json
{
  "artifactId": "<artifact ID>",
  "chainId": 80002,
  "address": "<public testnet address>",
  "transactionHash": "<optional direct creation transaction hash>"
}
```

Omit `transactionHash` for a runtime-only comparison. `runtime_match` means the bytecode matched at the indicated block. With a transaction hash, `creation_match` also requires the expected direct creation input, successful receipt and contract address with at least two confirmations. A missing receipt or changed block can result in `pending`. Check the same identifiers again. `no_code`, `reverted`, `creation_mismatch` or `runtime_mismatch` do not establish a match. For a build with immutables, `immutableValues` is `not_checked`: another deployment of the same source with other values is a `runtime_match` too. A `creation_match` covers the constructor arguments. Factory creation proofs are unsupported. This tool leaves `sourceVerification` at `not_checked`. It cannot establish proxy state, published source or safety.

### Deploy with W3GPT

**5. Deploy when the person asks for it.** Call `deploy_contract` with a passing `testId` and a new UUID. W3GPT’s wallet signs, pays the gas and sends the transaction right away. Nobody opens a page or connects a wallet. The transaction can’t be undone, so never call this tool without a request to deploy. Bytecode and constructor arguments become public. External library links are unsupported.

```json
{
  "artifactId": "<artifactId>",
  "testId": "<passing testId for that artifact>",
  "chainId": 11155111,
  "requestId": "<fresh UUID>"
}
```

The answer comes after at most about 45 seconds, usually with `status: "confirmed"`, the contract’s `address`, `explorerUrl`, `transactionUrl` and the cost in `costWei`. `get_networks` shows the account as `deployer` and the most it pays for one deployment as `maxCostWei`. Use the `requestId` as `deploymentId` in the other tools.

**W3GPT’s wallet is the constructor’s caller.** A constructor that sets `owner = msg.sender` gives the contract to W3GPT for good. `compile_contract` adds a `deployerNote` when a constructor reads its caller. Take owners, admins and recipients as constructor arguments instead, and ask the person for the addresses.

**6. Check the status.** Call `deployment_status` with `{"deploymentId":"<the requestId>"}`. The same ID never sends a second transaction, so repeat `deploy_contract` unchanged if its answer got lost. Reusing an ID for another build, test or network fails with `REQUEST_CONFLICT`.

| Status      | Meaning                                                                                                         | What to do                                       |
| ----------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `confirmed` | Matching creation transaction, successful receipt, expected address and runtime code, two or more confirmations | Share the address and the explorer link          |
| `preparing` | W3GPT is still working on the request. Nothing was sent so far                                                  | Check again in a few seconds                     |
| `pending`   | The transaction was sent and is not confirmed yet                                                               | Check again with the same ID. Don’t deploy again |
| `unknown`   | The network did not say whether it has the transaction                                                          | Check again with the same ID. Don’t deploy again |
| `not_sent`  | W3GPT stopped before sending                                                                                    | Deploy with a new `requestId`                    |
| `dropped`   | The network doesn’t have the transaction, so nothing was deployed                                               | Deploy with a new `requestId`                    |
| `reverted`  | The creation failed on the network                                                                              | Find the cause before you deploy again           |
| `mismatch`  | The network’s record doesn’t match the build                                                                    | Don’t use the contract                           |

Deployment records expire after 24 hours. Keep the address and the transaction link. If a record has expired, look at the explorer before you decide about another deployment.

### Read a confirmed contract

Use `read_deployment` to inspect a value on a confirmed W3GPT deployment, including before source publication. Check `get_networks.deploymentReadEnabled` and use the same W3GPT account and client that deployed it. Take the three IDs from `deployment_status` and the exact function signature from `inspect_artifact`. The provider receives the contract address, transaction hash, function selector and encoded arguments. Use public arguments only.

```json
{
  "deploymentId": "<original UUID>",
  "chainId": 11155111,
  "artifactId": "<artifact.artifactId>",
  "call": "count()",
  "at": "deployment"
}
```

The sample Counter returns `["41"]` in `returns` with `returnTypes: ["uint256"]`. The default `at: "deployment"` reads the state at the end of the receipt block. Other transactions in that block may already have changed it. For comparison, use `at: "latest"`. Record `blockNumber` and `blockHash` for each observation. The latest block can change. Reads recheck the receipt and matching runtime and require a canonical block hash for both code and call. A read supplies no verification or audit result.

Only named `view` and `pure` functions in the same build are eligible. Pass up to eight `args` as strings for addresses, booleans, decimal integers or `bytes32` role IDs. Read one to eight address, boolean or integer results. Calls use the zero address and no value. Caller-dependent results describe that simulated caller. Raw calldata, arbitrary targets, caller overrides, dynamic types and writes are unavailable. Both the build and request must still be retained.

**Check ownership for privileged contracts.** Ask for the intended public owner address before compiling and pass it to the constructor. Then test `owner()`, role membership and restricted functions from both the intended owner and a non-owner. In the disposable EVM the constructor uses a synthetic caller.

After confirmation, use `read_deployment` or a trusted read-only client on the receipt address to check `owner()` and any applicable `hasRole` or admin getters. For example, call `admins(address)` with `args: ["<public address>"]`. Check both the intended account and W3GPT’s wallet. Connect checks creation and bytecode. It cannot infer your intended access policy. Report unconfirmed roles if getters or read access are unavailable. Stop on a mismatch. The sample Counter has no privileged roles.

### Publish and verify the source

**7. Publish the source when the person asks for it.** Until then it stays private. Call `verify_contract` with `{"deploymentId":"<the requestId>"}` on a confirmed deployment. The complete source, every dependency and the compiler settings go to the service named in `verificationProvider`, Sourcify or Etherscan, and stay public for good. Other explorers can copy them.

The answer has `verification: "verified"` with a public `sourceUrl`, or `pending`. After `pending`, check `deployment_status` again after about 15 seconds. Only `verified` means that the published source, compiler, transaction and deployed bytecode match. For Sourcify V2, W3GPT requires exact creation and runtime matches and compares every source file with the build. After `failed` you can call `verify_contract` again. After a provider error, a rate limit or a lost answer it is `unknown`. The source may be public by then, so check later with the same ID. Report `mismatch` as it is. A verified contract can contain serious bugs. No audit is performed.

### Deploy from your own wallet

This is only for people who say that they want to use their own wallet. Call `create_deploy_link` with `{"artifactId":"<artifactId>"}` and give them the `url`. The page loads the contract and its constructor parameters from IPFS. The person can change the parameters and the network there, connects a wallet and deploys. Their wallet signs, pays and is the constructor’s caller. The page offers testnets and one mainnet, Metis Andromeda, where the person pays with real funds. Ethereum mainnet isn’t available there either.

The link puts every source file on IPFS, where it stays public. A deployment from that page is listed on [W3GPT’s contracts page](https://w3gpt.ai/contracts), and its source goes to a block explorer for verification. `deployment_status` knows nothing about it. To check the contract, use `check_deployed_code` with the address from the page.

## Permissions, credentials and privacy

| Permission         | Tools                                                                    | Effect                                                                     |
| ------------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `contracts.read`   | `get_networks`, `deployment_status`                                      | Read capabilities and the caller’s deployment evidence                     |
| `contracts.build`  | `compile_contract`, `inspect_artifact`, `compare_artifacts`, `run_tests` | Store encrypted builds, inspect the interface and run bounded local checks |
| `contracts.deploy` | `deploy_contract`                                                        | Deploy to testnets right away, signed and paid by W3GPT’s wallet           |
| `contracts.verify` | `verify_contract`                                                        | Publish the source of a deployment for good                                |

`check_deployed_code` and `read_deployment` need both `contracts.read` and `contracts.build`. `create_deploy_link` needs `contracts.build` and `contracts.verify`, because it publishes the source too. All requested permissions are selected when you connect, and you can leave some out. Connections made before version 2 agreed to an approval on w3gpt.ai for each deployment. They keep reading and building, and need to connect again before they can deploy or publish.

**Decide whether you are asked first.** After you connect, W3GPT asks for no other approval. Whether you are asked in the chat before something is deployed or published depends on your assistant and its settings.

- **ChatGPT on the web** asks by default.
- **Codex** asks by default in the CLI. In the ChatGPT desktop app it starts with **Approve for me**, where an automatic reviewer decides instead of you. To be asked, choose **Ask for approval** below the message box, or set `approval_policy = "on-request"` and `approvals_reviewer = "user"` in Codex’s `config.toml`.
- **Claude** usually doesn’t ask in Auto mode, where most of its plans start. To be asked each time, open **Customize > Connectors**, select W3GPT, and in the **Permissions** tab set the tools that deploy or publish to **Always ask**.

To rule something out, leave its permission out when you connect.

If you need another permission, reconnect and allow it. Choose **Revoke** under [Your connections](https://w3gpt.ai/connect#permissions) to end a connection, including its refresh tokens. Remove the local server or plugin in your client separately.

The MCP server issues a `401` challenge pointing at [protected resource metadata](https://w3gpt.ai/.well-known/oauth-protected-resource/mcp). [Issuer metadata](https://w3gpt.ai/.well-known/oauth-authorization-server) advertises registration, authorization, token and revocation endpoints. Use dynamic registration, authorization code with S256 PKCE, unpredictable `state` and the exact MCP URL as `resource` on both authorization and token requests. Only the return addresses of ChatGPT, Claude, VS Code and Cursor are accepted, plus loopback addresses for apps on your own computer. A registration with any other address is refused as a whole. Send bearer credentials only in the Authorization header. Access tokens last up to 15 minutes. Clients requesting `offline_access` may renew for up to 90 days with rotating refresh tokens. Replaying a used credential invalidates that grant. See the [MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).

Build inputs are encrypted in the W3GPT store and scoped to the authorizing account and registered client. Build, test and deployment records have a 24-hour TTL. Nothing goes to IPFS or the public dashboard unless you ask for a link for your own wallet. The assistant you use may retain prompts or source under its own policies. Revoking a connection does not undo a deployment or publication.

## Limits and errors

A user can make 150 MCP requests, 12 builds, 24 test runs and 20 code checks per ten-minute window. Each worker has a 12-second timeout, a bounded heap, restricted file access and no network access. Publications and links for an own wallet are limited to 10 each per user and hour.

W3GPT’s wallet deploys up to 10 contracts per user and hour, counted together with the web chat. It pays at most 0.005 test ETH for a deployment on Sepolia and 0.5 test POL on Amoy. All users share a daily budget on each testnet, 0.25 test ETH and 2.5 test POL. One user can use up to 0.1 test ETH and 1 test POL of it. A deployment counts with its highest possible cost until the network confirms it, and then with what it really cost. The gas limit includes 25% headroom and is capped at 3,000,000 on Amoy or 20,000,000 on Sepolia, where creating a contract takes six to seven times more gas since the Glamsterdam upgrade. When the limit has room, the transaction offers more than twice the current base fee, so that a rise doesn’t hold it up. The network charges only what the block asks for.

- `401` or `403` means you need to authenticate or allow a required scope. The challenge identifies the resource and scopes.
- `429` means a fixed window has reached its limit. Respect `Retry-After` when present.
- `INVALID_REQUEST` means that an input is missing, unknown or outside its limits. For a tool’s own inputs, the message names the field and what fits there.
- `COMPILE_ERROR`, `INVALID_ARGUMENTS` or `INVALID_TEST` means revise the input. `SANDBOX_FAILED` may indicate a resource limit or an unsupported host runtime.
- `INVALID_READ` means check the exact ABI signature, argument types and supported returns. `READ_FAILED` leaves the value unconfirmed. A revert, a missing historical block or a provider without canonical block support can cause this. Reads are limited to 20 per user per ten minutes.
- `CONSTRUCTOR_FAILED` means creation failed in the local EVM. The diagnostic says how. `RUNTIME_MISMATCH` means the constructor installed different code from the compiled runtime. No passing test record was issued.
- `WRONG_CHAIN`, `TEST_FAILED` and `CREATION_REVERTED` mean that this build can’t be deployed like this. Nothing was sent. Never change the chain or inputs silently.
- `COST_LIMIT`, `WALLET_EMPTY`, `DAILY_LIMIT` and `DEPLOY_LIMIT` mean that W3GPT’s wallet doesn’t pay for this deployment now. Nothing was sent. The message says what helps, for example the other testnet.
- `NETWORK_UNAVAILABLE` means that the testnet did not answer. Nothing was sent or published. Try again in a minute with the same IDs. A new deployment can also use the other testnet.
- `BUSY` means that other deployments use the wallet at the moment. Nothing was signed. Try again in a minute with the same `requestId`.
- `REQUEST_CONFLICT` means that the ID belongs to another deployment. `AMBIGUOUS` or a transport timeout means check the original request first. Never deploy again with a new ID while its outcome is open.
- `NOT_CONFIGURED`, `DEPLOY_DISABLED`, `VERIFY_DISABLED` or `LINK_DISABLED` means the operator has not enabled the relevant capability. Follow the [operator notes](https://github.com/markeljan/web3gpt/blob/main/docs/connect-operations.md) for setup.
