import "server-only"
import type { Address, Hash } from "viem"
import { getAddress, isAddress, zeroAddress } from "viem"
import type { Metadata, Principal } from "@/lib/connect/artifacts"
import { findBuild, initCode, requirePassed, sha256 } from "@/lib/connect/artifacts"
import type { Quote } from "@/lib/connect/chain"
import {
  agentCostCap,
  checkWalletRequest,
  estimate,
  estimationEnabled,
  evidence,
  network,
  prepareSend,
  prepareWalletSend,
  QuoteChanged,
  signingEnabled,
  walletEnabled,
} from "@/lib/connect/chain"
import type { Submission, Verification } from "@/lib/connect/explorer"
import { submit, verificationStatus } from "@/lib/connect/explorer"
import type { Grant } from "@/lib/connect/oauth"
import { activeGrant } from "@/lib/connect/oauth"
import { prepareRead } from "@/lib/connect/read-deployment"
import type { PreviewInput, ReadDeploymentInput } from "@/lib/connect/schema"
import { sourcifyStatus, submitSourcify } from "@/lib/connect/sourcify"
import { ConnectError, DAY, limit, origin, put, random, read } from "@/lib/connect/storage"
import { checkDeployAllowance, getCallerId } from "@/lib/deploy-limits"
import { agentSepolia, agentSponsorAddress, reserveAgentNonce } from "@/lib/solidity/agent-deployer"

type Plan = Principal & {
  ownWallet?: true
  sponsor?: "w3gpt"
  grantId: string
  deploymentId: string
  metadata: Metadata
  testId: string
  testsPassed: number
  quote: Quote
  expiresAt: number
}
export type Action = "deploy" | "verify"
type Challenge = { action: Action; digest: string; expiresAt: number }
const reviewWindow = 5 * 60 * 1000
const job = (owner: string, id: string) => `job:${owner}:${id}`
const event = (plan: Plan, name: string) => `${job(plan.owner, plan.deploymentId)}:${name}`
const digestOf = (plan: Plan) => sha256(JSON.stringify(plan))
const reviewURL = (plan: Plan, action: Action) => `${origin()}/connect?${action}=${plan.deploymentId}`
type Publisher = "etherscan" | "sourcify"
type Publication = { grantId: string; hash: Hash; blockHash: Hash; provider?: Publisher }
function publisher(): Publisher | null {
  if (process.env.VERCEL_ENV === "preview") {
    return null
  }
  if (process.env.W3GPT_CONNECT_VERIFY === "sourcify") {
    return "sourcify"
  }
  return process.env.W3GPT_CONNECT_VERIFY === "etherscan" && process.env.ETHERSCAN_API_KEY ? "etherscan" : null
}
// Records created before provider selection were reviewed for Etherscan.
const providerFor = (request: Publication) => request.provider ?? "etherscan"

export function features() {
  const agent = agentSponsorAddress()
  return {
    ...(agent ? { agentSponsor: { account: agent, chainId: agentSepolia, maxCostWei: String(agentCostCap) } } : {}),
    walletDeploymentEnabled: walletEnabled(),
    codeCheckEnabled: process.env.VERCEL_ENV !== "preview",
    deploymentReadEnabled: process.env.VERCEL_ENV !== "preview",
    estimationEnabled: estimationEnabled(),
    deploymentEnabled: signingEnabled(),
    verificationEnabled: Boolean(publisher()),
    verificationProvider: publisher(),
  }
}

async function loadPlan(owner: string, id: string, clientId?: string) {
  const plan = await read<Plan>(job(owner, id))
  if (!plan || plan.owner !== owner || plan.deploymentId !== id || (clientId && plan.clientId !== clientId)) {
    throw new ConnectError("NOT_FOUND")
  }
  return plan
}

