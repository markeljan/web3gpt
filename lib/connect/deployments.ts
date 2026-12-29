import "server-only"
import type { Address, Hash, Hex } from "viem"
import type { Expected, Principal } from "@/lib/connect/artifacts"
import { findBuild, initCode, requirePassed } from "@/lib/connect/artifacts"
import type { Quote } from "@/lib/connect/chain"
import { budgetOf, costInGwei, evidence, network, prepareCreation } from "@/lib/connect/chain"
import { deployLinksEnabled } from "@/lib/connect/deploy-link"
import type { Submission, Verification } from "@/lib/connect/explorer"
import { submit, verificationStatus } from "@/lib/connect/explorer"
import type { Grant } from "@/lib/connect/oauth"
import { activeGrant } from "@/lib/connect/oauth"
import { prepareRead } from "@/lib/connect/read-deployment"
import type { DeployInput, ReadDeploymentInput } from "@/lib/connect/schema"
import { sourcifyStatus, submitSourcify } from "@/lib/connect/sourcify"
import type { Spending } from "@/lib/connect/storage"
import { ConnectError, DAY, limit, put, read, refund, remove, replace, spend } from "@/lib/connect/storage"
import { checkDeployAllowance, getCallerId } from "@/lib/deploy-limits"
import { pause } from "@/lib/pause"
import { connectDeployer, reserveAgentNonce } from "@/lib/solidity/agent-deployer"

type Request = { clientId: string; artifactId: string; testId: string; chainId: number }
type Plan = Principal &
  Expected & {
    deploymentId: string
    testId: string
    /** Calls of the test run that checked a result. The others only had to succeed. */
    resultsChecked: number
    quote: Quote
    spending?: Spending
    createdAt?: number
  }
type Publisher = "etherscan" | "sourcify"
type Publication = Submission & { provider?: Publisher }

// A claim must outlive the function that holds it (maxDuration in app/mcp/route.ts), so
// that no other call can take over a request ID that is still being worked on.
const CLAIM_SECONDS = 120
// Assistants often give up on a tool call after a minute. Answer before that.
const ANSWER_WITHIN = 45_000
const RECEIPT_INTERVAL = 3000
const TURN_WITHIN = 20_000
const TURN_INTERVAL = 2000
const PUBLICATION_INTERVAL = 4000
const PUBLICATION_POLLS = 6
// Another call can be submitting the source at this moment, and after a lost answer only
// the publisher's own record says whether it arrived.
const undecided = new Set<Verification>(["pending", "unrequested", "unknown"])

const job = (owner: string, id: string) => `job:${owner}:${id}`
const claimOf = (owner: string, id: string) => `${job(owner, id)}:claim`
const event = (plan: Plan, name: string) => `${job(plan.owner, plan.deploymentId)}:${name}`

function publisher(): Publisher | null {
  if (process.env.VERCEL_ENV === "preview") {
    return null
  }
  if (process.env.W3GPT_CONNECT_VERIFY === "sourcify") {
    return "sourcify"
  }
  return process.env.W3GPT_CONNECT_VERIFY === "etherscan" && process.env.ETHERSCAN_API_KEY ? "etherscan" : null
}

export function features() {
  const deployer = connectDeployer()
  const provider = publisher()
  return {
    deploymentEnabled: Boolean(deployer),
    ...(deployer ? { deployer } : {}),
    verificationEnabled: Boolean(provider),
    verificationProvider: provider,
    deployLinkEnabled: deployLinksEnabled(),
    codeCheckEnabled: process.env.VERCEL_ENV !== "preview",
    deploymentReadEnabled: process.env.VERCEL_ENV !== "preview",
  }
}

const messages = {
  preparing: "W3GPT is preparing this deployment. Check deployment_status with the same ID in a few seconds.",
  not_sent: "Nothing was sent for this request. To deploy, call deploy_contract with a new requestId.",
  pending: "The transaction was sent. Check deployment_status with the same ID and do not deploy again.",
  unknown:
    "The network did not say whether it has this transaction. Check deployment_status with the same ID and do not deploy again.",
  dropped:
    "The network does not have this transaction, so nothing was deployed. To try again, call deploy_contract with a new requestId.",
  reverted: "The creation failed on the network, so there is no contract.",
  mismatch: "The network’s record does not match this build. Do not use this contract.",
} as const

const preparing = (deploymentId: string) => ({ deploymentId, status: "preparing", message: messages.preparing })

