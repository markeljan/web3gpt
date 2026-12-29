import { LoginButton } from "@/components/header/login-button"
import { W3GPTLogo } from "@/components/header/logo"
import { Navigation } from "@/components/header/navigation"
import { UserMenu } from "@/components/header/user-menu"
import { SidebarAgents } from "@/components/sidebar/sidebar-agents"
import { SidebarList } from "@/components/sidebar/sidebar-list"
import { Separator } from "@/components/ui/separator"
import { getSession } from "@/lib/auth"
import { getChatList } from "@/lib/data/kv"

export async function SidebarContent() {
  const session = await getSession()
  const user = session?.user
  const chatList = await getChatList(user?.id)

  return (
    <div className="flex h-full flex-col">
      {/* Header Section */}
      <div className="shrink-0 p-6 pb-4">
        <W3GPTLogo className="mb-6" />

        {/* Navigation */}
        <div className="space-y-2">
          <Navigation variant="mobile" />
        </div>
      </div>

      <Separator className="shrink-0" />

      {/* Agents Section */}
      <div className="shrink-0 p-6 py-2">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-muted-foreground pointer-events-none text-xs font-semibold tracking-wider uppercase select-none">
            Agents
          </p>
        </div>
        <div className="overflow-y-auto max-sm:max-h-[108px]">
          <SidebarAgents />
        </div>
      </div>

      <Separator className="shrink-0" />

      {/* Chat History Section - Scrollable */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 py-2">
        <div className="mb-3 flex shrink-0 items-center justify-between px-2">
          <p className="text-muted-foreground pointer-events-none text-xs font-semibold tracking-wider uppercase select-none">
            Chats
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          {user ? (
            <SidebarList chatList={chatList} />
          ) : (
            <div className="flex h-20 items-center justify-center">
              <p className="text-muted-foreground text-sm">No chat history</p>
            </div>
          )}
        </div>
      </div>

      <Separator className="shrink-0" />

      {/* User Section - Bottom */}
      <div className="shrink-0 p-4">
        {user ? (
          <div className="bg-muted/50 overflow-hidden rounded-lg border">
            <UserMenu user={user} variant="sidebar" />
          </div>
        ) : (
          <div className="bg-muted/50 rounded-lg border p-3">
            <LoginButton
              className="w-full justify-start"
              showGithubIcon={true}
              text="Sign in to continue"
              variant="ghost"
            />
          </div>
        )}
        <nav className="text-muted-foreground mt-3 flex justify-center gap-4 text-xs">
          <a className="hover:text-foreground" href="/about">
            About
          </a>
          <a className="hover:text-foreground" href="/contact">
            Contact
          </a>
          <a className="hover:text-foreground" href="/privacy">
            Privacy
          </a>
          <a className="hover:text-foreground" href="/terms">
            Terms
          </a>
        </nav>
      </div>
    </div>
  )
}
