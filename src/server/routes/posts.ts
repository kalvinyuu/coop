import { randomUUID } from "node:crypto"
import { Hono } from "hono"
import { and, desc, eq, inArray } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { db } from "../auth/index.js"
import { getUserId, getWorkspace } from "../lib/auth.js"
import { canApprove, statusOnSchedule } from "../lib/approval.js"
import { kick } from "../lib/poller.js"
import { isVideoUrl } from "../providers/types.js"

const { socialPosts, socialPostTargets, socialAccounts } = schema

const posts = new Hono()

posts.get("/", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const rows = await db
    .select()
    .from(socialPosts)
    .where(eq(socialPosts.tenantId, ws.tenantId))
    .orderBy(desc(socialPosts.createdAt))
    .limit(100)
  const ids = rows.map((r) => r.id)
  const targets = ids.length
    ? await db.select().from(socialPostTargets).where(inArray(socialPostTargets.postId, ids))
    : []
  return c.json(
    rows.map((post) => ({
      ...post,
      targets: targets.filter((t) => t.postId === post.id),
    })),
  )
})

posts.post("/", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const body = await c.req.json<{
    content?: string
    mediaUrls?: string[]
    overrides?: Record<string, { content?: string }>
    accountIds?: string[]
    publishAt?: string
  }>()
  if (!body.content?.trim() && !body.mediaUrls?.length) {
    return c.json({ error: "Content or media required" }, 400)
  }
  if (!body.accountIds?.length) {
    return c.json({ error: "Select at least one account" }, 400)
  }
  const accountRows = await db
    .select()
    .from(socialAccounts)
    .where(
      and(eq(socialAccounts.tenantId, ws.tenantId), inArray(socialAccounts.id, body.accountIds)),
    )
  if (!accountRows.length) {
    return c.json({ error: "No valid accounts" }, 400)
  }
  if (
    accountRows.some((a) => a.network === "youtube") &&
    !(body.mediaUrls || []).some(isVideoUrl)
  ) {
    return c.json({ error: "YouTube needs a video attachment" }, 400)
  }
  const publishAt = body.publishAt ? new Date(body.publishAt) : null
  const status = publishAt ? statusOnSchedule(ws.role) : "draft"
  const id = randomUUID()
  await db.insert(socialPosts).values({
    id,
    userId,
    tenantId: ws.tenantId,
    content: body.content?.trim() || "",
    mediaUrls: body.mediaUrls || [],
    overrides: body.overrides || {},
    status,
    publishAt,
  })
  await db.insert(socialPostTargets).values(
    accountRows.map((a) => ({
      id: randomUUID(),
      postId: id,
      accountId: a.id,
      network: a.network,
      status: "pending",
      tenantId: ws.tenantId,
    })),
  )
  if (status === "scheduled" && publishAt! <= new Date()) {
    kick() // publish now — runs in background
  }
  return c.json({ id, status }, 201)
})

posts.patch("/:id", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const [post] = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, c.req.param("id")), eq(socialPosts.tenantId, ws.tenantId)))
  if (!post) return c.json({ error: "Not found" }, 404)
  if (!["draft", "pending_approval", "rejected", "scheduled"].includes(post.status)) {
    return c.json({ error: `Cannot edit a ${post.status} post` }, 400)
  }
  const body = await c.req.json<{
    content?: string
    mediaUrls?: string[]
    overrides?: Record<string, { content?: string }>
    accountIds?: string[]
    publishAt?: string | null
  }>()
  const publishAt =
    body.publishAt === undefined ? post.publishAt : body.publishAt ? new Date(body.publishAt) : null
  const mediaUrls = body.mediaUrls ?? post.mediaUrls ?? []
  const networks = body.accountIds
    ? (
        await db
          .select({ network: socialAccounts.network })
          .from(socialAccounts)
          .where(
            and(
              eq(socialAccounts.tenantId, ws.tenantId),
              inArray(socialAccounts.id, body.accountIds),
            ),
          )
      ).map((a) => a.network)
    : (
        await db
          .select({ network: socialPostTargets.network })
          .from(socialPostTargets)
          .where(eq(socialPostTargets.postId, post.id))
      ).map((t) => t.network)
  if (networks.includes("youtube") && !mediaUrls.some(isVideoUrl)) {
    return c.json({ error: "YouTube needs a video attachment" }, 400)
  }
  await db
    .update(socialPosts)
    .set({
      content: body.content?.trim() ?? post.content,
      mediaUrls: body.mediaUrls ?? post.mediaUrls,
      overrides: body.overrides ?? post.overrides,
      publishAt,
      status: publishAt ? statusOnSchedule(ws.role) : "draft",
      // Any edit invalidates a prior approval.
      approvedBy: null,
      approvedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id))
  if (body.accountIds) {
    const accountRows = await db
      .select()
      .from(socialAccounts)
      .where(
        and(eq(socialAccounts.tenantId, ws.tenantId), inArray(socialAccounts.id, body.accountIds)),
      )
    await db.delete(socialPostTargets).where(eq(socialPostTargets.postId, post.id))
    await db.insert(socialPostTargets).values(
      accountRows.map((a) => ({
        id: randomUUID(),
        postId: post.id,
        accountId: a.id,
        network: a.network,
        status: "pending",
        tenantId: ws.tenantId,
      })),
    )
  }
  return c.json({ ok: true })
})

