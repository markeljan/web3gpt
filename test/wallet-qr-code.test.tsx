import { expect, test } from "bun:test"
import { Cuer } from "cuer"
import { renderToStaticMarkup } from "react-dom/server"

const ADDRESS =
  "wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303"

// RainbowKit draws the QR code of its connect dialog with cuer, and an error there closes the whole dialog.
// That is what happened with cuer 0.0.3, which RainbowKit pins, once `qr` refused the border it asked for.
test("the connect dialog can draw the QR code of a wallet connection", () => {
  const html = renderToStaticMarkup(
    <Cuer.Root errorCorrection="medium" size={300} value={ADDRESS}>
      <Cuer.Cells radius={1} />
      <Cuer.Finder radius={0.25} />
    </Cuer.Root>
  )

  expect(html).toStartWith("<svg")
  expect(html.match(/<path[^>]* d="M/gu)?.length).toBeGreaterThan(0)
})
