import { route } from "preact-router"
import { useSignal, useSignalEffect } from "@preact/signals"
import { withBase } from "@shopg41/ui"
import { login, register, user } from "../stores/auth"

export default function Login() {
  const mode = useSignal<"login" | "register">("login")
  const email = useSignal("")
  const password = useSignal("")
  const name = useSignal("")
  const error = useSignal("")
  const busy = useSignal(false)

  useSignalEffect(() => {
    if (user.value) route("/", true)
  })

  async function submit(e: Event) {
    e.preventDefault()
    busy.value = true
    error.value = ""
    try {
      if (mode.value === "login") await login(email.value, password.value)
      else await register(email.value, password.value, name.value || email.value.split("@")[0])
      route("/", true)
    } catch (err) {
      error.value = String((err as Error).message)
    } finally {
      busy.value = false
    }
  }

  return (
    <div class="min-h-screen flex items-center justify-center bg-sg-canvas">
      <form
        onSubmit={submit}
        class="w-80 space-y-3 bg-white p-6 rounded-lg border border-sg-border"
      >
        <div class="flex items-center justify-center gap-2">
          <img src={withBase("/favicon.svg")} alt="" class="h-9 w-9 rounded-sg-sm object-cover" />
          <h1 class="text-xl font-bold text-center">The Coop</h1>
        </div>
        {mode.value === "register" && (
          <input
            class="w-full border border-sg-border-strong rounded px-3 py-2 text-sm"
            placeholder="Name"
            value={name.value}
            onInput={(e) => (name.value = (e.target as HTMLInputElement).value)}
          />
        )}
        <input
          class="w-full border border-sg-border-strong rounded px-3 py-2 text-sm"
          type="email"
          placeholder="Email"
          required
          value={email.value}
          onInput={(e) => (email.value = (e.target as HTMLInputElement).value)}
        />
        <input
          class="w-full border border-sg-border-strong rounded px-3 py-2 text-sm"
          type="password"
          placeholder="Password"
          required
          minLength={8}
          value={password.value}
          onInput={(e) => (password.value = (e.target as HTMLInputElement).value)}
        />
        {error.value && <p class="text-xs text-sg-danger">{error.value}</p>}
        <button
          disabled={busy.value}
          class="w-full bg-amber-500 text-white rounded px-3 py-2 text-sm font-medium hover:bg-amber-600 disabled:opacity-50"
        >
          {busy.value ? "…" : mode.value === "login" ? "Sign in" : "Sign up"}
        </button>
        <button
          type="button"
          class="w-full text-xs text-sg-muted hover:underline"
          onClick={() => (mode.value = mode.value === "login" ? "register" : "login")}
        >
          {mode.value === "login" ? "Create an account" : "Already have an account? Sign in"}
        </button>
      </form>
    </div>
  )
}
