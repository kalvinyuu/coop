import { route } from "preact-router"
import type { ComponentChildren } from "preact"
import { AppShell, withBase, type NavItem } from "@shopg41/ui"
import { user, authLoading, logout } from "../stores/auth"

const nav = [
  { href: "/", label: "Composer", tint: "bg-amber-50" },
  { href: "/calendar", label: "Calendar", tint: "bg-amber-50" },
  { href: "/posts", label: "Posts", tint: "bg-amber-50" },
  { href: "/inbox", label: "Inbox", tint: "bg-amber-50" },
  { href: "/settings", label: "Settings", tint: "bg-amber-50" },
] as const satisfies readonly NavItem[]

export default function Layout({ children }: { children?: ComponentChildren }) {
  // Public: render the shell without a session. Server routes still enforce auth,
  // so a signed-out visitor sees the workspace chrome with empty data.
  return (
    <AppShell
      title="The Coop"
      accent="bg-amber-600"
      nav={nav}
      user={user.value}
      loading={authLoading.value}
      onSignOut={() => logout().then(() => route("/login", true))}
    >
      {!user.value && (
        <div class="border-b border-sg-border bg-amber-50 px-4 py-2 text-xs text-sg-muted">
          Demo mode — sample data, nothing is saved.{" "}
          <a class="text-sg-primary hover:underline" href={withBase("/login")}>
            Sign in
          </a>{" "}
          to use your own.
        </div>
      )}
      {children}
    </AppShell>
  )
}
