import type { Agent } from "@/lib/types"

// Validation for agents created on the Metis platform. Anyone with a wallet can
// submit one, and what they type is shown on public pages and becomes a system
// prompt, so every field is bounded and stripped of control characters.

export const AGENT_INPUT_LIMITS = {
  creatorMax: 40,
  descriptionMax: 280,
  imageUrlMax: 500,
  instructionsMax: 8000,
  instructionsMin: 20,
  nameMax: 60,
  nameMin: 2,
} as const

export const DEFAULT_AGENT_IMAGE = "/assets/agent-factory.png"

export type NewAgentInput = Pick<Agent, "description" | "imageUrl" | "instructions" | "name"> & {
  /** The creator's display name, when they gave one. */
  creator?: string
}

type Parsed<T> = { ok: true; value: T } | { error: string; ok: false }

const CONTROL_CHARACTERS_REGEX = /\p{Cc}+/gu
// Instructions keep their line breaks and tabs; every other control character goes.
const CONTROL_EXCEPT_LAYOUT_REGEX = /[^\P{Cc}\n\t]+/gu
const WHITESPACE_RUN_REGEX = /\s+/gu

const singleLine = (value: unknown): string =>
  typeof value === "string"
    ? value.replace(CONTROL_CHARACTERS_REGEX, " ").replace(WHITESPACE_RUN_REGEX, " ").trim()
    : ""

const multiLine = (value: unknown): string =>
  typeof value === "string" ? value.replaceAll("\r\n", "\n").replace(CONTROL_EXCEPT_LAYOUT_REGEX, "").trim() : ""

/** An https URL, or the default picture when none was given. Null when it is not acceptable. */
const parseImageUrl = (value: unknown): string | null => {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_AGENT_IMAGE
  }
  if (typeof value !== "string" || value.length > AGENT_INPUT_LIMITS.imageUrlMax) {
    return null
  }
  try {
    const url = new URL(value.trim())
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null
  } catch {
    return null
  }
}

export const parseNewAgentInput = (body: unknown): Parsed<NewAgentInput> => {
  const fields = (body && typeof body === "object" ? body : {}) as Record<string, unknown>
  const name = singleLine(fields.name)
  const description = singleLine(fields.description)
  const instructions = multiLine(fields.instructions)
  const creator = singleLine(fields.creator)
  const imageUrl = parseImageUrl(fields.imageUrl)
  const limits = AGENT_INPUT_LIMITS

  if (name.length < limits.nameMin || name.length > limits.nameMax) {
    return { error: `name must be ${limits.nameMin} to ${limits.nameMax} characters`, ok: false }
  }
  if (!description || description.length > limits.descriptionMax) {
    return { error: `description is required, at most ${limits.descriptionMax} characters`, ok: false }
  }
  if (instructions.length < limits.instructionsMin || instructions.length > limits.instructionsMax) {
    return {
      error: `instructions must be ${limits.instructionsMin} to ${limits.instructionsMax} characters`,
      ok: false,
    }
  }
  if (creator.length > limits.creatorMax) {
    return { error: `creator must be at most ${limits.creatorMax} characters`, ok: false }
  }
  if (!imageUrl) {
    return { error: "imageUrl must be an https URL", ok: false }
  }
  return { ok: true, value: { ...(creator ? { creator } : {}), description, imageUrl, instructions, name } }
}