posts.post("/:id/publish", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const [post] = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, c.req.param("id")), eq(socialPosts.tenantId, ws.tenantId)))
  if (!post) return c.json({ error: "Not found" }, 404)
  if (!["draft", "scheduled", "failed", "rejected"].includes(post.status)) {
    return c.json({ error: `Cannot publish a ${post.status} post` }, 400)
  }
  const status = statusOnSchedule(ws.role)
  await db
    .update(socialPosts)
    .set({ status, publishAt: new Date(), updatedAt: new Date() })
    .where(eq(socialPosts.id, post.id))
  await db
    .update(socialPostTargets)
    .set({ status: "pending", error: null })
    .where(eq(socialPostTargets.postId, post.id))
  if (status === "scheduled") kick()
  return c.json({ ok: true, status })
})

posts.post("/:id/approve", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  if (!canApprove(ws.role)) return c.json({ error: "Forbidden" }, 403)
  const [post] = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, c.req.param("id")), eq(socialPosts.tenantId, ws.tenantId)))
  if (!post) return c.json({ error: "Not found" }, 404)
  if (post.status !== "pending_approval") {
    return c.json({ error: `Cannot approve a ${post.status} post` }, 400)
  }
  // Keep a future slot; publish immediately if the requested time has passed.
  const publishAt = post.publishAt && post.publishAt > new Date() ? post.publishAt : new Date()
  await db
    .update(socialPosts)
    .set({
      status: "scheduled",
      publishAt,
      approvedBy: userId,
      approvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id))
  if (publishAt <= new Date()) kick()
  return c.json({ ok: true })
})

posts.post("/:id/reject", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  if (!canApprove(ws.role)) return c.json({ error: "Forbidden" }, 403)
  const [post] = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, c.req.param("id")), eq(socialPosts.tenantId, ws.tenantId)))
  if (!post) return c.json({ error: "Not found" }, 404)
  if (post.status !== "pending_approval") {
    return c.json({ error: `Cannot reject a ${post.status} post` }, 400)
  }
  await db
    .update(socialPosts)
    .set({
      status: "rejected",
      approvedBy: userId,
      approvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id))
  return c.json({ ok: true })
})

posts.post("/:id/retry", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const [post] = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, c.req.param("id")), eq(socialPosts.tenantId, ws.tenantId)))
  if (!post) return c.json({ error: "Not found" }, 404)
  if (post.status === "pending_approval") {
    return c.json({ error: "This post is waiting for approval" }, 400)
  }
  // only reset failed targets; published ones stay
  await db
    .update(socialPostTargets)
    .set({ status: "pending", error: null })
    .where(and(eq(socialPostTargets.postId, post.id), eq(socialPostTargets.status, "failed")))
  await db
    .update(socialPosts)
    .set({ status: "publishing", updatedAt: new Date() })
    .where(eq(socialPosts.id, post.id))
  kick()
  return c.json({ ok: true })
})

posts.delete("/:id", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  await db
    .delete(socialPosts)
    .where(and(eq(socialPosts.id, c.req.param("id")), eq(socialPosts.tenantId, ws.tenantId)))
  return c.json({ ok: true })
})

export default posts
