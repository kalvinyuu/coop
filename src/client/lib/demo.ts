import { authLoading, user } from "../stores/auth"

// Signed-out visitors get a working, populated workspace instead of empty
// lists: the same fetch the app already makes is answered locally with sample
// data. Once a real session exists (`user.value`), nothing is intercepted and
// the app talks to the server as normal. The `/api/auth/*` endpoints are always
// passed through so signing in still works.
//
// Writes return a plausible success so the UI's optimistic flows stay usable.
// Nothing is persisted, so a reload resets the demo.

const demo = () => !authLoading.value && !user.value

function json(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })
}

const now = Date.now()
const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString()

const DEMO_UPLOAD_URL =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f59e0b"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs><rect width="800" height="600" fill="url(#g)"/><text x="400" y="310" font-family="sans-serif" font-size="48" font-weight="bold" fill="#fff" text-anchor="middle">The Coop</text></svg>`,
  )

const ACCOUNTS = [
  { id: "demo-x", network: "x", handle: "@coop", meta: {} },
  { id: "demo-ig", network: "instagram", handle: "@coop", meta: {} },
  { id: "demo-fb", network: "facebook", handle: "The Coop Studio", meta: {} },
]

const TARGETS = [
  {
    id: "t1",
    network: "x",
    status: "published",
    error: null,
    externalPostId: "demo-1",
    publishedAt: iso(-3 * 3600_000),
  },
  {
    id: "t2",
    network: "instagram",
    status: "failed",
    error: "Instagram: token expired",
    externalPostId: null,
    publishedAt: null,
  },
]

const POSTS = [
  {
    id: "p1",
    content: "New drop: the autumn collection is live 🍂",
    mediaUrls: [DEMO_UPLOAD_URL],
    status: "scheduled",
    publishAt: iso(26 * 3600_000),
    createdAt: iso(-3600_000),
    targets: [
      { id: "p1t1", network: "x", status: "scheduled", error: null },
      { id: "p1t2", network: "instagram", status: "scheduled", error: null },
    ],
  },
  {
    id: "p2",
    content: "Behind the scenes of today's shoot.",
    mediaUrls: null,
    status: "published",
    publishAt: iso(-3 * 3600_000),
    createdAt: iso(-4 * 3600_000),
    targets: TARGETS,
  },
  {
    id: "p3",
    content: "Weekend giveaway — tag a friend to win.",
    mediaUrls: null,
    status: "failed",
    publishAt: null,
    createdAt: iso(-30 * 3600_000),
    targets: [
      {
        id: "p3t1",
        network: "facebook",
        status: "failed",
        error: "Facebook: rate limited",
        externalPostId: null,
        publishedAt: null,
      },
    ],
  },
]

const CHANNELS = [
  {
    id: "c1",
    name: "Support",
    type: "telegram",
    source: "telegram",
    lastMessage: "Where is my order?",
    unread: 2,
  },
  {
    id: "c2",
    name: "Newsletter replies",
    type: "email",
    source: "email",
    lastMessage: "Loved the last issue!",
    unread: 0,
  },
  {
    id: "c3",
    name: "General",
    type: null,
    source: "native",
    lastMessage: "Welcome aboard 👋",
    unread: 0,
  },
]

const MESSAGES = [
  {
    id: "m1",
    userId: null,
    senderName: "Ada",
    content: "Hi! I ordered the autumn bundle last week.",
    source: "telegram",
    createdAt: iso(-2 * 3600_000),
  },
  {
    id: "m2",
    userId: "demo-user",
    senderName: "You",
    content: "Thanks Ada — let me check that for you.",
    source: "native",
    createdAt: iso(-90 * 60_000),
  },
  {
    id: "m3",
    userId: null,
    senderName: "Ada",
    content: "Where is my order?",
    source: "telegram",
    createdAt: iso(-10 * 60_000),
  },
]

function pathOf(url: string): string {
  const i = url.indexOf("/api/")
  return (i >= 0 ? url.slice(i) : url).split("?")[0]
}

function handler(url: string, method: string): unknown | undefined {
  const path = pathOf(url)
  if (path === "/api/accounts") {
    if (method === "GET") return ACCOUNTS
    if (/^\/api\/accounts\/[^/]+$/.test(path) && method === "DELETE") return { ok: true }
  }
  if (path === "/api/posts") {
    if (method === "GET") return POSTS
    if (method === "POST") return { id: "demo-new", status: "draft" }
  }
  if (/^\/api\/posts\/[^/]+\/(publish|retry)$/.test(path)) return { ok: true }
  if (/^\/api\/posts\/[^/]+$/.test(path) && method === "DELETE") return { ok: true }
  if (path === "/api/media/upload") return { url: DEMO_UPLOAD_URL }
  if (path === "/api/ai/caption") return { caption: "A fresh take for your feed ✨ #coop" }
  if (path === "/api/ai/reply")
    return {
      reply: "Thanks for reaching out! Your order is on its way and should arrive in 2–3 days.",
    }
  if (path === "/api/inbox/channels") {
    if (method === "GET") return CHANNELS
    if (method === "POST") return { id: "c-new", name: "New channel" }
  }
  if (/^\/api\/inbox\/channels\/[^/]+\/messages$/.test(path)) {
    return method === "GET" ? MESSAGES : { ok: true }
  }
  return undefined
}

/** Answer the app's `/api` reads with demo data while there is no session. */
export function installDemoFetch(): void {
  if (typeof window === "undefined") return
  const original = window.fetch.bind(window)
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase()
      if (demo() && url.includes("/api/") && !url.includes("/api/auth/")) {
        const result = handler(url, method)
        if (result !== undefined) return Promise.resolve(json(result))
      }
    } catch {
      // fall through to the real fetch
    }
    return original(input as RequestInfo | URL, init)
  }) as typeof fetch
}
