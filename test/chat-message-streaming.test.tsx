import { expect, test } from "bun:test"
import type { ComponentProps, ReactNode } from "react"
import { isValidElement } from "react"
import { ChatMessage } from "@/components/chat/chat-message"
import { MemoizedReactMarkdown } from "@/components/markdown"

type MarkdownProps = ComponentProps<typeof MemoizedReactMarkdown>

const findMarkdown = (node: ReactNode): MarkdownProps | undefined => {
  for (const child of [node].flat(Number.POSITIVE_INFINITY)) {
    if (isValidElement<MarkdownProps>(child)) {
      const found = child.type === MemoizedReactMarkdown ? child.props : findMarkdown(child.props.children)
      if (found) {
        return found
      }
    }
  }
}

/** What the last reply of a chat hands to its markdown. */
const lastReply = (text: string, isStreaming: boolean) => {
  const message = { id: "a1", parts: [{ text, type: "text" as const }], role: "assistant" as const }
  const markdown = findMarkdown(ChatMessage.type({ isLastMessage: true, isStreaming, message }))
  if (!markdown) {
    throw new Error("The reply has no markdown")
  }
  return markdown
}

const CODE = "```solidity\ncontract Counter {}\n```"

test("a reply that grows keeps its code blocks instead of building them again", () => {
  expect(lastReply(`${CODE}\n\nDone`, true).components).toBe(lastReply(CODE, true).components)
})

// The deploy button of a code block is off while its reply streams. The text is complete before
// the reply is, so the end of the reply has to reach the code blocks without a change of the text.
test("the end of a reply reaches its code blocks when the text stays the same", () => {
  const isSame: (before: MarkdownProps, after: MarkdownProps) => boolean = Reflect.get(MemoizedReactMarkdown, "compare")
  expect(isSame(lastReply(CODE, true), lastReply(CODE, true))).toBe(true)
  expect(isSame(lastReply(CODE, true), lastReply(CODE, false))).toBe(false)
})
