"use client"

import { CheckCircle2, Loader2, Play } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import type { runSample } from "@/lib/connect/sample"

type Sample = Awaited<ReturnType<typeof runSample>> & { cached: boolean }

export function CounterSample() {
  const [busy, setBusy] = useState(false)
  const [sample, setSample] = useState<Sample>()
  const [error, setError] = useState("")
  async function start() {
    setBusy(true)
    setError("")
    setSample(undefined)
    try {
      const res = await fetch("/connect/demo", { credentials: "omit", cache: "no-store" })
      if (res.status === 429) {
        setError("The shared example is busy. Try again in a few minutes.")
        return
      }
      if (!res.ok) {
        throw new Error("Example unavailable")
      }
      const result: Sample = await res.json()
      if (result.mode !== "fixed_example" || result.checks?.length !== 3 || !result.checks.every((c) => c.passed)) {
        throw new Error("Invalid example")
      }
      setSample(result)
    } catch {
      setError("Couldn’t run the example. Check the developer guide for the local demo.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-labelledby="counter-demo" className="space-y-4 rounded-2xl border p-4 sm:p-6">
      <div className="space-y-1.5">
        <h2 className="text-lg font-semibold" id="counter-demo">
          Try a contract without signing in
        </h2>
        <p className="text-muted-foreground text-sm leading-relaxed">
          Compile Counter with a math library. Check that adding one emits Changed(42), the count reaches 42 and a reset
          fails with the right error. The local EVM needs no wallet or gas payment.
        </p>
      </div>
      <Button className="h-10 gap-2" disabled={busy} onClick={start} type="button" variant="outline">
        {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Play aria-hidden className="size-4" />}
        {busy ? "Compiling and testing…" : "Run Counter example"}
      </Button>
      <div aria-live="polite">
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        {sample ? (
          <div className="space-y-3 border-t pt-4">
            <p className="flex items-center gap-2 text-sm font-medium text-green-800 dark:text-green-300">
              <CheckCircle2 aria-hidden className="size-4" /> All 3 checks passed
            </p>
            <ul className="space-y-2">
              {sample.checks.map((check) => (
                <li className="flex flex-wrap justify-between gap-1 text-sm" key={check.call}>
                  <code>
                    {check.call} · {check.emits ?? check.revertWith ?? check.returns?.join(", ") ?? check.outcome}
                    {check.eventArgs?.length ? ` = ${check.eventArgs.join(", ")}` : null}
                  </code>
                  <span className="text-muted-foreground">{check.gasUsed} gas</span>
                </li>
              ))}
            </ul>
            <div className="text-muted-foreground space-y-1 text-xs leading-relaxed">
              <p>
                solc {sample.compilerVersion} · {sample.evmVersion} · {sample.sourceUnits} files ·{" "}
                {sample.sizes.runtimeBytes} runtime bytes
              </p>
              <p>{sample.gasBasis}</p>
              <p className="break-all">
                Build hash <code>{sample.artifactId}</code>
              </p>
              <p>
                {sample.cached ? "Cached example" : "Fresh example"} · {new Date(sample.testedAt).toUTCString()}
              </p>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
