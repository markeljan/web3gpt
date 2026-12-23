import { HeaderContent } from "@/components/header/header-content"
import { ModelBadge } from "@/components/header/model-badge"
import { Sidebar } from "@/components/sidebar/sidebar"
import { SidebarContent } from "@/components/sidebar/sidebar-content"

export const Header = () => (
  <header className="bg-background/95 supports-backdrop-filter:bg-background/60 sticky top-0 z-50 flex h-16 w-full shrink-0 items-center gap-4 border-b px-4 backdrop-blur-sm">
    <div className="lg:hidden">
      <Sidebar>
        <SidebarContent />
      </Sidebar>
    </div>
    <HeaderContent>
      <ModelBadge />
    </HeaderContent>
  </header>
)
