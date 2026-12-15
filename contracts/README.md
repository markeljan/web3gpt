# W3GPT Agent Hub

`W3GPTAgentHub.sol` is Web3GPT's own contract on Metis: a registry of AI agents and a launch
factory. It exists so that what people do with Web3GPT agents on Metis happens on a contract
that is ours, from wallets that are theirs. That is what Metis Rise counts, and it gives each
agent a public track record.

| Chain           | Chain ID | Hub address                                  | Status                                                                                                                                                       |
| --------------- | -------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Metis Andromeda | 1088     | `0x804D69cceE5739A6F59C54F6c68F462721862eB2` | Live since 15 December 2026 ([transaction](https://andromeda-explorer.metis.io/tx/0x8a434ccd7389669c25dfbf62ae1ca823655a89b5b507c269f3f9454ebffe06d2))       |
| Metis Sepolia   | 59902    | `0x0D6d7137ae9711932947559eFb5ba7dFFC9a2d99` | Live since 15 December 2026 ([transaction](https://sepolia-explorer.metisdevops.link/tx/0x8c6faba3df20dc8ec5d05c6e67dfc567bb1baa3ddbf00b4a2ad5c36b44171b79)) |

This is version 1.0.0. The source is verified: on
[Sourcify](https://repo.sourcify.dev/1088/0x804D69cceE5739A6F59C54F6c68F462721862eB2) for Metis
Andromeda (an exact match of the creation and the runtime bytecode) and on the
[explorer](https://sepolia-explorer.metisdevops.link/address/0x0D6d7137ae9711932947559eFb5ba7dFFC9a2d99?tab=contract)
for Metis Sepolia. [Deploy](#deploy) describes how it got there and how to verify it again.

The addresses were known before deployment because the hub is created through the deterministic
deployment proxy (`0x4e59b44847b379578588920cA78FbF26c0B4956C`) with a fixed salt. The app asks the
chain whether there is code at the address (`lib/agent-hub/client.ts`); on a chain without the
hub it behaves as it did before the hub existed. Nothing has to be configured or redeployed.

## What it does

An agent is an [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) identity (an NFT in the
Identity Registry). Its owner lists it on the hub once. From then on:

| Function                             | Who calls it                        | What happens                                                                                                             |
| ------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `registerAgent(agentURI, launchFee)` | Anyone                              | Mints a new identity to the caller and lists it. One transaction.                                                        |
| `listAgent(agentId, launchFee)`      | The identity's owner                | Lists an identity that already exists.                                                                                   |
| `launch(agentId, salt, initCode)`    | The user's wallet                   | Creates the contract with CREATE2, records the launch and collects the agent's fee. One transaction.                     |
| `recordLaunch(agentId, nonce)`       | The wallet that deployed a contract | Records a contract the caller created with an ordinary deployment. The hub recomputes the address from caller and nonce. |
| `rate(launchId, score)`              | The wallet that made that launch    | Scores the agent 0 to 100, once per launch, and mirrors it to the ERC-8004 Reputation Registry.                          |
| `tip(agentId)`                       | Anyone                              | Sends the attached value to the agent.                                                                                   |
| `setLaunchFee`, `withdraw`           | The identity's current owner        | Changes the fee per launch; pays out fees and tips.                                                                      |
| `totals`, `getAgents`, `getLaunches` | Anyone (views)                      | What metis.fun and `/api/metis/stats` read.                                                                              |

Pass `type(uint256).max` as `agentId` to launch without crediting an agent.

### Two launch paths

Inside a constructor run by `launch`, `msg.sender` is the hub. A constructor that makes
`msg.sender` the owner, or mints to it, would hand that to the hub for good. So the app only
uses `launch` when the compiled constructor provably never reads `msg.sender` or `tx.origin`
(`lib/solidity/constructor-caller.ts`, decided in `/api/wallet-deploy/prepare`). Every other
contract is deployed by the wallet directly and then recorded with `recordLaunch`, a second
transaction. Either way the user's wallet signs, and the launch is on the hub.

Deployments made by Web3GPT's server wallet (the chat agent's `deployContract` tool, the skill
API) never go through the hub. They are not user activity, and counting them would inflate
the hub's numbers.

### Trust

- The hub has no owner, no admin and no upgrade path. Whoever deploys it gets no rights.
- It holds only launch fees and tips, per agent, until that agent's owner withdraws them.
- Who owns an agent is whatever the Identity Registry says. The canonical registry is
  upgradeable, so its upgrade authority could in principle redirect balances that have not been
  withdrawn. Every other registry call is isolated: launches keep working if a registry
  fails, and a failing Reputation Registry only stops the mirroring of ratings.
- Nothing can be removed on-chain. The platform can hide an identity from its own pages:
  `SADD onchain-agents:hidden <chainId>:<agentId>` in Redis.
- The contract has not had an external audit. It holds small balances by design.

## Build

The hub's address depends on its creation bytecode, and the bytecode ends in a hash of the
compiler's metadata: the source text, the source file name and the settings. Changing any of
them is a new contract at a new address. The build is therefore pinned in `build.ts` (bundled
solc 0.8.39, optimizer 200 runs, EVM target `shanghai` because Metis runs a pre-Cancun EVM) and
its output is committed:

```bash
bun scripts/build-agent-hub.ts
```

That rewrites `artifacts/W3GPTAgentHub.json`, `artifacts/W3GPTAgentHub.standard-input.json` and
`lib/agent-hub/abi.ts`, and prints the address for each chain. Copy changed addresses into
`lib/agent-hub/config.ts`. `test/agent-hub-deployment.test.ts` fails while the committed files
and the source disagree.

## Deploy

The script is a dry run unless you pass `--send`. It refuses to continue if the RPC reports a
different chain id, or if the deployment proxy or the Identity Registry is missing.

```bash
# What would happen: addresses, sender, balance, estimated cost. Sends nothing.
bun scripts/deploy-agent-hub.ts --chain 59902

# Metis Sepolia first, then Metis Andromeda (real METIS: about 2.5M gas).
bun scripts/deploy-agent-hub.ts --chain 59902 --send
bun scripts/deploy-agent-hub.ts --chain 1088 --send

# Submit the explorer verification again.
bun scripts/deploy-agent-hub.ts --chain 1088 --verify
```

- The key comes from `HUB_DEPLOYER_PRIVATE_KEY`, or `DEPLOYER_PRIVATE_KEY` when that is unset.
  Any funded wallet works, and the address is the same whoever sends.
- `--rpc <url>` uses another RPC. `BLOCKSCOUT_API_KEY` is passed to the explorer when set.
- After `--send` the script submits the standard JSON input to the explorer and prints what to
  enter by hand if the explorer does not accept it. Do not skip verification: Metis Rise only
  counts contracts that are verified on the Andromeda explorer.
- An explorer cannot verify a contract it has not indexed yet, and the hub is created by an
  internal call of the proxy, which explorers index later than the transaction itself. Right
  after the deployment the answer was "Unable to verify" on both Metis explorers; on Metis
  Sepolia `--verify` passed a few minutes later. `--verify` sends no transaction and needs no
  key, so it can be repeated from anywhere.
- [Sourcify](https://sourcify.dev) verifies against the chain itself, so it does not wait for an
  explorer. `POST /server/v2/verify/<chainId>/<address>` takes a JSON body with `stdJsonInput`
  (the content of `contracts/artifacts/W3GPTAgentHub.standard-input.json`), `compilerVersion`
  and `contractIdentifier` (`W3GPTAgentHub.sol:W3GPTAgentHub`). It also passes the result on to
  the chain's Blockscout explorer.
- A public RPC can answer from a node that is a block behind the one that returned the receipt.
  The script therefore waits for the hub's code to show up before it reports success. If it
  still reports that the code is missing, do not send again: the address can only be created
  once, and `--verify` tells you whether it is there.
- Any wallet can also deploy it from [metis.fun](https://metis.fun), which offers a button for
  it while the hub is not on a chain yet. It sends the same transaction, so the address and the
  bytecode are the same; run `--verify` afterwards.
- Both apps notice the hub within about half a minute. Check `/api/metis/stats`: `hub.status`
  becomes `live`.
- metis.fun ([markeljan/metis-fun](https://github.com/markeljan/metis-fun)) carries copies of
  the ABI, the creation bytecode and the addresses. After a new build, copy them over
  (`lib/hub/abi.ts`, `lib/hub/creation-code.ts`, `lib/hub/config.ts` there); its tests recompute
  the addresses and fail on a stale copy.

## Tests

The hub runs in the test suite on an in-memory EVM configured like Metis (Berlin rules plus
`PUSH0`, no `MCOPY`, no transient storage), against registries that behave like the ERC-8004
reference ones:

- `test/agent-hub-contract.test.ts`: every function and failure of the contract.
- `test/agent-hub-deployment.test.ts`: the committed build and the deterministic addresses.
- `test/metis-platform.test.ts`, `test/metis-wallet-launch.test.ts`: the app against a whole
  in-memory chain, from publishing an agent to launching through the hub and reading it back.
