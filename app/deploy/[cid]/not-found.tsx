// Rendered with a real 404 status.
export default function DeployLinkNotFound() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl space-y-3 px-4 pt-8 sm:px-8 sm:pt-12">
        <h1 className="text-2xl font-semibold tracking-tight">There is no contract at this link</h1>
        <p className="text-muted-foreground">
          Check that the whole link was copied. Your assistant can also make a new one: ask it to create a W3GPT link
          for deploying from your own wallet.
        </p>
      </div>
    </div>
  )
}