async function loadPlan({ owner, clientId }: Principal, id: string) {
  const plan = await read<Plan>(job(owner, id))
  if (!plan || plan.owner !== owner || plan.deploymentId !== id || plan.clientId !== clientId) {
    throw new ConnectError("NOT_FOUND")
  }
  return plan
}

const sameRequest = (a: Request, b: Request) =>
  a.clientId === b.clientId && a.artifactId === b.artifactId && a.testId === b.testId && a.chainId === b.chainId

/** The request an ID is already used for, with its plan once there is one, or null for a new ID. */
async function earlier(owner: string, id: string, request: Request) {
  const plan = await read<Plan>(job(owner, id))
  const known = plan
    ? {
        clientId: plan.clientId,
        artifactId: plan.metadata.artifactId,
        testId: plan.testId,
        chainId: plan.metadata.chainId,
      }
    : await read<Request>(claimOf(owner, id))
  if (known && !sameRequest(known, request)) {
    throw new ConnectError("REQUEST_CONFLICT")
  }
  return known && { plan }
}

type Creation = Awaited<ReturnType<typeof prepareCreation>>

// The web chat and everyone else's assistant deploy from the same account. Take the next
// nonce that nobody holds. Nothing is signed while waiting, so estimating again is safe,
// and a person who revokes the connection in the meantime still stops the deployment.
async function takeTurn({ id }: Grant, first: Creation, data: Hex, startedAt: number): Promise<Creation> {
  let creation = first
  /* eslint-disable no-await-in-loop -- each attempt needs the nonce that is next by then. */
  for (let attempts = TURN_WITHIN / TURN_INTERVAL; attempts > 0; attempts -= 1) {
    const { account, chainId, nonce } = creation.quote
    if (!(await activeGrant(id))) {
      throw new ConnectError("UNAUTHORIZED")
    }
    if (await reserveAgentNonce(chainId, account, nonce)) {
      return creation
    }
    if (Date.now() - startedAt > TURN_WITHIN) {
      break
    }
    await pause(TURN_INTERVAL)
    creation = await prepareCreation(chainId, data)
  }
  /* eslint-enable no-await-in-loop */
  throw new ConnectError("BUSY")
}

async function prepare(grant: Grant, { artifactId, chainId, testId }: DeployInput, startedAt: number) {
  const { metadata, build } = await findBuild(grant, artifactId)
  if (metadata.chainId !== chainId) {
    throw new ConnectError("WRONG_CHAIN")
  }
  const resultsChecked = await requirePassed(grant, artifactId, testId)
  const data = initCode(build)
  const creation = await prepareCreation(chainId, data)
  // Counted only now. An attempt that the network didn't answer or that costs too much
  // must not use up one of the person's deployments.
  const allowance = await checkDeployAllowance({ chainId, callerId: getCallerId({ userId: grant.owner }) })
  if (!allowance.ok) {
    throw new ConnectError("DEPLOY_LIMIT")
  }
  const spending = await spend(chainId, grant.owner, costInGwei(creation.quote.maxCostWei), budgetOf(chainId))
  const { quote, sign } = await takeTurn(grant, creation, data, startedAt).catch(async (error: unknown) => {
    await refund(spending)
    throw error
  })
  return { metadata, immutableReferences: build.immutableReferences, resultsChecked, quote, spending, sign }
}

/**
 * Deploys with W3GPT's wallet and waits for the network to confirm it. The request ID
 * makes it happen at most once: it is claimed before anything is prepared, the hash is
 * stored before the transaction is sent, and the transaction is sent exactly once. From
 * then on every answer is read from the chain.
 */
