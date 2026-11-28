import { useSignalEffect } from "@preact/signals"
import { queryClient, useQuery } from "@shopg41/ui"
import { NETWORK_LABELS, NETWORK_COLORS, STATUS_COLORS } from "../lib/networks"

interface Target {
  id: string
  network: string
  status: string
  error: string | null
  externalPostId: string | null
  publishedAt: string | null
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

export default function Posts() {
  const query = useQuery<Post[]>(() => ({
    queryKey: ["posts"],
    queryFn: async () => {
      const res = await fetch("/api/posts", { credentials: "include" })
      return res.ok ? res.json() : []
    },
  }))

  const workspaceQuery = useQuery<{ role: string } | null>(() => ({
    queryKey: ["workspace"],
    queryFn: async () => {
      const res = await fetch("/api/workspace", { credentials: "include" })
      return res.ok ? res.json() : null
    },
  }))

  useSignalEffect(() => {
    const t = setInterval(() => query.refetch(), 15_000)
    return () => clearInterval(t)
  })

  const posts = query.data.value ?? []
  const canApprove = (workspaceQuery.data.value?.role ?? "editor") !== "editor"

  async function action(id: string, verb: "publish" | "retry" | "approve" | "reject") {
    await fetch(`/api/posts/${id}/${verb}`, {
      method: "POST",
      credentials: "include",
    })
    queryClient.invalidateQueries({ queryKey: ["posts"] })
  }

  async function remove(id: string) {
    await fetch(`/api/posts/${id}`, { method: "DELETE", credentials: "include" })
    queryClient.invalidateQueries({ queryKey: ["posts"] })
  }

  return (
    <div class="p-6 max-w-3xl">
      <h1 class="text-lg font-bold mb-4">Posts</h1>
      {posts.length === 0 && <p class="text-sm text-sg-muted">No posts yet.</p>}
      <div class="space-y-3">
        {posts.map((p) => (
          <div key={p.id} class="bg-white border border-sg-border rounded p-4">
            <div class="flex items-start justify-between gap-4">
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 mb-1 text-xs">
                  <span class={`px-1.5 py-0.5 rounded ${STATUS_COLORS[p.status] || ""}`}>
                    {p.status}
                  </span>
                  <span class="text-sg-muted">{new Date(p.createdAt).toLocaleString()}</span>
                </div>
                <p class="text-sm whitespace-pre-wrap">{p.content || "(media only)"}</p>
                {p.mediaUrls && p.mediaUrls.length > 0 && (
                  <p class="text-xs text-sg-muted mt-1">{p.mediaUrls.length} media file(s)</p>
                )}
                <div class="mt-2 space-y-1">
                  {p.targets.map((t) => (
                    <div key={t.id} class="flex items-center gap-2 text-xs">
                      <span
                        class={`px-1.5 py-0.5 rounded ${NETWORK_COLORS[t.network] || "bg-sg-surface-muted"}`}
                      >
                        {NETWORK_LABELS[t.network] || t.network}
                      </span>
                      <span class={`px-1.5 py-0.5 rounded ${STATUS_COLORS[t.status] || ""}`}>
                        {t.status}
                      </span>
                      {t.error && (
                        <span class="text-sg-danger truncate max-w-96" title={t.error}>
                          {t.error}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
              <div class="flex flex-col gap-1 text-xs">
                {p.status === "pending_approval" && canApprove && (
                  <>
                    <button
                      class="text-green-700 hover:underline"
                      onClick={() => action(p.id, "approve")}
                    >
                      approve
                    </button>
                    <button
                      class="text-sg-danger hover:underline"
                      onClick={() => action(p.id, "reject")}
                    >
                      reject
                    </button>
                  </>
                )}
                {["draft", "scheduled", "failed", "rejected"].includes(p.status) && (
                  <button
                    class="text-amber-700 hover:underline"
                    onClick={() => action(p.id, "publish")}
                  >
                    publish
                  </button>
                )}
                {p.targets.some((t) => t.status === "failed") && (
                  <button
                    class="text-blue-700 hover:underline"
                    onClick={() => action(p.id, "retry")}
                  >
                    retry failed
                  </button>
                )}
                <button class="text-sg-danger hover:underline" onClick={() => remove(p.id)}>
                  delete
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