function publicPlan(plan: Plan) {
  return {
    deploymentId: plan.deploymentId,
    statusUrl: `${origin()}/connect?status=${plan.deploymentId}`,
    signer: plan.ownWallet ? "wallet" : "sponsored",
    ...(plan.sponsor ? { sponsor: plan.sponsor } : {}),
    artifact: plan.metadata,
    quote: plan.quote,
    expiresAt: plan.expiresAt,
    testsPassed: plan.testsPassed,
    testId: plan.testId,
    digest: digestOf(plan),
    network: network(plan.metadata.chainId),
  }
}
async function preview(plan: Plan, grant: Grant, input: PreviewInput) {
  if (
    plan.grantId !== grant.id ||
    plan.sponsor !== input.sponsor ||
    Boolean(plan.ownWallet) !== Boolean(input.walletAddress) ||
    (input.walletAddress && input.walletAddress.toLowerCase() !== plan.quote.account.toLowerCase()) ||
    input.artifactId !== plan.metadata.artifactId ||
    input.testId !== plan.testId ||
    input.chainId !== plan.metadata.chainId
  ) {
    throw new ConnectError("REQUEST_CONFLICT")
  }
  const decision = await read<string>(event(plan, "deploy"))
  if (decision || plan.expiresAt <= Date.now()) {
    return deploymentStatus(grant, plan.deploymentId)
  }
  return { ...publicPlan(plan), status: "awaiting_approval", approvalUrl: reviewURL(plan, "deploy") }
}

export async function prepareDeployment(grant: Grant, input: PreviewInput) {
  if (!grant.scope.includes("contracts.deploy")) {
    throw new ConnectError("FORBIDDEN")
  }
  if (input.sponsor && input.walletAddress) {
    throw new ConnectError("INVALID_REQUEST")
  }
  if (input.sponsor && input.chainId !== agentSepolia) {
    throw new ConnectError("WRONG_CHAIN")
  }
  if (input.walletAddress && (!isAddress(input.walletAddress) || input.walletAddress === zeroAddress)) {
    throw new ConnectError("INVALID_REQUEST")
  }
  const key = job(grant.owner, input.requestId)
  const prior = await read<Plan>(key)
  if (prior) {
    return preview(prior, grant, input)
  }
  const artifact = await findBuild(grant, input.artifactId)
  const { metadata } = artifact
  if (metadata.chainId !== input.chainId) {
    throw new ConnectError("WRONG_CHAIN")
  }
  if (metadata.hasImmutables) {
    throw new ConnectError("UNSUPPORTED_ARTIFACT")
  }
  const testsPassed = await requirePassed(grant, input.artifactId, input.testId)
  await limit("estimate", grant.owner, 10)
  const wallet = input.walletAddress ? getAddress(input.walletAddress) : undefined
  const quote = await estimate(input.chainId, initCode(artifact.build), wallet, input.sponsor)
  if (quote.chainId !== metadata.chainId || quote.dataHash !== metadata.initCodeHash) {
    throw new ConnectError("STALE_PLAN")
  }
  const plan: Plan = {
    ...(wallet ? { ownWallet: true as const } : {}),
    ...(input.sponsor ? { sponsor: input.sponsor } : {}),
    owner: grant.owner,
    grantId: grant.id,
    clientId: grant.clientId,
    deploymentId: input.requestId,
    metadata,
    testsPassed,
    testId: input.testId,
    quote,
    expiresAt: Math.min(Date.now() + reviewWindow, artifact.expiresAt, grant.expiresAt),
  }
  const saved = await put(key, plan, DAY)
  return preview(saved ? plan : await loadPlan(grant.owner, input.requestId), grant, input)
}

