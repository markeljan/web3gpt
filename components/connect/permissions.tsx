import { ShieldCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { connections, consentView } from "@/lib/connect/oauth"
import { permissions } from "@/lib/connect/schema"

export function Consent({
  id,
  request,
  user,
}: {
  id: string
  request: Awaited<ReturnType<typeof consentView>>
  user: string
}) {
  return (
    <form action="/oauth/authorize" className="mx-auto max-w-xl space-y-6" method="post">
      <input name="consent" type="hidden" value={id} />
      <div className="space-y-3">
        <ShieldCheck className="text-primary size-8" />
        <h1 className="text-2xl font-semibold tracking-tight">Connect {request.label} to W3GPT</h1>
        <p className="text-muted-foreground text-sm">
          Signed in as {user}. Continue only if you started this connection. Your browser will return to
        </p>
        <code className="bg-muted block rounded-lg px-3 py-2 text-xs break-all">{request.redirect}</code>
      </div>
      <fieldset className="space-y-3">
        <legend className="mb-3 text-lg font-semibold">Choose permissions</legend>
        {request.scope.map((scope) => (
          <label
            className="hover:bg-muted/50 flex cursor-pointer items-start gap-3 rounded-xl border p-4 text-sm"
            key={scope}
          >
            <input
              className="accent-primary mt-1 size-4 shrink-0"
              defaultChecked={scope === "contracts.read" || scope === "contracts.build"}
              name={scope}
              type="checkbox"
              value="yes"
            />
            <span>
              {permissions[scope]}
              <code className="text-muted-foreground mt-1 block text-xs">{scope}</code>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="text-muted-foreground text-sm leading-relaxed">
        Access tokens last 15 minutes. {request.offline ? "This client may renew access for up to seven days. " : ""}
        Revoke access on the Connect page at any time. Deployment previews send creation data to an RPC. Signing and
        public source release each need your separate approval.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button className="h-11 bg-green-700 text-white hover:bg-green-800" name="decision" type="submit" value="allow">
          Allow selected permissions
        </Button>
        <Button className="h-11" name="decision" type="submit" value="deny" variant="outline">
          Deny
        </Button>
      </div>
    </form>
  )
}

export function Grants({ items }: { items: Awaited<ReturnType<typeof connections>> }) {
  if (items.length === 0) {
    return <p className="text-muted-foreground text-sm">You have no active connections.</p>
  }
  return (
    <ul className="divide-y rounded-xl border">
      {items.map((item) => (
        <li className="flex flex-wrap items-center justify-between gap-3 p-4" key={item.id}>
          <div className="min-w-0 space-y-1">
            <p className="font-medium">{item.label}</p>
            <p className="text-muted-foreground text-xs">Expires by {new Date(item.expiresAt).toUTCString()}</p>
            <p className="text-muted-foreground font-mono text-xs break-words">{item.scope.join(" · ")}</p>
          </div>
          <form action="/connect/revoke" method="post">
            <input name="grant" type="hidden" value={item.id} />
            <Button aria-label={`Revoke ${item.label} connection`} type="submit" variant="outline">
              Revoke
            </Button>
          </form>
        </li>
      ))}
    </ul>
  )
}
