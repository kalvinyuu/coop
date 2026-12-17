import { useSignal, useSignalEffect } from "@preact/signals"
import { queryClient, useQuery } from "@shopg41/ui"

interface Channel {
  id: string
  name: string
  type: string | null
  source: string | null
  lastMessage: string | null
  unread: number
}

interface Message {
  id: string
  userId: string | null
  senderName: string | null
  content: string
  attachments?: { url: string; name?: string; contentType?: string }[]
  source: string | null
  createdAt: string
}

const SOURCE_BADGE: Record<string, string> = {
  telegram: "bg-sky-100 text-sky-800",
  email: "bg-violet-100 text-violet-800",
  facebook: "bg-blue-100 text-blue-800",
  instagram: "bg-pink-100 text-pink-800",
  x: "bg-neutral-200 text-neutral-800",
  matrix: "bg-emerald-100 text-emerald-800",
  discord: "bg-indigo-100 text-indigo-800",
}

export default function Inbox() {
  const activeId = useSignal<string | null>(null)
  const draft = useSignal("")
  const newName = useSignal("")
  const aiBusy = useSignal(false)
  const aiError = useSignal("")
  const sending = useSignal(false)
  const syncing = useSignal(false)
  const syncError = useSignal("")
  const syncedOnce = useSignal(false)
  const pendingAttachments = useSignal<string[]>([])
  const uploading = useSignal(false)
  const sendError = useSignal("")

  const channelsQuery = useQuery<Channel[]>(() => ({
    queryKey: ["inbox", "channels"],
    queryFn: async () => {
      const res = await fetch("/api/inbox/channels", { credentials: "include" })
      return res.ok ? res.json() : []
    },
  }))

  const messagesQuery = useQuery<Message[]>(() => ({
    queryKey: ["inbox", "messages", activeId.value],
    queryFn: async () => {
      const res = await fetch(`/api/inbox/channels/${activeId.value}/messages`, {
        credentials: "include",
      })
      return res.ok ? res.json() : []
    },
    enabled: !!activeId.value,
  }))

  useSignalEffect(() => {
    const t = setInterval(() => channelsQuery.refetch(), 5_000)
    return () => clearInterval(t)
  })

  useSignalEffect(() => {
    if (!activeId.value) return
    const t = setInterval(() => messagesQuery.refetch(), 5_000)
    return () => clearInterval(t)
  })

  // X has no webhook for BYOK apps, so pull its latest DMs when the inbox opens.
  useSignalEffect(() => {
    if (syncedOnce.value) return
    syncedOnce.value = true
    void syncX()
  })

  async function syncX() {
    if (syncing.value) return
    syncing.value = true
    syncError.value = ""
    try {
      const res = await fetch("/api/inbox/sync", { method: "POST", credentials: "include" })
      const json = (await res.json().catch(() => ({}))) as { errors?: string[] }
      if (!res.ok) throw new Error(json.errors?.join(", ") || "Sync failed")
      if (json.errors?.length) syncError.value = json.errors.join(", ")
      queryClient.invalidateQueries({ queryKey: ["inbox", "channels"] })
      queryClient.invalidateQueries({ queryKey: ["inbox", "messages"] })
    } catch (err) {
      syncError.value = String((err as Error).message)
    } finally {
      syncing.value = false
    }
  }

  const channels = channelsQuery.data.value ?? []
  const messages = messagesQuery.data.value ?? []

  async function createChannel() {
    if (!newName.value.trim()) return
    const res = await fetch("/api/inbox/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ name: newName.value }),
    })
    if (res.ok) {
      newName.value = ""
      queryClient.invalidateQueries({ queryKey: ["inbox", "channels"] })
    }
  }

  async function draftReply() {
    if (!activeId.value) return
    aiBusy.value = true
    aiError.value = ""
    try {
      const res = await fetch("/api/ai/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ channelId: activeId.value }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "AI request failed")
      draft.value = json.reply || ""
    } catch (err) {
      aiError.value = String((err as Error).message)
    } finally {
      aiBusy.value = false
    }
  }

  async function uploadImage(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    uploading.value = true
    sendError.value = ""
    try {
      const form = new FormData()
      form.set("file", file, file.name)
      const res = await fetch("/api/media/upload", {
        method: "POST",
        body: form,
        credentials: "include",
      })
      const json = await res.json()
      if (!res.ok || !json.url) throw new Error(json.error || "Upload failed")
      pendingAttachments.value = [...pendingAttachments.value, json.url]
    } catch (err) {
      sendError.value = String((err as Error).message)
    } finally {
      uploading.value = false
      input.value = ""
    }
  }

  async function send() {
    if (
      (!draft.value.trim() && !pendingAttachments.value.length) ||
      !activeId.value ||
      sending.value
    )
      return
    sending.value = true
    sendError.value = ""
    try {
      const res = await fetch(`/api/inbox/channels/${activeId.value}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          content: draft.value,
          attachments: pendingAttachments.value.map((url) => ({ url })),
        }),
      })
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(json.error || "Send failed")
      }
      draft.value = ""
      pendingAttachments.value = []
      queryClient.invalidateQueries({ queryKey: ["inbox", "messages"] })
      queryClient.invalidateQueries({ queryKey: ["inbox", "channels"] })
    } catch (err) {
      sendError.value = String((err as Error).message)
    } finally {
      sending.value = false
    }
  }

  return (
    <div class="flex h-full">
      <div class="w-64 shrink-0 border-r border-sg-border bg-white flex flex-col">
        <div class="p-3 border-b border-sg-border">
          <input
            class="w-full border border-sg-border-strong rounded px-2 py-1 text-xs"
            placeholder="New channel name…"
            value={newName.value}
            onInput={(e) => (newName.value = (e.target as HTMLInputElement).value)}
            onKeyDown={(e) => e.key === "Enter" && createChannel()}
          />
          <button
            class="mt-2 w-full text-xs border border-sg-border-strong rounded px-2 py-1 hover:bg-sg-canvas disabled:opacity-50"
            onClick={syncX}
            disabled={syncing.value}
          >
            {syncing.value ? "Syncing…" : "Sync X DMs"}
          </button>
          {syncError.value && <p class="mt-1 text-[10px] text-sg-danger">{syncError.value}</p>}
        </div>
        <div class="flex-1 overflow-auto">
          {channels.map((ch) => (
            <button
              key={ch.id}
              class={`w-full text-left px-3 py-2 text-sm border-b border-sg-border hover:bg-amber-50 ${
                activeId.value === ch.id ? "bg-amber-50" : ""
              }`}
              onClick={() => (activeId.value = ch.id)}
            >
              <div class="flex items-center gap-1.5">
                {ch.source && ch.source !== "native" && (
                  <span
                    class={`px-1 rounded text-[10px] ${SOURCE_BADGE[ch.source] || "bg-sg-surface-muted"}`}
                  >
                    {ch.source}
                  </span>
                )}
                <span class="font-medium truncate flex-1">{ch.name}</span>
                {ch.unread > 0 && (
                  <span class="bg-amber-500 text-white rounded-full px-1.5 text-[10px]">
                    {ch.unread}
                  </span>
                )}
              </div>
              {ch.lastMessage && <div class="text-xs text-sg-muted truncate">{ch.lastMessage}</div>}
            </button>
          ))}
          {channels.length === 0 && (
            <p class="p-3 text-xs text-sg-muted">
              No channels yet. Create one, or send your Telegram bot a message.
            </p>
          )}
        </div>
      </div>

      <div class="flex-1 flex flex-col">
        {activeId.value ? (
          <>
            <div class="flex-1 overflow-auto p-4 space-y-2">
              {messages.map((m) => (
                <div
                  key={m.id}
                  class={`max-w-md rounded-lg px-3 py-2 text-sm ${
                    m.userId ? "bg-amber-100 ml-auto" : "bg-white border border-sg-border"
                  }`}
                >
                  <div class="text-[10px] text-sg-muted mb-0.5">
                    {m.senderName || m.userId?.slice(0, 8) || "unknown"}
                    {m.source && m.source !== "native" ? ` · ${m.source}` : ""} ·{" "}
                    {new Date(m.createdAt).toLocaleTimeString()}
                  </div>
                  {m.content}
                  {m.attachments?.map((a) => {
                    const image =
                      a.contentType?.startsWith("image/") ||
                      /\.(png|jpe?g|gif|webp)(\?|$)/i.test(a.url)
                    return image ? (
                      <a key={a.url} href={a.url} target="_blank" rel="noreferrer">
                        <img
                          src={a.url}
                          alt={a.name || "attachment"}
                          class="mt-2 max-h-64 rounded border border-sg-border"
                        />
                      </a>
                    ) : (
                      <a
                        key={a.url}
                        href={a.url}
                        target="_blank"
                        rel="noreferrer"
                        class="mt-1 block text-xs underline"
                      >
                        {a.name || "file"}
                      </a>
                    )
                  })}
                </div>
              ))}
            </div>
            <div class="p-3 border-t border-sg-border bg-white">
              {aiError.value && <p class="text-xs text-sg-danger mb-1">{aiError.value}</p>}
              {sendError.value && <p class="text-xs text-sg-danger mb-1">{sendError.value}</p>}
              {pendingAttachments.value.length > 0 && (
                <div class="mb-2 flex items-center gap-2 flex-wrap">
                  {pendingAttachments.value.map((url) => (
                    <div key={url} class="relative">
                      <img
                        src={url}
                        alt="attachment"
                        class="h-16 rounded border border-sg-border"
                      />
                      <button
                        class="absolute -top-1 -right-1 bg-white border border-sg-border rounded-full text-[10px] px-1"
                        onClick={() =>
                          (pendingAttachments.value = pendingAttachments.value.filter(
                            (item) => item !== url,
                          ))
                        }
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div class="flex gap-2">
                <label
                  class="text-xs bg-white border border-sg-border-strong rounded px-2 py-2 cursor-pointer hover:bg-sg-canvas"
                  title="Attach an image"
                >
                  {uploading.value ? "…" : "📎"}
                  <input
                    type="file"
                    class="hidden"
                    accept="image/*,video/mp4,video/webm"
                    onChange={uploadImage}
                    disabled={uploading.value}
                  />
                </label>
                <input
                  class="flex-1 border border-sg-border-strong rounded px-3 py-2 text-sm"
                  placeholder="Message…"
                  value={draft.value}
                  onInput={(e) => (draft.value = (e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => e.key === "Enter" && send()}
                />
                <button
                  disabled={aiBusy.value}
                  class="bg-violet-600 text-white rounded px-3 text-sm hover:bg-violet-700 disabled:opacity-50"
                  onClick={draftReply}
                  title="Draft a reply with AI"
                >
                  {aiBusy.value ? "…" : "✨"}
                </button>
                <button
                  class="bg-amber-500 text-white rounded px-4 text-sm hover:bg-amber-600 disabled:opacity-50"
                  onClick={send}
                  disabled={
                    (!draft.value.trim() && !pendingAttachments.value.length) ||
                    sending.value ||
                    uploading.value
                  }
                  aria-busy={sending.value}
                >
                  {sending.value ? "…" : "Send"}
                </button>
              </div>
            </div>
          </>
        ) : (
          <div class="flex-1 flex items-center justify-center text-sm text-sg-muted">
            Select a channel
          </div>
        )}
      </div>
    </div>
  )
}
