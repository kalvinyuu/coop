import { useSignal, useSignalEffect } from "@preact/signals"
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

const NETWORK_ORDER = ["facebook", "instagram", "x", "tiktok", "youtube"]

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

  const appsQuery = useQuery<{ x: { configured: boolean; clientId: string } }>(() => ({
    queryKey: ["apps"],
    queryFn: async () => {
      const res = await fetch("/api/accounts/apps", { credentials: "include" })
      return res.ok ? res.json() : { x: { configured: false, clientId: "" } }
    },
  }))
  const xClientId = useSignal("")
  const xClientSecret = useSignal("")
  const appError = useSignal("")
  const appSaved = useSignal("")

  const matrixQuery = useQuery<{
    configured: boolean
    homeserverUrl?: string
    userId?: string
    running?: boolean
    error?: string | null
  }>(() => ({
    queryKey: ["matrix"],
    queryFn: async () => {
      const res = await fetch("/api/matrix", { credentials: "include" })
      return res.ok ? res.json() : { configured: false }
    },
  }))
  const matrixHomeserver = useSignal("https://matrix.org")
  const matrixToken = useSignal("")
  const matrixError = useSignal("")
  const matrixSaved = useSignal("")
  const matrixInit = useSignal(false)

  const discordQuery = useQuery<{
    configured: boolean
    botUsername?: string
    channelIds?: string
    running?: boolean
    error?: string | null
  }>(() => ({
    queryKey: ["discord"],
    queryFn: async () => {
      const res = await fetch("/api/discord", { credentials: "include" })
      return res.ok ? res.json() : { configured: false }
    },
  }))
  const discordToken = useSignal("")
  const discordChannels = useSignal("")
  const discordError = useSignal("")
  const discordSaved = useSignal("")
  const discordInit = useSignal(false)

  useSignalEffect(() => {
    const data = appsQuery.data.value
    if (data && !xClientId.value) xClientId.value = data.x.clientId
  })

  useSignalEffect(() => {
    const data = matrixQuery.data.value
    if (data?.configured && data.homeserverUrl && !matrixInit.value) {
      matrixHomeserver.value = data.homeserverUrl
      matrixInit.value = true
    }
  })

  useSignalEffect(() => {
    const data = discordQuery.data.value
    if (data?.configured && !discordInit.value) {
      discordChannels.value = data.channelIds ?? ""
      discordInit.value = true
    }
  })

  async function saveMatrix() {
    matrixError.value = ""
    matrixSaved.value = ""
    const res = await fetch("/api/matrix", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        homeserverUrl: matrixHomeserver.value,
        accessToken: matrixToken.value,
      }),
    })
    const json = (await res.json().catch(() => ({}))) as { error?: string; userId?: string }
    if (!res.ok) {
      matrixError.value = json.error || "Save failed"
      return
    }
    matrixToken.value = ""
    matrixSaved.value = `Connected as ${json.userId ?? "bot"}`
    queryClient.invalidateQueries({ queryKey: ["matrix"] })
  }

  async function disconnectMatrix() {
    await fetch("/api/matrix", { method: "DELETE", credentials: "include" })
    matrixSaved.value = ""
    queryClient.invalidateQueries({ queryKey: ["matrix"] })
  }

  async function saveDiscord() {
    discordError.value = ""
    discordSaved.value = ""
    const res = await fetch("/api/discord", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        botToken: discordToken.value,
        channelIds: discordChannels.value,
      }),
    })
    const json = (await res.json().catch(() => ({}))) as { error?: string; botUsername?: string }
    if (!res.ok) {
      discordError.value = json.error || "Save failed"
      return
    }
    discordToken.value = ""
    discordSaved.value = `Connected as ${json.botUsername ?? "bot"}`
    queryClient.invalidateQueries({ queryKey: ["discord"] })
  }

  async function disconnectDiscord() {
    await fetch("/api/discord", { method: "DELETE", credentials: "include" })
    discordSaved.value = ""
    queryClient.invalidateQueries({ queryKey: ["discord"] })
  }

  async function saveXApp() {
    appError.value = ""
    appSaved.value = ""
    const res = await fetch("/api/accounts/apps/x", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: xClientId.value,
        clientSecret: xClientSecret.value,
      }),
    })
    const json = (await res.json().catch(() => ({}))) as { error?: string }
    if (!res.ok) {
      appError.value = json.error || "Save failed"
      return
    }
    xClientSecret.value = ""
    appSaved.value = "Saved — connect X above."
    queryClient.invalidateQueries({ queryKey: ["apps"] })
  }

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

      {workspace?.role === "owner" && (
        <div class="mb-6 bg-white border border-sg-border rounded px-4 py-3">
          <h2 class="text-sm font-bold">X (Twitter) app keys — BYOK</h2>
          <p class="text-xs text-sg-muted mt-1 mb-3">
            X posting and DMs use your own X developer app. Create one at developer.x.com with OAuth
            2.0, then paste its Client ID and Secret here. Stored encrypted; each workspace keeps
            its own keys.
          </p>
          <div class="flex flex-col gap-2">
            <input
              placeholder="Client ID"
              class="border border-sg-border rounded px-2 py-1.5 text-sm"
              value={xClientId.value}
              onInput={(e) => (xClientId.value = (e.target as HTMLInputElement).value)}
            />
            <input
              type="password"
              placeholder={appsQuery.data.value?.x.configured ? "Secret (saved)" : "Client secret"}
              class="border border-sg-border rounded px-2 py-1.5 text-sm"
              value={xClientSecret.value}
              onInput={(e) => (xClientSecret.value = (e.target as HTMLInputElement).value)}
            />
            <div class="flex items-center gap-3">
              <button
                class="bg-amber-500 text-white rounded px-3 py-1.5 text-sm hover:bg-amber-600"
                onClick={saveXApp}
              >
                save keys
              </button>
              {appsQuery.data.value?.x.configured && (
                <span class="text-xs text-green-700">configured</span>
              )}
              {appSaved.value && <span class="text-xs text-green-700">{appSaved.value}</span>}
              {appError.value && <span class="text-xs text-sg-danger">{appError.value}</span>}
            </div>
          </div>
        </div>
      )}

      {workspace?.role === "owner" && (
        <div class="mb-6 bg-white border border-sg-border rounded px-4 py-3">
          <h2 class="text-sm font-bold">Matrix bridge</h2>
          <p class="text-xs text-sg-muted mt-1 mb-3">
            Log in as a bot account, copy its access token (Element → Settings → Help &amp; About →
            Access token), and invite the bot to a room. Room messages land in the inbox; replies go
            back as the bot. End-to-end encrypted rooms show <code>[encrypted message]</code> — this
            bridge does not decrypt.
          </p>
          {matrixQuery.data.value?.configured && (
            <p class="text-xs text-green-700 mb-2">
              Connected as {matrixQuery.data.value.userId} ·{" "}
              {matrixQuery.data.value.running ? "syncing" : "stopped"}
              {matrixQuery.data.value.error ? ` · ${matrixQuery.data.value.error}` : ""}
            </p>
          )}
          <div class="flex flex-col gap-2">
            <input
              placeholder="https://matrix.org"
              class="border border-sg-border rounded px-2 py-1.5 text-sm"
              value={matrixHomeserver.value}
              onInput={(e) => (matrixHomeserver.value = (e.target as HTMLInputElement).value)}
            />
            <input
              type="password"
              placeholder={
                matrixQuery.data.value?.configured
                  ? "New access token (to replace)"
                  : "Access token"
              }
              class="border border-sg-border rounded px-2 py-1.5 text-sm"
              value={matrixToken.value}
              onInput={(e) => (matrixToken.value = (e.target as HTMLInputElement).value)}
            />
            <div class="flex items-center gap-3">
              <button
                class="bg-amber-500 text-white rounded px-3 py-1.5 text-sm hover:bg-amber-600"
                onClick={saveMatrix}
              >
                {matrixQuery.data.value?.configured ? "update bridge" : "connect"}
              </button>
              {matrixQuery.data.value?.configured && (
                <button class="text-xs text-sg-danger hover:underline" onClick={disconnectMatrix}>
                  disconnect
                </button>
              )}
              {matrixSaved.value && <span class="text-xs text-green-700">{matrixSaved.value}</span>}
              {matrixError.value && <span class="text-xs text-sg-danger">{matrixError.value}</span>}
            </div>
          </div>
        </div>
      )}

      {workspace?.role === "owner" && (
        <div class="mb-6 bg-white border border-sg-border rounded px-4 py-3">
          <h2 class="text-sm font-bold">Discord bridge</h2>
          <p class="text-xs text-sg-muted mt-1 mb-3">
            Create a bot at discord.com/developers/applications, enable the <b>Message Content</b>{" "}
            intent, invite it to your server, and paste its token. Images sent to the bot are copied
            to your media bucket and shown in the inbox; replies and image attachments are posted
            back as the bot.
          </p>
          {discordQuery.data.value?.configured && (
            <p class="text-xs text-green-700 mb-2">
              Connected as {discordQuery.data.value.botUsername} ·{" "}
              {discordQuery.data.value.running ? "listening" : "stopped"}
              {discordQuery.data.value.error ? ` · ${discordQuery.data.value.error}` : ""}
            </p>
          )}
          <div class="flex flex-col gap-2">
            <input
              type="password"
              placeholder={
                discordQuery.data.value?.configured ? "New bot token (to replace)" : "Bot token"
              }
              class="border border-sg-border rounded px-2 py-1.5 text-sm"
              value={discordToken.value}
              onInput={(e) => (discordToken.value = (e.target as HTMLInputElement).value)}
            />
            <input
              placeholder="Channel IDs (comma-separated; empty = all the bot can read)"
              class="border border-sg-border rounded px-2 py-1.5 text-sm"
              value={discordChannels.value}
              onInput={(e) => (discordChannels.value = (e.target as HTMLInputElement).value)}
            />
            <div class="flex items-center gap-3">
              <button
                class="bg-amber-500 text-white rounded px-3 py-1.5 text-sm hover:bg-amber-600"
                onClick={saveDiscord}
              >
                {discordQuery.data.value?.configured ? "update bridge" : "connect"}
              </button>
              {discordQuery.data.value?.configured && (
                <button class="text-xs text-sg-danger hover:underline" onClick={disconnectDiscord}>
                  disconnect
                </button>
              )}
              {discordSaved.value && (
                <span class="text-xs text-green-700">{discordSaved.value}</span>
              )}
              {discordError.value && (
                <span class="text-xs text-sg-danger">{discordError.value}</span>
              )}
            </div>
          </div>
        </div>
      )}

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
        TikTok picks the most public privacy level the creator allows, but posts stay private
        (SELF_ONLY) until the app passes TikTok's content posting audit. Instagram/Facebook
        messaging requires the Messenger + Instagram products and their permissions on the Meta app.
        YouTube needs a video and uses ~1,600 of the 10,000 daily API quota units per upload.
      </p>
    </div>
  )
}
