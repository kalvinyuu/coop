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
  source: string | null
  createdAt: string
}

const SOURCE_BADGE: Record<string, string> = {
  telegram: "bg-sky-100 text-sky-800",
  email: "bg-violet-100 text-violet-800",
}

export default function Inbox() {
  const activeId = useSignal<string | null>(null)
  const draft = useSignal("")
  const newName = useSignal("")
  const aiBusy = useSignal(false)
  const aiError = useSignal("")
  const sending = useSignal(false)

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

  async function send() {
    if (!draft.value.trim() || !activeId.value || sending.value) return
    sending.value = true
    try {
      await fetch(`/api/inbox/channels/${activeId.value}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ content: draft.value }),
      })
      draft.value = ""
      queryClient.invalidateQueries({ queryKey: ["inbox", "messages"] })
      queryClient.invalidateQueries({ queryKey: ["inbox", "channels"] })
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
                </div>
              ))}
            </div>
            <div class="p-3 border-t border-sg-border bg-white">
              {aiError.value && <p class="text-xs text-sg-danger mb-1">{aiError.value}</p>}
              <div class="flex gap-2">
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
                  disabled={!draft.value.trim() || sending.value}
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
