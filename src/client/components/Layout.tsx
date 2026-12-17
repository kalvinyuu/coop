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
      logoSrc={withBase("/favicon.svg")}
      nav={nav}
      user={user.value}
      loading={authLoading.value}
      onSignOut={() => {
        route("/login", true)
        void logout()
      }}
    >
      {!user.value && (
        <div class="border-b border-sg-border bg-amber-50 px-4 py-2 text-xs text-sg-muted">
          Demo mode — sample data, nothing is saved.{" "}
          <button
            type="button"
            class="font-medium text-sg-primary hover:underline"
            onClick={() => route("/login", true)}
          >
            Sign in
          </button>{" "}
          to use your own.
        </div>
      )}
      {children}
    </AppShell>
  )
}
