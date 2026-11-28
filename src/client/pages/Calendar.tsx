import { useSignalEffect } from "@preact/signals"
import { useQuery } from "@shopg41/ui"
import { NETWORK_LABELS, NETWORK_COLORS, STATUS_COLORS } from "../lib/networks"

interface Target {
  id: string
  network: string
  status: string
  error: string | null
}

interface Post {
  id: string
  content: string
  mediaUrls: string[] | null
  status: string
  publishAt: string | null
  createdAt: string
  targets: Target[]
}

export default function Calendar() {
  const query = useQuery<Post[]>(() => ({
    queryKey: ["posts"],
    queryFn: async () => {
      const res = await fetch("/api/posts", { credentials: "include" })
      return res.ok ? res.json() : []
    },
  }))

  useSignalEffect(() => {
    const t = setInterval(() => query.refetch(), 30_000)
    return () => clearInterval(t)
  })

  const posts = (query.data.value ?? []).filter((p) => p.publishAt)

  const byDay = new Map<string, Post[]>()
  for (const p of posts) {
    const day = (p.publishAt || "").slice(0, 10)
    if (!byDay.has(day)) byDay.set(day, [])
    byDay.get(day)!.push(p)
  }
  const days = [...byDay.keys()].sort()

  return (
    <div class="p-6 max-w-3xl">
      <h1 class="text-lg font-bold mb-4">Scheduled</h1>
      {days.length === 0 && <p class="text-sm text-sg-muted">Nothing scheduled yet.</p>}
      {days.map((day) => (
        <div key={day} class="mb-4">
          <div class="text-sm font-semibold text-sg-text mb-2">
            {new Date(day + "T00:00:00").toLocaleDateString(undefined, {
              weekday: "long",
              month: "short",
              day: "numeric",
            })}
          </div>
          <div class="space-y-2">
            {byDay.get(day)!.map((p) => (
              <div key={p.id} class="bg-white border border-sg-border rounded p-3">
                <div class="flex items-center gap-2 text-xs mb-1">
                  <span class="text-sg-muted">
                    {p.publishAt
                      ? new Date(p.publishAt).toLocaleTimeString(undefined, {
                          hour: "2-digit",
                          minute: "2-digit",
                        })
                      : ""}
                  </span>
                  <span class={`px-1.5 py-0.5 rounded ${STATUS_COLORS[p.status] || ""}`}>
                    {p.status}
                  </span>
                </div>
                <p class="text-sm line-clamp-2">{p.content || "(media only)"}</p>
                <div class="mt-1 flex gap-1 flex-wrap">
                  {p.targets.map((t) => (
                    <span
                      key={t.id}
                      class={`px-1.5 py-0.5 rounded text-xs ${NETWORK_COLORS[t.network] || "bg-sg-surface-muted"}`}
                      title={t.error || t.status}
                    >
                      {NETWORK_LABELS[t.network] || t.network}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
