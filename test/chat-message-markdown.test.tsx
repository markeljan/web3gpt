import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatMessage } from "@/components/chat/chat-message"
import { TooltipProvider } from "@/components/ui/tooltip"

const render = (text: string) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <ChatMessage message={{ id: "a1", parts: [{ text, type: "text" }], role: "assistant" }} />
    </TooltipProvider>
  )

// remark-math used to read the text between two dollar signs as a formula, and with
// nothing here to draw formulas it came out as a code box.
test("two dollar amounts in one sentence stay text", () => {
  const html = render("It costs $5 to deploy and $10 to verify.")
  expect(html).toContain(">It costs $5 to deploy and $10 to verify.</p>")
  expect(html).not.toContain("<code")
})

test("tables, task lists and code still render", () => {
  const html = render("| Step | Price |\n| --- | --- |\n| Deploy | $5 |\n\n- [x] listed\n\nCall `count()`.")
  expect(html).toContain("<td>$5</td>")
  expect(html).toContain('type="checkbox"')
  expect(html).toContain("count()</code>")
})