async function confirmed(plan: Plan) {
  const hash = await read<Hash>(event(plan, "hash"))
  if (!hash) {
    throw new ConnectError("NOT_CONFIRMED")
  }
  const receipt = await evidence(plan.quote, plan.metadata, hash)
  if (receipt.status !== "confirmed") {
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
  const plan = await loadPlan(grant.owner, input.deploymentId, grant.clientId)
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

export async function requestVerification(grant: Grant, id: string) {
  if (!grant.scope.includes("contracts.verify")) {
    throw new ConnectError("FORBIDDEN")
  }
  const plan = await loadPlan(grant.owner, id, grant.clientId)
  const provider = publisher()
  if (!provider) {
    throw new ConnectError("VERIFY_DISABLED")
  }
  if (await read(event(plan, "verify"))) {
    return deploymentStatus(grant, id)
  }
  const { receipt, hash } = await confirmed(plan)
  await findBuild(grant, plan.metadata.artifactId)
  // Bind the separate publication consent to a confirmed chain observation.
  const key = event(plan, "publication")
  const request: Publication = { grantId: grant.id, hash, blockHash: receipt.blockHash, provider }
  const created = await put(key, request, DAY)
  if (!created) {
    const prior = await read<typeof request>(key)
    if (
      prior?.hash !== hash ||
      prior.grantId !== grant.id ||
      prior.blockHash !== receipt.blockHash ||
      providerFor(prior) !== provider
    ) {
      throw new ConnectError("STALE_PLAN")
    }
  }
  return {
    deploymentId: id,
    statusUrl: `${origin()}/connect?status=${id}`,
    status: "confirmed",
    transactionHash: hash,
    address: receipt.address,
    verification: "awaiting_approval",
    verificationProvider: provider,
    approvalUrl: reviewURL(plan, "verify"),
  }
}

async function verification(
  plan: Plan,
  address: Address,
  publication: Publication | null,
  hash: Hash,
  blockHash: Hash
): Promise<Verification> {
  const decision = await read<string>(event(plan, "verify"))
  if (!decision) {
    return publication ? "awaiting_approval" : "unrequested"
  }
  if (decision === "declined") {
    return "declined"
  }
  if (!publication || publication.hash !== hash || publication.blockHash !== blockHash) {
    return "unknown"
  }
  const result = await read<Submission>(event(plan, "submission"))
  try {
    if (providerFor(publication) === "sourcify") {
      return await sourcifyStatus(
        result ?? { state: "unknown" },
        address,
        plan.metadata,
        hash,
        event(plan, "published")
      )
    }
    return await verificationStatus(result ?? { state: "unknown" }, address, plan.metadata)
  } catch {
    return "unknown"
  }
}

export async function deploymentStatus(principal: Principal, id: string) {
  return statusForPlan(await loadPlan(principal.owner, id, principal.clientId))
}

// An authenticated human can recover a receipt after the client is closed or
// revoked. No approval challenge is issued, and this path can only read status.
export async function statusForOwner(owner: string, id: string) {
  await limit("receipt", owner, 60)
  return statusForPlan(await loadPlan(owner, id))
}

const quoteChanges = {
  nonce_changed: "The sponsor’s transaction nonce changed.",
  gas_limit_exceeded: "The new gas estimate exceeds the reviewed gas limit.",
  fee_cap_exceeded: "The new network fee estimate exceeds the reviewed fee cap.",
} satisfies Record<QuoteChanged["reason"], string>

function isQuoteChange(decision: string | null): decision is QuoteChanged["reason"] {
  return decision !== null && Object.hasOwn(quoteChanges, decision)
}

async function statusForPlan(plan: Plan) {
  const info = publicPlan(plan)
  const txHash = await read<Hash>(event(plan, "hash"))
  if (!txHash) {
    const decision = await read<string>(event(plan, "deploy"))
    if (decision === "declined") {
      return { ...info, status: "declined" }
    }
    if (plan.sponsor && isQuoteChange(decision)) {
      return {
        ...info,
        status: "expired",
        expiryReason: decision,
        retryable: false,
        message: `${quoteChanges[decision]} Nothing was signed or sent for this request. Ask your assistant for a fresh estimate with a new request ID and review it separately.`,
      }
    }
    if (plan.ownWallet && decision?.startsWith("wallet:") && !(await read(event(plan, "broadcast")))) {
      const expired = plan.expiresAt <= Date.now() || !(await activeGrant(plan.grantId))
      return { ...info, status: expired ? "expired" : "awaiting_signature", retryable: false }
    }
    if (decision) {
      return { ...info, status: "unknown", retryable: false }
    }
    if (plan.expiresAt <= Date.now() || !(await activeGrant(plan.grantId))) {
      return { ...info, status: "expired" }
    }
    return { ...info, status: "awaiting_approval", approvalUrl: reviewURL(plan, "deploy") }
  }
  const tx = { ...info, transactionHash: txHash, transactionUrl: `${info.network.explorer}/tx/${txHash}` }
  const receipt = await evidence(plan.quote, plan.metadata, txHash).catch(() => null)
  if (!receipt) {
    return { ...tx, status: "unknown", retryable: false }
  }
  if (receipt.status !== "confirmed") {
    if (receipt.status === "pending" && !(await read(event(plan, "sent")))) {
      return { ...tx, status: "unknown", retryable: false }
    }
    return { ...tx, status: receipt.status }
  }
  const publication = await read<Publication>(event(plan, "publication"))
  const provider = publication ? providerFor(publication) : null
  const check = await verification(plan, receipt.address, publication, txHash, receipt.blockHash)
  const explorerUrl = `${info.network.explorer}/address/${receipt.address}`
  return {
    ...tx,
    ...receipt,
    explorerUrl,
    verification: check,
    verificationProvider: provider,
    ...(check === "awaiting_approval" ? { approvalUrl: reviewURL(plan, "verify") } : {}),
    ...(check === "verified"
      ? {
          sourceUrl:
            provider === "sourcify"
              ? `https://repo.sourcify.dev/${plan.metadata.chainId}/${receipt.address}`
              : `${explorerUrl}#code`,
          verificationMeaning: "Published source and deployed bytecode matched. Security was not audited.",
        }
      : {}),
  }
}

async function requireGrant(plan: Plan, action: Action) {
  const publication = action === "verify" ? await read<Publication>(event(plan, "publication")) : null
  if (action === "verify" && !publication) {
    throw new ConnectError("NOT_CONFIRMED")
  }
  const grant = await activeGrant(publication?.grantId ?? plan.grantId)
  const scope = action === "verify" ? "contracts.verify" : "contracts.deploy"
  if (!grant || grant.owner !== plan.owner || grant.clientId !== plan.clientId || !grant.scope.includes(scope)) {
    throw new ConnectError("FORBIDDEN")
  }
  if (action === "deploy" && Date.now() >= plan.expiresAt) {
    throw new ConnectError("STALE_PLAN")
  }
  return publication
}

export async function review(owner: string, id: string, action: Action) {
  await limit("review", owner, 30)
  const plan = await loadPlan(owner, id)
  if (await read(event(plan, action))) {
    throw new ConnectError("ALREADY_USED")
  }
  const publication = await requireGrant(plan, action)
  if (action === "deploy") {
    await requirePassed(plan, plan.metadata.artifactId, plan.testId)
  }
  const artifact = await findBuild(plan, plan.metadata.artifactId)
  const expiresAt = Math.min(artifact.expiresAt, action === "deploy" ? plan.expiresAt : Date.now() + reviewWindow)
  const challenge = random()
  const ticket: Challenge = { action, digest: digestOf(plan), expiresAt }
  await put(event(plan, `review:${challenge}`), ticket, 300)
  return {
    ...publicPlan(plan),
    ...ticket,
    challenge,
    transactionHash: publication?.hash,
    verificationProvider: publication ? providerFor(publication) : null,
    enabled: action === "deploy" ? canSend(plan) : Boolean(publication && providerFor(publication) === publisher()),
  }
}

async function claim(plan: Plan, action: Action, choice: "approved" | "declined" | QuoteChanged["reason"]) {
  if (!(await put(event(plan, action), choice, DAY))) {
    throw new ConnectError("ALREADY_USED")
  }
}

function assertFresh(ticket: Challenge) {
  if (ticket.expiresAt <= Date.now()) {
    throw new ConnectError("STALE_PLAN")
  }
}

// Keep signing out of the MCP surface. The caller is the authenticated,
// same-origin browser handler. Persist a one-use decision AND reserve the
// account's nonce before signing. Persist the computed tx hash before sending.
// Nothing after a claim can release it or trigger an automatic re-send.
async function send(plan: Plan, ticket: Challenge) {
  if (plan.ownWallet) {
    throw new ConnectError("STALE_PLAN")
  }
  const { quote, metadata } = plan
  const { build } = await findBuild(plan, metadata.artifactId)
  await requirePassed(plan, metadata.artifactId, plan.testId)
  const sign = await prepareSend(quote, initCode(build), plan.sponsor).catch(async (error: unknown) => {
    if (!(plan.sponsor && error instanceof QuoteChanged)) {
      throw error
    }
    // Compete for the exact same one-use decision as approval and decline.
    // Only the winner can report a closed quote. A concurrent send wins or
    // loses this claim before it can reserve a nonce or produce a signature.
    await claim(plan, "deploy", error.reason)
    return null
  })
  if (!sign) {
    return
  }
  await limit("deploy", plan.owner, 3, 3600)
  await limit("deploy", "shared", 25, DAY)
  if (plan.sponsor) {
    const allowance = await checkDeployAllowance({
      chainId: quote.chainId,
      callerId: getCallerId({ userId: plan.owner }),
    })
    if (!allowance.ok) {
      throw new ConnectError("RATE_LIMITED")
    }
  }
  await claim(plan, "deploy", "approved")
  const locked = await put(`nonce:${quote.chainId}:${quote.account}:${quote.nonce}`, digestOf(plan), DAY)
  if (!locked || (plan.sponsor && !(await reserveAgentNonce(quote.account, quote.nonce)))) {
    throw new ConnectError("ALREADY_USED")
  }
  await requireGrant(plan, "deploy")
  assertFresh(ticket)
  const { txHash, broadcast } = await sign()
  if (!(await put(event(plan, "hash"), txHash, DAY))) {
    throw new ConnectError("AMBIGUOUS")
  }
  await requireGrant(plan, "deploy")
  assertFresh(ticket)
  await broadcast().catch(ambiguous)
  await put(event(plan, "sent"), true, DAY)
}

function ambiguous(): never {
  throw new ConnectError("AMBIGUOUS")
}

async function publish(plan: Plan, ticket: Challenge) {
  const provider = publisher()
  if (!provider) {
    throw new ConnectError("VERIFY_DISABLED")
  }
  const artifact = await findBuild(plan, plan.metadata.artifactId)
  const { receipt, hash } = await confirmed(plan)
  await limit("publish", plan.owner, 6, 3600)
  const publication = await requireGrant(plan, "verify")
  if (publication?.hash !== hash || publication.blockHash !== receipt.blockHash) {
    throw new ConnectError("NOT_CONFIRMED")
  }
  if (providerFor(publication) !== provider) {
    throw new ConnectError("STALE_PLAN")
  }
  assertFresh(ticket)
  await claim(plan, "verify", "approved")
  await requireGrant(plan, "verify")
  assertFresh(ticket)
  if (publisher() !== provider) {
    throw new ConnectError("VERIFY_DISABLED")
  }
  const submission =
    provider === "sourcify" ? submitSourcify(artifact, receipt.address, hash) : submit(artifact, receipt.address)
  const result = await submission.catch(ambiguous)
  await put(event(plan, "submission"), result, DAY)
}

function canSend(plan: Plan) {
  if (plan.sponsor) {
    return plan.metadata.chainId === agentSepolia && plan.quote.account === agentSponsorAddress()
  }
  return plan.ownWallet ? walletEnabled() : signingEnabled()
}

// Only the owner browser can receive the exact init code. Consume the review
// before handing off to a signer. Neither status nor an OAuth client can read it.
async function beginWallet(plan: Plan, ticket: Challenge, challenge: string) {
  if (!plan.ownWallet) {
    throw new ConnectError("FORBIDDEN")
  }
  const { build } = await findBuild(plan, plan.metadata.artifactId)
  await requirePassed(plan, plan.metadata.artifactId, plan.testId)
  const data = initCode(build)
  await checkWalletRequest(plan.quote, data)
  await requireGrant(plan, "deploy")
  assertFresh(ticket)
  if (!(await put(event(plan, "deploy"), `wallet:${sha256(challenge)}`, DAY))) {
    throw new ConnectError("ALREADY_USED")
  }
  return { status: "awaiting_signature" as const, data }
}

export type SignedDecision = { deploymentId: string; challenge: string; digest: string; signedTransaction: string }

export async function broadcastWallet(owner: string, decision: SignedDecision) {
  const { deploymentId, challenge, digest, signedTransaction } = decision
  const plan = await loadPlan(owner, deploymentId)
  if (!(plan.ownWallet && walletEnabled())) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  if (await read(event(plan, "broadcast"))) {
    throw new ConnectError("ALREADY_USED")
  }
  const ticket = await read<Challenge>(event(plan, `review:${challenge}`))
  if (
    ticket?.action !== "deploy" ||
    ticket.digest !== digest ||
    digestOf(plan) !== digest ||
    (await read(event(plan, "deploy"))) !== `wallet:${sha256(challenge)}`
  ) {
    throw new ConnectError("STALE_PLAN")
  }
  await requireGrant(plan, "deploy")
  assertFresh(ticket)
  const { build } = await findBuild(plan, plan.metadata.artifactId)
  await requirePassed(plan, plan.metadata.artifactId, plan.testId)
  const { quote } = plan
  const { txHash, broadcast } = await prepareWalletSend(quote, initCode(build), signedTransaction)
  await limit("wallet-deploy", plan.owner, 3, 3600)
  await limit("wallet-deploy", "shared", 25, DAY)
  // Never lock an unrelated public account based on an unsigned preview.
  // Only a matching signature may reserve the account and nonce.
  if (!(await put(event(plan, "broadcast"), true, DAY))) {
    throw new ConnectError("ALREADY_USED")
  }
  if (!(await put(`nonce:${quote.chainId}:${quote.account}:${quote.nonce}`, digest, DAY))) {
    throw new ConnectError("ALREADY_USED")
  }
  if (!(await put(event(plan, "hash"), txHash, DAY))) {
    throw new ConnectError("AMBIGUOUS")
  }
  await requireGrant(plan, "deploy")
  assertFresh(ticket)
  if (!walletEnabled()) {
    throw new ConnectError("DEPLOY_DISABLED")
  }
  await broadcast().catch(ambiguous)
  await put(event(plan, "sent"), true, DAY)
  return deploymentStatus(plan, deploymentId)
}

export type Decision = {
  deploymentId: string
  action: Action
  challenge: string
  digest: string
  decision: "approve" | "decline"
  sourceSha256?: string
  constructorArgsSha256?: string
  dependencyHashes?: string[]
}
export async function decide(owner: string, decision: Decision) {
  const { deploymentId, action, challenge, digest } = decision
  const plan = await loadPlan(owner, deploymentId)
  const ticket = await read<Challenge>(event(plan, `review:${challenge}`))
  if (!ticket || ticket.action !== action || ticket.digest !== digest || digest !== digestOf(plan)) {
    throw new ConnectError("STALE_PLAN")
  }
  assertFresh(ticket)
  await requireGrant(plan, action)
  if (await read(event(plan, action))) {
    throw new ConnectError("ALREADY_USED")
  }
  if (decision.decision === "decline") {
    await claim(plan, action, "declined")
  } else {
    if (
      decision.sourceSha256 !== plan.metadata.sourceSha256 ||
      (decision.dependencyHashes?.length ?? 0) !== (plan.metadata.dependencies?.length ?? 0) ||
      plan.metadata.dependencies?.some((file, index) => decision.dependencyHashes?.[index] !== file.sha256) ||
      decision.constructorArgsSha256 !== plan.metadata.constructorArgsSha256
    ) {
      throw new ConnectError("STALE_PLAN")
    }
    if (action === "deploy") {
      if (plan.ownWallet) {
        return beginWallet(plan, ticket, challenge)
      }
      await send(plan, ticket)
    } else {
      await publish(plan, ticket)
    }
  }
  return deploymentStatus(plan, deploymentId)
}
