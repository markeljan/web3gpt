import { ShieldCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { connections, consentView } from "@/lib/connect/oauth"
import { permissions } from "@/lib/connect/schema"

/** For the people who review W3GPT for a plugin directory (lib/connect/reviewer.ts). */
function ReviewerSignIn({ retry }: { retry: boolean }) {
  return (
    <fieldset className="space-y-3 rounded-xl border px-4 pt-1 pb-4">
      <legend className="px-1 text-lg font-semibold">Test account</legend>
      <p className="text-muted-foreground text-sm leading-relaxed">
        For people who review W3GPT for a plugin directory. The user name and password are in the review details.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="reviewer-name">User name</Label>
        <Input
          autoCapitalize="none"
          autoComplete="username"
          id="reviewer-name"
          name="name"
          required
          spellCheck={false}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="reviewer-password">Password</Label>
        <Input autoComplete="current-password" id="reviewer-password" name="password" required type="password" />
      </div>
      {retry ? (
        <p className="text-destructive text-sm" role="alert">
          The user name or password is wrong. Check both and try again.
        </p>
      ) : null}
    </fieldset>
  )
}

/** Without a `user`, the form asks for the reviewers' test account. */
export function Consent({
  id,
  request,
  retry = false,
  user,
}: {
  id: string
  request: Awaited<ReturnType<typeof consentView>>
  retry?: boolean
  user: string | null
}) {
  return (
    <form action="/oauth/authorize" className="mx-auto max-w-xl space-y-6" method="post">
      <input name="consent" type="hidden" value={id} />
      <div className="space-y-3">
        <ShieldCheck className="text-primary size-8" />
        <h1 className="text-2xl font-semibold tracking-tight">Connect {request.label} to W3GPT</h1>
        <p className="text-muted-foreground text-sm">
          {user ? `Signed in as ${user}. ` : null}Continue only if you started this connection. Your browser will return
          to
        </p>
        <code className="bg-muted block rounded-lg px-3 py-2 text-xs break-all">{request.redirect}</code>
      </div>
      {user ? null : <ReviewerSignIn retry={retry} />}
      <fieldset className="space-y-3">
        <legend className="mb-3 text-lg font-semibold">Choose permissions</legend>
        {request.scope.map((scope) => (
          <label
            className="hover:bg-muted/50 flex cursor-pointer items-start gap-3 rounded-xl border p-4 text-sm"
            key={scope}
          >
            <input
              className="accent-primary mt-1 size-4 shrink-0"
              defaultChecked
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
        W3GPT asks for no other approval after this. Whether your assistant asks you in the chat before it deploys or
        publishes depends on its settings. If you leave a permission out, it can&apos;t do that at all.{" "}
        {request.offline ? "The connection lasts up to 90 days. " : ""}
        {user ? "You can revoke it on the Connect page at any time." : "To end it, remove W3GPT from your assistant."}
      </p>
      <div className="flex flex-wrap gap-3">
        <Button className="h-11 bg-green-700 text-white hover:bg-green-800" name="decision" type="submit" value="allow">
          Allow selected permissions
        </Button>
        {user ? (
          <Button className="h-11" name="decision" type="submit" value="deny" variant="outline">
            Deny
          </Button>
        ) : null}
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