export async function deployContract(grant: Grant, input: DeployInput) {
  if (!grant.scope.includes("contracts.deploy")) {
    throw new ConnectError("FORBIDDEN")
  }
  const startedAt = Date.now()
  const { owner, clientId } = grant
  const { requestId, artifactId, testId, chainId } = input
  const request: Request = { clientId, artifactId, testId, chainId }
  const claim = claimOf(owner, requestId)
  const prior = await earlier(owner, requestId, request)
  if (prior || !(await put(claim, request, CLAIM_SECONDS))) {
    // Either this ID was used before, or the same call arrived twice at once.
    const plan = (prior ?? (await earlier(owner, requestId, request)))?.plan
    return plan ? settle(plan, startedAt) : preparing(requestId)
  }
  const prepared = await prepare(grant, input, startedAt).catch(async (error: unknown) => {
    // No nonce is reserved and nothing is signed yet, so the ID can be used again.
    await remove(claim)
    throw error
  })
  const { metadata, immutableReferences, resultsChecked, quote, spending, sign } = prepared
  const plan: Plan = {
    owner,
    clientId,
    deploymentId: requestId,
    metadata,
    ...(metadata.hasImmutables ? { immutableReferences } : {}),
    testId,
    resultsChecked,
    quote,
    spending,
    createdAt: Date.now(),
  }
  if (!(await put(job(owner, requestId), plan, DAY))) {
    throw new ConnectError("AMBIGUOUS")
  }
  const { txHash, broadcast } = await sign()
  if (!(await put(event(plan, "hash"), txHash, DAY))) {
    throw new ConnectError("AMBIGUOUS")
  }
  // Never send again, whatever the answer is. A failed answer can hide a sent transaction.
  await broadcast().then(
    () => put(event(plan, "sent"), true, DAY),
    () => undefined
  )
  return settle(plan, startedAt)
}

/** Reads the outcome until it is final, or until the assistant should get an answer. */
async function settle(plan: Plan, startedAt: number) {
  let result = await statusOf(plan)
  /* eslint-disable no-await-in-loop -- wait for the next block before reading again. */
  for (let polls = ANSWER_WITHIN / RECEIPT_INTERVAL; polls > 0; polls -= 1) {
    const open = result.status === "pending" || result.status === "unknown"
    if (!open || Date.now() - startedAt > ANSWER_WITHIN) {
      break
    }
    await pause(RECEIPT_INTERVAL)
    result = await statusOf(plan)
  }
  /* eslint-enable no-await-in-loop */
  return result
}

export async function deploymentStatus(principal: Principal, id: string) {
  const { owner, clientId } = principal
  if (!(await read(job(owner, id)))) {
    const claim = await read<Request>(claimOf(owner, id))
    if (claim?.clientId === clientId) {
      return preparing(id)
    }
  }
  return statusOf(await loadPlan(principal, id))
}

function summary({ deploymentId, metadata, quote, testId, resultsChecked }: Plan) {
  return {
    deploymentId,
    artifactId: metadata.artifactId,
    contractName: metadata.contractName,
    network: network(metadata.chainId),
    deployer: quote.account,
    quote,
    testId,
    resultsChecked,
  }
}

function sentAs(plan: Plan, hash: Hash) {
  const info = summary(plan)
  return { ...info, transactionHash: hash, transactionUrl: `${info.network.explorer}/tx/${hash}` }
}

// The budget counts the most a deployment can cost until the network says what it took.
async function countRealCost(plan: Plan, costWei: string) {
  const { spending } = plan
  const unused = spending ? spending.amount - costInGwei(costWei) : 0
  if (spending && unused > 0 && (await put(event(plan, "counted"), true, DAY))) {
    await refund(spending, unused)
  }
}

async function statusOf(plan: Plan) {
  const hash = await read<Hash>(event(plan, "hash"))
  if (!hash) {
    // The hash is stored before anything is sent. Without one, and with nobody
    // working on the request, this transaction can never reach the network.
    const claimed = await read(claimOf(plan.owner, plan.deploymentId))
    const status = claimed ? "preparing" : "not_sent"
    return { ...summary(plan), status, message: messages[status] }
  }
  const transaction = sentAs(plan, hash)
  const receipt = await evidence(plan, hash).catch(() => null)
  if (receipt?.costWei) {
    // Bookkeeping must never hide the outcome.
    await countRealCost(plan, receipt.costWei).catch(() => undefined)
  }
  if (receipt?.status === "confirmed") {
    return { ...transaction, ...receipt, ...(await published(plan, receipt.address, hash)) }
  }
  const sent = receipt?.status !== "pending" || (await read(event(plan, "sent")))
  const status = receipt && sent ? receipt.status : "unknown"
  return { ...transaction, status, message: messages[status] }
}

async function confirmed(plan: Plan) {
  const hash = await read<Hash>(event(plan, "hash"))
  const receipt = hash && (await evidence(plan, hash))
  if (receipt?.status !== "confirmed" || !hash) {
    throw new ConnectError("NOT_CONFIRMED")
  }
  return { receipt, hash }
}

