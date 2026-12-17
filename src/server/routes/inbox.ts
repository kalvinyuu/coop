import { randomUUID } from "node:crypto"
import { Hono } from "hono"
import { and, asc, desc, eq, inArray, isNotNull, ne, or } from "drizzle-orm"
import { schema, withTenant } from "@shopg41/db"
import { keyFromPublicUrl } from "@shopg41/media"
import { db } from "../auth/index.js"
import { getUserId, getTenantId, getWorkspace } from "../lib/auth.js"
import { decryptJson } from "../lib/crypto.js"
import { rehostUrl } from "../lib/attachments.js"
import { getProvider } from "../providers/index.js"
import { getMatrixBridge, sendMatrixMessages } from "../lib/matrix.js"
import { getDiscordBridge, sendDiscordMessage } from "../lib/discord.js"
import { sendTelegram } from "../lib/telegram.js"
import type { Credential, DmAttachment, IncomingDm, SentDm } from "../providers/types.js"

const { chatChannels, chatChannelMembers, chatMessages, chatLastRead, socialAccounts, user } =
  schema

const inbox = new Hono()

inbox.get("/channels", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const memberships = await db
    .select({ channelId: chatChannelMembers.channelId })
    .from(chatChannelMembers)
    .where(eq(chatChannelMembers.userId, userId))
  const memberIds = memberships.map((m) => m.channelId)
  const tenantChannels = and(
    eq(chatChannels.tenantId, ws.tenantId),
    isNotNull(chatChannels.foreignId),
    ne(chatChannels.source, "native"),
  )
  const channels = await db
    .select()
    .from(chatChannels)
    .where(
      memberIds.length ? or(inArray(chatChannels.id, memberIds), tenantChannels) : tenantChannels,
    )
    .orderBy(desc(chatChannels.updatedAt))
  const ids = channels.map((ch) => ch.id)
  const lastMessages = ids.length
    ? await db
        .select({
          channelId: chatMessages.channelId,
          content: chatMessages.content,
          senderName: chatMessages.senderName,
          createdAt: chatMessages.createdAt,
        })
        .from(chatMessages)
        .where(inArray(chatMessages.channelId, ids))
        .orderBy(desc(chatMessages.createdAt))
    : []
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
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const channelId = c.req.param("id")
  const [channel] = await db.select().from(chatChannels).where(eq(chatChannels.id, channelId))
  if (!channel) return c.json({ error: "Not found" }, 404)
  const [member] = await db
    .select()
    .from(chatChannelMembers)
    .where(and(eq(chatChannelMembers.channelId, channelId), eq(chatChannelMembers.userId, userId)))
  const allowed =
    !!member ||
    (channel.source !== "native" && channel.tenantId != null && channel.tenantId === ws.tenantId)
  if (!allowed) return c.json({ error: "Forbidden" }, 403)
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
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const channelId = c.req.param("id")
  const [channel] = await db.select().from(chatChannels).where(eq(chatChannels.id, channelId))
  if (!channel) return c.json({ error: "Not found" }, 404)
  const [member] = await db
    .select()
    .from(chatChannelMembers)
    .where(and(eq(chatChannelMembers.channelId, channelId), eq(chatChannelMembers.userId, userId)))
  const allowed =
    !!member ||
    (channel.source !== "native" && channel.tenantId != null && channel.tenantId === ws.tenantId)
  if (!allowed) return c.json({ error: "Forbidden" }, 403)
  const body = await c.req.json<{
    content?: string
    attachments?: { url?: string; name?: string; contentType?: string }[]
  }>()
  const text = body.content?.trim() ?? ""
  // Only media this app uploaded (R2) is accepted: the server fetches it to
  // relay to Discord, so an arbitrary tenant URL would be an SSRF vector.
  const attachments: DmAttachment[] = (body.attachments ?? [])
    .filter((a) => a.url && keyFromPublicUrl(a.url))
    .slice(0, 4)
    .map((a) => ({ url: a.url!, name: a.name, contentType: a.contentType }))
  if (!text && !attachments.length) return c.json({ error: "Content required" }, 400)

  let source = "native"
  let sent: SentDm[] | null = null
  if (channel.source === "matrix" && channel.foreignId) {
    const bridge = await getMatrixBridge(ws.tenantId)
    if (!bridge) return c.json({ error: "Matrix bridge is not connected" }, 400)
    try {
      source = "matrix"
      sent = await sendMatrixMessages(bridge, channel.foreignId, text, attachments)
    } catch (err) {
      return c.json({ error: String((err as Error).message || err) }, 502)
    }
  } else if (channel.source === "discord" && channel.foreignId) {
    const bridge = await getDiscordBridge(ws.tenantId)
    if (!bridge) return c.json({ error: "Discord bridge is not connected" }, 400)
    try {
      source = "discord"
      const messageId = await sendDiscordMessage(bridge, channel.foreignId, text, attachments)
      sent = [{ externalId: messageId, content: text, attachments }]
    } catch (err) {
      return c.json({ error: String((err as Error).message || err) }, 502)
    }
  } else if (channel.source === "telegram" && channel.foreignId) {
    try {
      source = "telegram"
      sent = await sendTelegram(channel.foreignId, text, attachments)
    } catch (err) {
      return c.json({ error: String((err as Error).message || err) }, 502)
    }
  } else if (channel.socialAccountId && channel.foreignId) {
    const [account] = await db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, channel.socialAccountId))
    const provider = account && getProvider(account.network)
    if (!account || !provider?.sendDm) {
      return c.json({ error: `Sending to ${channel.source} is not supported` }, 400)
    }
    try {
      source = account.network
      sent = await provider.sendDm({
        conversationId: channel.foreignId,
        text,
        credential: decryptJson<Credential>(account.credential),
        meta: account.meta || {},
        attachments,
      })
    } catch (err) {
      // Surface the network's own reason (24h window, blocked, etc.)
      return c.json({ error: String((err as Error).message || err) }, 502)
    }
  }

  const outgoing: { externalId: string | null; content: string; attachments: DmAttachment[] }[] =
    sent ?? [{ externalId: null, content: text, attachments }]
  const inserted = []
  for (const item of outgoing) {
    const [message] = await db
      .insert(chatMessages)
      .values({
        id: randomUUID(),
        channelId,
        userId,
        content: item.content,
        attachments: item.attachments,
        source,
        foreignId: item.externalId ? `${source}:${item.externalId}` : null,
        tenantId: getTenantId(c),
      })
      .onConflictDoNothing()
      .returning()
    if (message) inserted.push(message)
  }
  await db.update(chatChannels).set({ updatedAt: new Date() }).where(eq(chatChannels.id, channelId))
  return c.json(inserted.length === 1 ? inserted[0] : inserted, 201)
})

