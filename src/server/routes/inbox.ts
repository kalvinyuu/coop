import { randomUUID } from "node:crypto"
import { Hono } from "hono"
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { db } from "../auth/index.js"
import { getUserId, getTenantId } from "../lib/auth.js"

const { chatChannels, chatChannelMembers, chatMessages, chatLastRead, user } = schema

const inbox = new Hono()

async function requireMember(channelId: string, userId: string) {
  const [member] = await db
    .select()
    .from(chatChannelMembers)
    .where(and(eq(chatChannelMembers.channelId, channelId), eq(chatChannelMembers.userId, userId)))
  return !!member
}

inbox.get("/channels", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const memberships = await db
    .select({ channelId: chatChannelMembers.channelId })
    .from(chatChannelMembers)
    .where(eq(chatChannelMembers.userId, userId))
  const ids = memberships.map((m) => m.channelId)
  if (!ids.length) return c.json([])
  const channels = await db
    .select()
    .from(chatChannels)
    .where(inArray(chatChannels.id, ids))
    .orderBy(desc(chatChannels.updatedAt))
  const lastMessages = await db
    .select({
      channelId: chatMessages.channelId,
      content: chatMessages.content,
      senderName: chatMessages.senderName,
      createdAt: chatMessages.createdAt,
    })
    .from(chatMessages)
    .where(inArray(chatMessages.channelId, ids))
    .orderBy(desc(chatMessages.createdAt))
  const reads = await db.select().from(chatLastRead).where(eq(chatLastRead.userId, userId))
  return c.json(
    channels.map((ch) => {
      const last = lastMessages.find((m) => m.channelId === ch.id)
      const read = reads.find((r) => r.channelId === ch.id)
      const unread = lastMessages.filter(
        (m) =>
          m.channelId === ch.id &&
          (!read || (m.createdAt && read.lastReadAt && m.createdAt > read.lastReadAt)),
      ).length
      return {
        ...ch,
        lastMessage: last?.content ?? null,
        lastMessageAt: last?.createdAt ?? null,
        unread,
      }
    }),
  )
})

inbox.post("/channels", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const { name } = await c.req.json<{ name?: string }>()
  if (!name?.trim()) return c.json({ error: "Name required" }, 400)
  const id = randomUUID()
  await db.insert(chatChannels).values({
    id,
    name: name.trim(),
    type: "channel",
    source: "native",
    createdBy: userId,
    tenantId: getTenantId(c),
  })
  await db.insert(chatChannelMembers).values({ channelId: id, userId, tenantId: getTenantId(c)! })
  return c.json({ id }, 201)
})

// start (or return existing) direct message with another user
inbox.post("/dm", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const { userId: other } = await c.req.json<{ userId?: string }>()
  if (!other || other === userId) return c.json({ error: "Invalid user" }, 400)
  const mine = await db
    .select({ channelId: chatChannelMembers.channelId })
    .from(chatChannelMembers)
    .where(eq(chatChannelMembers.userId, userId))
  for (const { channelId } of mine) {
    const [ch] = await db
      .select()
      .from(chatChannels)
      .where(and(eq(chatChannels.id, channelId), eq(chatChannels.type, "dm")))
    if (!ch) continue
    const members = await db
      .select()
      .from(chatChannelMembers)
      .where(eq(chatChannelMembers.channelId, channelId))
    if (members.length === 2 && members.some((m) => m.userId === other)) {
      return c.json({ id: channelId })
    }
  }
  const id = randomUUID()
  const [otherUser] = await db.select().from(user).where(eq(user.id, other))
  await db.insert(chatChannels).values({
    id,
    name: otherUser?.name || otherUser?.email || "dm",
    type: "dm",
    source: "native",
    createdBy: userId,
    tenantId: getTenantId(c),
  })
  await db.insert(chatChannelMembers).values([
    { channelId: id, userId, tenantId: getTenantId(c)! },
    { channelId: id, userId: other, tenantId: getTenantId(c)! },
  ])
  return c.json({ id }, 201)
})

inbox.get("/users", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const rows = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(ne(user.id, userId))
    .limit(100)
  return c.json(rows)
})

inbox.get("/channels/:id/messages", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const channelId = c.req.param("id")
  if (!(await requireMember(channelId, userId))) {
    return c.json({ error: "Forbidden" }, 403)
  }
  const messages = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.channelId, channelId))
    .orderBy(asc(chatMessages.createdAt))
    .limit(500)
  // mark read
  await db
    .insert(chatLastRead)
    .values({ userId, channelId, lastReadAt: new Date() })
    .onConflictDoUpdate({
      target: [chatLastRead.userId, chatLastRead.channelId],
      set: { lastReadAt: new Date() },
    })
  return c.json(messages)
})

inbox.post("/channels/:id/messages", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const channelId = c.req.param("id")
  if (!(await requireMember(channelId, userId))) {
    return c.json({ error: "Forbidden" }, 403)
  }
  const { content } = await c.req.json<{ content?: string }>()
  if (!content?.trim()) return c.json({ error: "Content required" }, 400)
  const [message] = await db
    .insert(chatMessages)
    .values({
      id: randomUUID(),
      channelId,
      userId,
      content: content.trim(),
      source: "native",
      tenantId: getTenantId(c),
    })
    .returning()
  await db.update(chatChannels).set({ updatedAt: new Date() }).where(eq(chatChannels.id, channelId))
  return c.json(message, 201)
})

export default inbox
