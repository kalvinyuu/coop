import { useSignal } from "@preact/signals"
import { queryClient, useQuery } from "@shopg41/ui"
import { NETWORK_LABELS } from "../lib/networks"

interface Account {
  id: string
  network: string
  handle: string
  externalId: string
  meta: Record<string, unknown>
  expiresAt: string | null
}

interface Member {
  userId: string
  role: string
  name: string
  email: string
}

const NETWORK_ORDER = ["facebook", "instagram", "x", "tiktok"]

export default function Settings() {
  const accountsQuery = useQuery<Account[]>(() => ({
    queryKey: ["accounts"],
    queryFn: async () => {
      const res = await fetch("/api/accounts", { credentials: "include" })
      return res.ok ? res.json() : []
    },
  }))

  const accounts = accountsQuery.data.value ?? []
  const loading = accountsQuery.isLoading.value

  const workspaceQuery = useQuery<{ role: string; members: Member[] } | null>(() => ({
    queryKey: ["workspace"],
    queryFn: async () => {
      const res = await fetch("/api/workspace", { credentials: "include" })
      return res.ok ? res.json() : null
    },
  }))
  const workspace = workspaceQuery.data.value
  const members = workspace?.members ?? []
  const inviteEmail = useSignal("")
  const inviteRole = useSignal("editor")
  const inviteError = useSignal("")

  async function invite() {
    inviteError.value = ""
    const res = await fetch("/api/workspace/members", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: inviteEmail.value, role: inviteRole.value }),
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      inviteError.value = body.error || "Invite failed"
      return
    }
    inviteEmail.value = ""
    queryClient.invalidateQueries({ queryKey: ["workspace"] })
  }

  async function removeMember(userId: string) {
    await fetch(`/api/workspace/members/${userId}`, {
      method: "DELETE",
      credentials: "include",
    })
    queryClient.invalidateQueries({ queryKey: ["workspace"] })
  }

  async function disconnect(id: string) {
    await fetch(`/api/accounts/${id}`, { method: "DELETE", credentials: "include" })
    queryClient.invalidateQueries({ queryKey: ["accounts"] })
  }

  const params = new URLSearchParams(window.location.search)
  const connected = params.get("connected")
  const error = params.get("error")
  const connectedNetworks = new Set(accounts.map((a) => a.network))

  return (
    <div class="p-6 max-w-2xl">
      <h1 class="text-lg font-bold mb-4">Connected accounts</h1>

      {connected && (
        <p class="mb-4 text-sm text-green-700 bg-green-50 border border-green-200 rounded px-3 py-2">
          Connected {connected} ✓
        </p>
      )}
      {error && (
        <p class="mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 break-words">
          {decodeURIComponent(error)}
        </p>
      )}

      <div class="space-y-2 mb-6">
        {NETWORK_ORDER.map((network) => (
          <div
            key={network}
            class="flex items-center justify-between bg-white border border-sg-border rounded px-4 py-3"
          >
            <div>
              <div class="font-medium text-sm">{NETWORK_LABELS[network]}</div>
              {connectedNetworks.has(network) && (
                <div class="text-xs text-sg-muted">
                  {accounts
                    .filter((a) => a.network === network)
                    .map((a) => a.handle)
                    .join(", ")}
                </div>
              )}
            </div>
            {connectedNetworks.has(network) ? (
              <span class="text-xs text-green-700">connected</span>
            ) : (
              <a
                href={`/api/accounts/connect/${network}`}
                class="text-xs bg-amber-500 text-white rounded px-3 py-1.5 hover:bg-amber-600"
              >
                Connect
              </a>
            )}
          </div>
        ))}
      </div>

      {loading ? (
        <p class="text-sm text-sg-muted">Loading…</p>
      ) : accounts.length > 0 ? (
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-sg-muted border-b">
              <th class="py-2">Network</th>
              <th class="py-2">Handle</th>
              <th class="py-2">Token expires</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((a) => (
              <tr key={a.id} class="border-b border-sg-border">
                <td class="py-2">{NETWORK_LABELS[a.network] || a.network}</td>
                <td class="py-2">{a.handle}</td>
                <td class="py-2 text-xs text-sg-muted">
                  {a.expiresAt ? new Date(a.expiresAt).toLocaleDateString() : "never"}
                </td>
                <td class="py-2 text-right">
                  <button
                    class="text-xs text-sg-danger hover:underline"
                    onClick={() => disconnect(a.id)}
                  >
                    disconnect
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="text-sm text-sg-muted">No accounts yet. Connect a network above.</p>
      )}

      <h2 class="text-sm font-bold mt-8 mb-2">Team</h2>
      <p class="text-xs text-sg-muted mb-3">
        Your role: <b>{workspace?.role ?? "—"}</b>. Editors draft and schedule; owners and approvers
        sign off before a scheduled post goes out.
      </p>
      <div class="space-y-1 mb-3">
        {members.map((m) => (
          <div
            key={m.userId}
            class="flex items-center justify-between bg-white border border-sg-border rounded px-3 py-2 text-sm"
          >
            <div>
              <span class="font-medium">{m.name}</span>{" "}
              <span class="text-xs text-sg-muted">{m.email}</span>
            </div>
            <div class="flex items-center gap-3 text-xs">
              <span class="px-1.5 py-0.5 rounded bg-sg-surface-muted">{m.role}</span>
              {workspace?.role === "owner" && m.role !== "owner" && (
                <button
                  class="text-sg-danger hover:underline"
                  onClick={() => removeMember(m.userId)}
                >
                  remove
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {workspace?.role === "owner" && (
        <form
          class="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            invite()
          }}
        >
          <input
            type="email"
            required
            placeholder="teammate@example.com"
            class="flex-1 border border-sg-border rounded px-2 py-1.5 text-sm"
            value={inviteEmail.value}
            onInput={(e) => (inviteEmail.value = (e.target as HTMLInputElement).value)}
          />
          <select
            class="border border-sg-border rounded px-2 py-1.5 text-sm"
            value={inviteRole.value}
            onChange={(e) => (inviteRole.value = (e.target as HTMLSelectElement).value)}
          >
            <option value="editor">editor</option>
            <option value="approver">approver</option>
          </select>
          <button class="bg-amber-500 text-white rounded px-3 py-1.5 text-sm hover:bg-amber-600">
            add
          </button>
        </form>
      )}
      {inviteError.value && <p class="mt-2 text-xs text-sg-danger">{inviteError.value}</p>}

      <p class="mt-8 text-xs text-sg-muted leading-relaxed">
        TikTok posts stay private (SELF_ONLY) until the app passes TikTok's content posting audit.
        Instagram/Facebook require your accounts to be added as testers/roles of the Meta app while
        it is in development mode.
      </p>
    </div>
  )
}