// X has no usable webhook for BYOK apps (Account Activity needs OAuth 1.0a), so
// the inbox pulls the last page of DM events when the client asks.
inbox.post("/sync", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const accounts = await db
    .select()
    .from(socialAccounts)
    .where(and(eq(socialAccounts.tenantId, ws.tenantId), eq(socialAccounts.network, "x")))
  const provider = getProvider("x")
  if (!provider?.syncDms) return c.json({ imported: 0, errors: ["X sync unavailable"] })

  let imported = 0
  const errors: string[] = []
  for (const account of accounts) {
    try {
      const events = await provider.syncDms(decryptJson<Credential>(account.credential), {
        ...account.meta,
        selfId: account.externalId,
      })
      const rehosted = await Promise.all(
        events.map(async (event) => ({
          ...event,
          attachments: await Promise.all(
            event.attachments.map((attachment) =>
              rehostUrl(account.tenantId, attachment.url, attachment.name, attachment.contentType),
            ),
          ),
        })),
      )
      imported += await withTenant(ws.tenantId, () => importDms(account, rehosted))
    } catch (err) {
      errors.push(`${account.handle}: ${String((err as Error).message || err)}`)
    }
  }
  return c.json({ imported, errors })
})

async function importDms(
  account: typeof socialAccounts.$inferSelect,
  events: IncomingDm[],
): Promise<number> {
  let imported = 0
  for (const event of events) {
    if (!event.text && !event.attachments.length) continue
    const [existing] = await db
      .select({ id: chatChannels.id })
      .from(chatChannels)
      .where(
        and(
          eq(chatChannels.tenantId, account.tenantId!),
          eq(chatChannels.source, "x"),
          eq(chatChannels.foreignId, event.conversationId),
        ),
      )
      .limit(1)
    let channelId = existing?.id
    if (!channelId) {
      channelId = randomUUID()
      await db
        .insert(chatChannels)
        .values({
          id: channelId,
          name: event.senderName,
          type: "dm",
          source: "x",
          foreignId: event.conversationId,
          socialAccountId: account.id,
          createdBy: account.userId,
          tenantId: account.tenantId,
        })
        .onConflictDoNothing()
      const [created] = await db
        .select({ id: chatChannels.id })
        .from(chatChannels)
        .where(
          and(
            eq(chatChannels.tenantId, account.tenantId!),
            eq(chatChannels.source, "x"),
            eq(chatChannels.foreignId, event.conversationId),
          ),
        )
        .limit(1)
      channelId = created?.id
      if (!channelId) continue
    }
    const inserted = await db
      .insert(chatMessages)
      .values({
        id: randomUUID(),
        channelId,
        userId: event.fromSelf ? account.userId : null,
        senderName: event.fromSelf ? "You" : event.senderName,
        content: event.text,
        attachments: event.attachments,
        source: "x",
        foreignId: `x:${event.externalId}`,
        tenantId: account.tenantId,
        createdAt: event.createdAt,
      })
      .onConflictDoNothing()
      .returning({ id: chatMessages.id })
    if (inserted.length) imported++
    await db
      .update(chatChannels)
      .set({ updatedAt: new Date() })
      .where(eq(chatChannels.id, channelId))
  }
  return imported
}

export default inbox
