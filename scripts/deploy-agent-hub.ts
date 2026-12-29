import { parseArgs } from "node:util"
import type { Hex } from "viem"
import { createPublicClient, createWalletClient, formatEther, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { getHubStandardInput, readHubArtifact } from "@/contracts/build"
import { computeHubAddress, getHubConstructorArgs, getHubDeploymentCalldata } from "@/contracts/deployment"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { CANONICAL_AGENT_HUBS, CREATE2_DEPLOYER } from "@/lib/agent-hub/config"
import { getChainById, getChainDetails } from "@/lib/config"
import { getDeploymentTransport } from "@/lib/solidity/deployment-transport"

// Deploys the W3GPT Agent Hub to a Metis chain and verifies it on the explorer.
//
//   bun scripts/deploy-agent-hub.ts --chain 59902            what would happen (sends nothing)
//   bun scripts/deploy-agent-hub.ts --chain 59902 --send     deploy to Metis Sepolia, then verify
//   bun scripts/deploy-agent-hub.ts --chain 1088 --send      deploy to Metis Andromeda (real METIS)
//   bun scripts/deploy-agent-hub.ts --chain 1088 --verify    only (re)submit the explorer verification
//
// The key comes from HUB_DEPLOYER_PRIVATE_KEY, or DEPLOYER_PRIVATE_KEY (the
// app's server wallet) when that is not set. `--rpc <url>` overrides the RPC.
//
// The hub is created through the deterministic deployment proxy from the
// committed bytecode, so it always lands at the address in
// lib/agent-hub/config.ts, whoever sends the transaction. It has no owner: the
// sender gets no special rights. The app notices the deployment by itself.

const VERIFY_POLL_ATTEMPTS = 10
const VERIFY_POLL_INTERVAL_MS = 5000
const CODE_POLL_ATTEMPTS = 15
const CODE_POLL_INTERVAL_MS = 2000
const MIT_LICENSE_TYPE = "3"

const { values } = parseArgs({
  options: {
    chain: { type: "string" },
    rpc: { type: "string" },
    send: { default: false, type: "boolean" },
    verify: { default: false, type: "boolean" },
  },
})

/** A problem to report without a stack trace. */
class Refusal extends Error {}

const resolveTarget = () => {
  const id = Number(values.chain)
  const hub = CANONICAL_AGENT_HUBS[id]
  const viemChain = getChainById(id)
  if (!(hub && viemChain)) {
    throw new Refusal(`--chain must be one of: ${Object.keys(CANONICAL_AGENT_HUBS).join(", ")}`)
  }
  const built = readHubArtifact()
  const address = computeHubAddress(built, hub)
  if (address !== hub.address) {
    throw new Refusal(
      `The committed artifact gives ${address}, but lib/agent-hub/config.ts says ${hub.address}. Run bun scripts/build-agent-hub.ts and update the config.`
    )
  }
  return { artifact: built, chain: viemChain, chainId: id, deployment: hub, hubAddress: address }
}

/** Prints a refusal and exits; anything else is a bug and keeps its stack trace. */
const exitOnRefusal = (error: unknown): never => {
  if (!(error instanceof Refusal)) {
    throw error
  }
  console.error(`\n${error.message}`)
  process.exit(1)
}

const getTarget = () => {
  try {
    return resolveTarget()
  } catch (error) {
    return exitOnRefusal(error)
  }
}

const { artifact, chain, chainId, deployment, hubAddress } = getTarget()

const transport = values.rpc ? http(values.rpc) : getDeploymentTransport(chain)
const publicClient = createPublicClient({ chain, transport })

const hasCode = async (address: Hex) => {
  const code = await publicClient.getCode({ address })
  return Boolean(code && code !== "0x")
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Waits for the RPC to show code at an address. A public RPC is several nodes
 * behind a load balancer, and the node that answers a read can be a block
 * behind the one that returned the receipt: on Metis Andromeda the first read
 * after the receipt came back empty although the hub had just been created.
 */
const waitForCode = async (address: Hex) => {
  /* eslint-disable no-await-in-loop -- polling, one request at a time */
  for (let attempt = 0; attempt < CODE_POLL_ATTEMPTS; attempt += 1) {
    if (await hasCode(address)) {
      return true
    }
    await sleep(CODE_POLL_INTERVAL_MS)
  }
  /* eslint-enable no-await-in-loop */
  return false
}

const explorerApi = async (
  params: Record<string, string>
): Promise<{ message?: string; result: string; status: string }> => {
  const { explorerApiUrl } = getChainDetails(chain)
  const body = new URLSearchParams(params)
  if (process.env.BLOCKSCOUT_API_KEY) {
    body.append("apikey", process.env.BLOCKSCOUT_API_KEY)
  }
  const response = await fetch(explorerApiUrl, {
    body: body.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    method: "POST",
  })
  if (!response.ok) {
    throw new Error(`The explorer answered ${response.status}`)
  }
  return await response.json()
}

/** Submits the standard JSON input the hub was built from, then waits for the explorer's verdict. */
const verify = async () => {
  const constructorArguments = getHubConstructorArgs(artifact, deployment)
  console.log("\nVerifying on the explorer...")
  const submitted = await explorerApi({
    action: "verifysourcecode",
    codeformat: "solidity-standard-json-input",
    compilerversion: artifact.compilerVersion,
    constructorArguments,
    contractaddress: hubAddress,
    contractname: `${artifact.sourceName}:${artifact.contractName}`,
    licenseType: MIT_LICENSE_TYPE,
    module: "contract",
    sourceCode: JSON.stringify(getHubStandardInput()),
  })
  console.log(`  submitted: ${submitted.message ?? ""} ${submitted.result}`.trimEnd())
  if (submitted.status !== "1") {
    return
  }
  /* eslint-disable no-await-in-loop -- polling, one request at a time */
  for (let attempt = 0; attempt < VERIFY_POLL_ATTEMPTS; attempt += 1) {
    await sleep(VERIFY_POLL_INTERVAL_MS)
    const status = await explorerApi({ action: "checkverifystatus", guid: submitted.result, module: "contract" })
    console.log(`  ${status.result}`)
    if (!status.result.toLowerCase().includes("pending")) {
      if (!status.result.toLowerCase().includes("pass")) {
        // Seen on both Metis explorers right after the deployment.
        console.log(
          "  An explorer cannot verify a contract it has not indexed yet. If the hub was deployed a moment ago, run this again with --verify in a few minutes."
        )
      }
      return
    }
  }
  /* eslint-enable no-await-in-loop */
}

const printManualVerification = () => {
  const { explorerUrl } = getChainDetails(chain)
  console.log(`
If the explorer did not verify it, do it by hand at
  ${explorerUrl}/address/${hubAddress}?tab=contract
with "Solidity (Standard JSON input)":
  compiler:          ${artifact.compilerVersion}
  input file:        contracts/artifacts/W3GPTAgentHub.standard-input.json
  contract:          ${artifact.sourceName}:${artifact.contractName}
  constructor args:  ${getHubConstructorArgs(artifact, deployment)}`)
}

const getSender = () => {
  const key = process.env.HUB_DEPLOYER_PRIVATE_KEY || process.env.DEPLOYER_PRIVATE_KEY
  if (!key) {
    throw new Refusal("Set HUB_DEPLOYER_PRIVATE_KEY (or DEPLOYER_PRIVATE_KEY) to the key that pays for the deployment.")
  }
  return privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex)
}

const main = async () => {
  // A wrong RPC must never receive a mainnet transaction: the chain has to say who it is.
  const reportedChainId = await publicClient.getChainId()
  if (reportedChainId !== chainId) {
    throw new Refusal(`The RPC answers eth_chainId ${reportedChainId}, not ${chainId}.`)
  }
  console.log(`${chain.name} (chain ${chainId})`)
  console.log(`  W3GPT Agent Hub:      ${hubAddress}`)
  console.log(`  identity registry:    ${deployment.identityRegistry}`)
  console.log(`  reputation registry:  ${deployment.reputationRegistry}`)

  const [proxy, identity, reputation, deployed] = await Promise.all([
    hasCode(CREATE2_DEPLOYER),
    hasCode(deployment.identityRegistry),
    hasCode(deployment.reputationRegistry),
    hasCode(hubAddress),
  ])
  if (!(proxy && identity)) {
    const missing = [
      proxy ? "" : "the deterministic deployment proxy",
      identity ? "" : "the ERC-8004 Identity Registry",
    ]
    throw new Refusal(`Missing on this chain: ${missing.filter(Boolean).join(" and ")}.`)
  }
  if (!reputation) {
    console.log("  note: no code at the Reputation Registry. Ratings will be kept in the hub only.")
  }

  if (deployed) {
    console.log("\nThe hub is already deployed.")
  } else if (values.verify) {
    throw new Refusal("The hub is not deployed yet, so there is nothing to verify.")
  } else {
    const account = getSender()
    const data = getHubDeploymentCalldata(artifact, deployment)
    const [balance, gas, gasPrice] = await Promise.all([
      publicClient.getBalance({ address: account.address }),
      publicClient.estimateGas({ account: account.address, data, to: CREATE2_DEPLOYER }),
      publicClient.getGasPrice(),
    ])
    const { symbol } = chain.nativeCurrency
    console.log(`\n  sender:          ${account.address}`)
    console.log(`  balance:         ${formatEther(balance)} ${symbol}`)
    console.log(`  estimated cost:  ${formatEther(gas * gasPrice)} ${symbol} (${gas} gas)`)
    if (!values.send) {
      console.log("\nDry run: nothing was sent. Add --send to deploy.")
      return
    }
    if (balance < gas * gasPrice) {
      throw new Refusal("The sender cannot pay for the deployment.")
    }

    const walletClient = createWalletClient({ account, chain, transport })
    const hash = await walletClient.sendTransaction({ data, gas: (gas * 12n) / 10n, to: CREATE2_DEPLOYER })
    console.log(`\n  transaction:     ${hash}`)
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") {
      throw new Refusal("The transaction reverted: the hub was not created.")
    }
    if (!(await waitForCode(hubAddress))) {
      throw new Refusal(
        `The transaction succeeded, but the RPC shows no code at ${hubAddress} yet. Do not send it again: run this with --verify (and without --send) in a minute, which checks the address and verifies it.`
      )
    }
    console.log("  deployed.")
  }

  const [version, identityRegistry] = await Promise.all([
    publicClient.readContract({ abi: agentHubAbi, address: hubAddress, functionName: "VERSION" }),
    publicClient.readContract({ abi: agentHubAbi, address: hubAddress, functionName: "identityRegistry" }),
  ])
  console.log(`  version ${version}, identity registry ${identityRegistry}`)

  if (values.send || values.verify) {
    await verify().catch((error) => console.log(`  verification request failed: ${error}`))
    printManualVerification()
  }
}

await main().catch(exitOnRefusal)
