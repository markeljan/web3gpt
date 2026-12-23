# W3GPT

Build a Solidity project from supplied files. Inspect the ABI, selectors, storage layout and gas. Test return values, events, access restrictions, simulated payments and gas budgets in a private EVM. Compare revisions and check a public testnet deployment against your build without sending source to the chain provider. Review testnet gas and approve one exact deployment in W3GPT. Use a disposable testnet EOA and a sign-only wallet or independent offline signer. Never share signed bytes with a coding agent. A second review names the public verification provider, Sourcify or Etherscan, before releasing all source files.

This plugin connects to [W3GPT](https://w3gpt.ai/connect) over HTTP with OAuth. It contains a skill and one remote MCP server. It runs no local scripts. Use one installation path.

**Claude Code**

```sh
claude plugin install w3gpt --marketplace markeljan/web3gpt
```

**Codex**

```sh
codex plugin marketplace add markeljan/web3gpt
codex plugin add w3gpt@w3gpt-tools
```

Open `/mcp` in your client, complete sign-in in the browser and start with read and build access. Then ask “Use W3GPT to compile a Counter on Polygon Amoy and test incrementing it. Stop before deployment.”

For sponsored gas, ask “Check `get_networks` for `agentSponsor` and prepare a W3GPT-sponsored Sepolia preview for my passing build. Show the exact transaction and stop for review.” Only the signed-in owner can approve sending. Source publication needs separate approval.

The MCP server must be enabled on the host. Builds expire after 24 hours. Keep secrets and private keys out of chat and source. RPC estimates disclose bytecode and arguments. A broadcast makes them public, and explorer verification publishes the complete source. Verification says nothing about safety. Revoke access on [Connect](https://w3gpt.ai/connect). See the [developer guide](https://w3gpt.ai/connect.md) for local testing and setup.
