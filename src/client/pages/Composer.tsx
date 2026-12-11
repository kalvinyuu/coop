import { useSignal, useSignalEffect } from "@preact/signals"
import { queryClient, useQuery } from "@shopg41/ui"
import { Wimp, exportImage } from "@shopg41/wimp"
import "@shopg41/wimp/style.css"
import { NETWORK_LABELS, NETWORK_COLORS } from "../lib/networks"

interface Account {
  id: string
  network: string
  handle: string
  meta: Record<string, unknown>
}

async function uploadFile(file: Blob, name: string): Promise<string> {
  const form = new FormData()
  form.set("file", file, name)
  const res = await fetch("/api/media/upload", {
    method: "POST",
    body: form,
    credentials: "include",
  })
  if (!res.ok) throw new Error("Upload failed")
  const json = await res.json()
  return json.url
}

export default function Composer() {
  const accountsQuery = useQuery<Account[]>(() => ({
    queryKey: ["accounts"],
    queryFn: async () => {
      const r = await fetch("/api/accounts", { credentials: "include" })
      return r.ok ? r.json() : []
    },
  }))
  const accounts = accountsQuery.data.value ?? []

  const content = useSignal("")
  const overrides = useSignal<Record<string, string>>({})
  const mediaUrls = useSignal<string[]>([])
  const selected = useSignal<Set<string>>(new Set())
  const publishAt = useSignal("")
  const busy = useSignal(false)
  const message = useSignal("")
  const wimpOpen = useSignal(false)
  const aiBusy = useSignal(false)
  const selectedInit = useSignal(false)

  useSignalEffect(() => {
    const rows = accountsQuery.data.value
    if (rows && !selectedInit.value) {
      selected.value = new Set(rows.map((a) => a.id))
      selectedInit.value = true
    }
  })

  const networksUsed = [
    ...new Set(accounts.filter((a) => selected.value.has(a.id)).map((a) => a.network)),
  ]

  async function pickFile(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    busy.value = true
    try {
      const url = await uploadFile(file, file.name)
      mediaUrls.value = [...mediaUrls.value, url]
    } catch (err) {
      message.value = String((err as Error).message)
    } finally {
      busy.value = false
      input.value = ""
    }
  }

  async function useWimpImage() {
    busy.value = true
    try {
      const blob = await exportImage("image/png")
      if (!blob) throw new Error("Canvas empty")
      const url = await uploadFile(blob, `wimp-${Date.now()}.png`)
      mediaUrls.value = [...mediaUrls.value, url]
      wimpOpen.value = false
    } catch (err) {
      message.value = String((err as Error).message)
    } finally {
      busy.value = false
    }
  }

  async function aiCaption() {
    const seed = content.value.trim() || prompt("Topic for the caption?") || ""
    if (!seed) return
    aiBusy.value = true
    message.value = ""
    try {
      const res = await fetch("/api/ai/caption", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          topic: seed,
          content: content.value,
          networks: networksUsed,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "AI request failed")
      const tags = (json.hashtags || []).map((h: string) => `#${h}`).join(" ")
      content.value = [json.caption || content.value, tags].filter(Boolean).join("\n\n")
    } catch (err) {
      message.value = String((err as Error).message)
    } finally {
      aiBusy.value = false
    }
  }

  async function submit(publishNow: boolean) {
    busy.value = true
    message.value = ""
    try {
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          content: content.value,
          mediaUrls: mediaUrls.value,
          overrides: Object.fromEntries(
            Object.entries(overrides.value)
              .filter(([, v]) => v.trim())
              .map(([k, v]) => [k, { content: v }]),
          ),
          accountIds: [...selected.value],
          publishAt:
            publishNow || !publishAt.value
              ? new Date().toISOString()
              : new Date(publishAt.value).toISOString(),
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed")
      content.value = ""
      overrides.value = {}
      mediaUrls.value = []
      publishAt.value = ""
      message.value = publishNow ? "Publishing… check Posts for status" : "Scheduled ✓"
      queryClient.invalidateQueries({ queryKey: ["posts"] })
    } catch (err) {
      message.value = String((err as Error).message)
    } finally {
      busy.value = false
    }
  }

  return (
    <div class="p-6 max-w-2xl">
      <h1 class="text-lg font-bold mb-4">Composer</h1>

      {accounts.length === 0 && (
        <p class="mb-4 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
          No connected accounts —{" "}
          <a href="/settings" class="underline">
            connect one in Settings
          </a>
          .
        </p>
      )}

      <textarea
        class="w-full border border-sg-border-strong rounded p-3 text-sm min-h-32 bg-white"
        placeholder="Write once, publish everywhere…"
        value={content.value}
        onInput={(e) => (content.value = (e.target as HTMLTextAreaElement).value)}
      />

      {networksUsed.length > 1 && (
        <div class="mt-2 flex gap-2">
          <span class="text-xs text-sg-muted py-1.5">per-network:</span>
          {networksUsed.map((n) => (
            <button
              key={n}
              class={`text-xs px-2 py-1 rounded ${NETWORK_COLORS[n] || "bg-sg-surface-muted"}`}
              onClick={() => {
                const v = overrides.value[n] ?? ""
                const next = prompt(`${n} version (empty = same as main)`, v)
                overrides.value = { ...overrides.value, [n]: next ?? "" }
              }}
            >
              {n}
              {overrides.value[n] ? " •" : ""}
            </button>
          ))}
        </div>
      )}

      <div class="mt-3 flex items-center gap-2 flex-wrap">
        <label class="text-xs bg-white border border-sg-border-strong rounded px-3 py-1.5 cursor-pointer hover:bg-sg-canvas">
          📎 Upload media
          <input type="file" class="hidden" accept="image/*,video/mp4" onChange={pickFile} />
        </label>
        <button
          class="text-xs bg-white border border-sg-border-strong rounded px-3 py-1.5 hover:bg-sg-canvas"
          onClick={() => (wimpOpen.value = true)}
        >
          🎨 Design in wimp
        </button>
        <button
          disabled={aiBusy.value}
          class="text-xs bg-violet-600 text-white rounded px-3 py-1.5 hover:bg-violet-700 disabled:opacity-50"
          onClick={aiCaption}
        >
          {aiBusy.value ? "…" : "✨ Generate caption"}
        </button>
        {(mediaUrls.value || []).map((url) => (
          <span key={url} class="text-xs text-sg-muted truncate max-w-40">
            {url.split("/").pop()}
          </span>
        ))}
      </div>

      <div class="mt-4 space-y-1">
        {accounts.map((a) => (
          <label key={a.id} class="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.value.has(a.id)}
              onChange={(e) => {
                const next = new Set(selected.value)
                if ((e.target as HTMLInputElement).checked) next.add(a.id)
                else next.delete(a.id)
                selected.value = next
              }}
            />
            <span class={`px-1.5 py-0.5 rounded text-xs ${NETWORK_COLORS[a.network] || ""}`}>
              {NETWORK_LABELS[a.network] || a.network}
            </span>
            <span class="text-sg-muted">{a.handle}</span>
            {a.meta?.nickname && <span class="text-xs text-sg-muted">{a.meta.nickname}</span>}
          </label>
        ))}
      </div>

      <div class="mt-4 flex items-center gap-2">
        <input
          type="datetime-local"
          class="border border-sg-border-strong rounded px-2 py-1.5 text-sm"
          value={publishAt.value}
          onInput={(e) => (publishAt.value = (e.target as HTMLInputElement).value)}
        />
        <button
          disabled={busy.value || selected.value.size === 0}
          class="bg-sg-primary text-white rounded px-4 py-1.5 text-sm hover:bg-sg-primary-hover disabled:opacity-50"
          onClick={() => submit(false)}
        >
          {busy.value ? "…" : "Schedule"}
        </button>
        <button
          disabled={busy.value || selected.value.size === 0}
          class="bg-amber-500 text-white rounded px-4 py-1.5 text-sm font-medium hover:bg-amber-600 disabled:opacity-50"
          onClick={() => submit(true)}
        >
          {busy.value ? "…" : "Publish now"}
        </button>
      </div>

      {message.value && <p class="mt-3 text-sm text-sg-muted">{message.value}</p>}

      {wimpOpen.value && (
        <div class="fixed inset-0 z-50 bg-neutral-900/90 flex flex-col">
          <div class="flex items-center justify-between px-4 py-2 bg-neutral-800 text-white">
            <span class="text-sm font-medium">wimp — design your post image</span>
            <div class="flex gap-2">
              <button
                class="bg-amber-500 rounded px-3 py-1 text-xs hover:bg-amber-600"
                onClick={useWimpImage}
                disabled={busy.value}
              >
                {busy.value ? "…" : "Use image"}
              </button>
              <button
                class="bg-neutral-600 rounded px-3 py-1 text-xs hover:bg-neutral-500"
                onClick={() => (wimpOpen.value = false)}
              >
                Close
              </button>
            </div>
          </div>
          <div class="flex-1 overflow-hidden">
            <Wimp onSaveImage={async (file) => ({ url: await uploadFile(file, file.name) })} />
          </div>
        </div>
      )}
    </div>
  )
}
