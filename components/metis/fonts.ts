import { Bricolage_Grotesque as FontDisplay } from "next/font/google"

/** Headline face of the Metis agents platform. Exposed as `--font-bricolage`, used through `font-display`. */
export const metisDisplayFont = FontDisplay({
  subsets: ["latin"],
  variable: "--font-bricolage",
})