export async function readDeployment(grant: Grant, input: ReadDeploymentInput) {
  if (!(grant.scope.includes("contracts.read") && grant.scope.includes("contracts.build"))) {
    throw new ConnectError("FORBIDDEN")
  }
  if (process.env.VERCEL_ENV === "preview") {
    throw new ConnectError("CODE_CHECK_DISABLED")
  }
  const plan = await loadPlan(grant, input.deploymentId)
  if (input.chainId !== plan.metadata.chainId) {
    throw new ConnectError("WRONG_CHAIN")
  }
  if (input.artifactId !== plan.metadata.artifactId) {
    throw new ConnectError("REQUEST_CONFLICT")
  }
  const { build } = await findBuild(grant, input.artifactId)
  const query = prepareRead(input, build)
  await limit("read-deployment", grant.owner, 20)
  const { receipt, hash } = await confirmed(plan)
  return query(receipt, hash, plan.metadata.runtimeBytecodeHash)
}

const submissionOf = (plan: Plan) => event(plan, "submission")

async function publicationState(
  plan: Plan,
  publication: Publication,
  address: Address,
  hash: Hash
): Promise<Verification> {
  const { provider = publisher() } = publication
  try {
    return provider === "sourcify"
      ? await sourcifyStatus(publication, address, plan, hash, event(plan, "published"))
      : await verificationStatus(publication, address, plan.metadata)
  } catch {
    return "unknown"
  }
}

/** Whether the source of a confirmed deployment is public and matches. Always asks the publisher. */
async function published(plan: Plan, address: Address, hash: Hash) {
  const { chainId } = plan.metadata
  const explorerUrl = `${network(chainId).explorer}/address/${address}`
  const publication = await read<Publication>(submissionOf(plan))
  const verification = publication ? await publicationState(plan, publication, address, hash) : "unrequested"
  if (!publication) {
    return { explorerUrl, verification }
  }
  const { provider = publisher() } = publication
  const sourceUrl = provider === "sourcify" ? `https://repo.sourcify.dev/${chainId}/${address}` : `${explorerUrl}#code`
  return {
    explorerUrl,
    verification,
    verificationProvider: provider,
    ...(verification === "verified"
      ? {
          sourceUrl,
          verificationMeaning: "Published source and deployed bytecode matched. Security was not audited.",
        }
      : {}),
  }
}

/** Submits the source, unless a submission is still open or has succeeded. */
async function publish(grant: Grant, plan: Plan, provider: Publisher, address: Address, hash: Hash) {
  const key = submissionOf(plan)
  const before = await read<Publication>(key)
  if (before) {
    const state = await publicationState(plan, before, address, hash)
    if (state !== "failed" && (state !== "unknown" || before.state === "submitted")) {
      return
    }
  }
  const artifact = await findBuild(grant, plan.metadata.artifactId)
  if (!(await put(`${key}:lock`, true, 60))) {
    return
  }
  try {
    await limit("publish", grant.owner, 10, 3600)
    // From here on the source can be public, even if the answer gets lost. Say so before.
    await replace(key, { state: "unknown", provider } satisfies Publication, DAY)
    const result = await (provider === "sourcify" ? submitSourcify(artifact, address, hash) : submit(artifact, address))
    await replace(key, { ...result, provider } satisfies Publication, DAY)
  } finally {
    await remove(`${key}:lock`)
  }
}

/** Makes the source of a confirmed deployment public, then waits a little for the match. */
export async function verifyContract(grant: Grant, id: string) {
  if (!grant.scope.includes("contracts.verify")) {
    throw new ConnectError("FORBIDDEN")
  }
  const startedAt = Date.now()
  const plan = await loadPlan(grant, id)
  const provider = publisher()
  if (!provider) {
    throw new ConnectError("VERIFY_DISABLED")
  }
  const { receipt, hash } = await confirmed(plan)
  await publish(grant, plan, provider, receipt.address, hash)
  let result = await published(plan, receipt.address, hash)
  /* eslint-disable no-await-in-loop -- the publisher needs some seconds to compile the source. */
  for (let polls = PUBLICATION_POLLS; polls > 0; polls -= 1) {
    if (!undecided.has(result.verification) || Date.now() - startedAt > ANSWER_WITHIN) {
      break
    }
    await pause(PUBLICATION_INTERVAL)
    result = await published(plan, receipt.address, hash)
  }
  /* eslint-enable no-await-in-loop */
  return { ...sentAs(plan, hash), ...receipt, ...result }
}
