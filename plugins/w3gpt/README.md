# W3GPT

Write, test, deploy and verify Solidity contracts on testnets from the chat with your assistant. Build a project from supplied files. Inspect the ABI, selectors, storage layout and gas. Test return values, events, access restrictions, simulated payments and gas budgets in a private EVM. Ask for a deployment to Ethereum Sepolia or Polygon Amoy, and W3GPT’s wallet signs, pays and returns the contract’s address. Ask for verification, and the source is published on Sourcify or Etherscan. Compare revisions and check a public testnet contract against your build without sending source to the chain provider.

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

Then sign in. In Claude Code, open `/mcp` and choose W3GPT. In Codex, type `/mcp login w3gpt`. The browser opens, and you choose there what the assistant may do. Now ask “Use W3GPT to compile a Counter on Polygon Amoy and test incrementing it. Stop before deployment.”

To deploy, ask “Use W3GPT to write a token named Demo with a fixed supply of one million that goes to my address. Ask me for that address first. Test it and deploy it to Sepolia.” W3GPT itself asks for no approval after you connect. Whether Claude Code or Codex asks you before it deploys or publishes depends on its settings.

W3GPT’s wallet calls the constructor, so pass owners and recipients as arguments. If you want to deploy from your own wallet, say so. Your assistant then makes a link with the contract and its parameters filled in, and publishes the source on IPFS for it.

The MCP server must be enabled on the host. Builds expire after 24 hours. Keep secrets and private keys out of chat and source. A deployment makes bytecode and constructor arguments public. Verification publishes the complete source and says nothing about safety. Revoke access on [Connect](https://w3gpt.ai/connect). See the [developer guide](https://w3gpt.ai/connect.md) for local testing and setup.
