import type { OpenAIResponsesProviderOptions } from "@ai-sdk/openai"
import { openai } from "@ai-sdk/openai"
import type { UIMessage } from "ai"
import { convertToModelMessages, generateText, isStepCount, streamText, wrapLanguageModel } from "ai"
import { AI_REASONING_EFFORT, getAiModel } from "@/lib/ai-model"
import { AGENT_DEPLOY_CHAINS, DEFAULT_AGENT, DEFAULT_COMPILER_VERSION, DEFAULT_TOOL_NAMES } from "@/lib/constants"
import { getAgentById } from "@/lib/data/agents"
import { modelQuotaMiddleware } from "@/lib/model-quota"
import { POST_SEND_BUDGET_MS } from "@/lib/solidity/deploy-deadline"
import { getTools } from "@/lib/tools"

type AgentChatParams = {
  agentId: string
  messages: UIMessage[]
  userId?: string
  /** `user:<id>` or `ip:<addr>`; meters the server wallet's deployments. */
  callerId?: string
}

const providerOptions = {
  openai: {
    reasoningEffort: AI_REASONING_EFFORT,
    reasoningSummary: "concise",
  } satisfies OpenAIResponsesProviderOptions,
}

const getAgentModel = () => wrapLanguageModel({ middleware: modelQuotaMiddleware, model: openai(getAiModel()) })

/**
 * How much history the model sees. Clients send the whole conversation every
 * turn, so without a window each request costs more than the last, with no
 * upper bound. Stored history is unaffected.
 */
export const MAX_MODEL_MESSAGES = 40

/**
 * The model's view of the conversation: the latest `MAX_MODEL_MESSAGES`
 * messages, without system messages. The system prompt is built on the server
 * from the agent, but history comes from the client, and the stored-chat types
 * still admit legacy `system` messages. AI SDK 7 rejects a system message in
 * `messages` (the whole turn fails), and letting one through would let a client
 * rewrite the agent's instructions.
 */
export const toModelWindow = (messages: UIMessage[]): UIMessage[] => {
  const conversation = messages.filter((message) => message.role !== "system")
  return conversation.length > MAX_MODEL_MESSAGES ? conversation.slice(-MAX_MODEL_MESSAGES) : conversation
}

/**
 * A turn's time limit. The chat and skill routes have 300s (`maxDuration`);
 * without a limit of our own, a slow tool ran until the platform killed the
 * function, so the reply was cut off, nothing was stored, and the client kept a
 * tool call with no result. Ending the turn here leaves time to store it.
 */
export const TURN_TIMEOUT_MS = 270_000

/** True for the error `generateText` throws when a turn hits `TURN_TIMEOUT_MS`. */
export const isTurnTimeoutError = (error: unknown): boolean => error instanceof Error && error.name === "TimeoutError"

/** Latest time in a turn that `deployContract` may still send a transaction. */
export const DEPLOY_SEND_BY_MS = TURN_TIMEOUT_MS - POST_SEND_BUDGET_MS

/**
 * Converts the model window to model messages. A turn that was cut off (a
 * timeout, a closed tab) can leave a tool call with no result in the client's
 * history; the provider rejects that, which used to fail every later turn of
 * the chat. Those calls are dropped from what the model sees.
 */
export const toModelMessages = (messages: UIMessage[]) =>
  convertToModelMessages(toModelWindow(messages), { ignoreIncompleteToolCalls: true })

const availableChainsText = AGENT_DEPLOY_CHAINS.map((chain) => `${chain.name} (chainId: ${chain.id})`).join(", ")

/**
 * Where a turn is served. The browser chat has a wallet deploy button on every
 * Solidity code block; the skill API has only the server wallet.
 */
export type AgentSurface = "web" | "skill"

const METIS_EVM_NOTE =
  "Metis Andromeda (chainId 1088, a mainnet where gas is paid in METIS) and Metis Sepolia (chainId 59902) run a pre-Cancun EVM. Contracts for them are compiled for the shanghai EVM, and unversioned OpenZeppelin imports resolve to 5.4.0, the last release that compiles for it. Do not use transient storage, blob opcodes or OpenZeppelin 5.5 and later on these chains."

const METIS_DEPLOY_NOTES: Record<AgentSurface, string> = {
  skill:
    "On Metis Andromeda, deployContract sends the deployment from the Web3GPT server wallet. Write constructors that take the owner or recipient as an argument (for example `address initialOwner`) instead of using msg.sender, and ask the caller which address that should be.",
  web: "On Metis Andromeda, prefer that the user deploys from their own wallet with the Deploy Contract button on the code block: their wallet owns the contract, and the launch is recorded on-chain in the W3GPT Agent Hub for them and for this agent. Write constructors that take the owner or recipient as an argument (for example `address initialOwner`) instead of using msg.sender, so the launch takes a single transaction. Call deployContract for Metis Andromeda only when the user explicitly asks you to deploy it for them.",
}

export const buildAgentSystemPrompt = (
  instructions: string,
  surface: AgentSurface = "web"
): string => `${instructions || DEFAULT_AGENT.instructions}

Current Settings:
- Compiler Version: ${DEFAULT_COMPILER_VERSION}
- Available Chains: ${availableChainsText}

Chain notes:
- ${METIS_EVM_NOTE}
- ${METIS_DEPLOY_NOTES[surface]}`

const getAgentRuntime = async ({
  agentId,
  userId,
  callerId,
  surface,
}: Omit<AgentChatParams, "messages"> & { surface: AgentSurface }) => {
  const deploySendBy = Date.now() + DEPLOY_SEND_BY_MS
  const agent = await getAgentById(agentId)
  // KV-stored agents are untyped at runtime and older records lack toolNames.
  // biome-ignore lint/suspicious/noUnnecessaryConditions: runtime data can be missing the field
  const tools = getTools(agent.toolNames ?? DEFAULT_TOOL_NAMES, { callerId, deploySendBy, userId })

  return {
    agent,
    systemPrompt: buildAgentSystemPrompt(agent.instructions || DEFAULT_AGENT.instructions, surface),
    tools,
  }
}

/** One complete reply, for the skill API (other agents, no browser wallet). */
export const generateAgentReply = async ({ agentId, messages, userId, callerId }: AgentChatParams) => {
  const { agent, tools, systemPrompt } = await getAgentRuntime({ agentId, callerId, surface: "skill", userId })

  const result = await generateText({
    instructions: systemPrompt,
    messages: await toModelMessages(messages),
    model: getAgentModel(),
    providerOptions,
    stopWhen: isStepCount(5),
    timeout: { totalMs: TURN_TIMEOUT_MS },
    tools,
  })

  return { agent, result, tools }
}

/** A streamed reply, for the browser chat. */
export const streamAgentReply = async ({ agentId, messages, userId, callerId }: AgentChatParams) => {
  const { agent, tools, systemPrompt } = await getAgentRuntime({ agentId, callerId, surface: "web", userId })

  const result = streamText({
    instructions: systemPrompt,
    messages: await toModelMessages(messages),
    model: getAgentModel(),
    providerOptions,
    stopWhen: isStepCount(5),
    timeout: { totalMs: TURN_TIMEOUT_MS },
    tools,
  })

  return { agent, result, tools }
}
