import { randomUUID } from "node:crypto"
import { Hono } from "hono"
import { and, eq } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { db } from "../auth/index.js"
import { getTenantId } from "../lib/auth.js"

const { chatChannels, chatMessages, user } = schema

// telegram → inbox bridge: set webhook via
// curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
//   -d "url=https://<public-host>/api/telegram/webhook" -d "secret_token=$TELEGRAM_WEBHOOK_SECRET"
const telegram = new Hono()

telegram.post("/webhook", async (c) => {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET
  if (secret && c.req.header("X-Telegram-Bot-Api-Secret-Token") !== secret) {
    return c.json({ error: "Forbidden" }, 403)
  }
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    return c.json({ error: "Not configured" }, 400)
  }
  const update = await c.req.json<{
    message?: {
      chat?: { id?: number | string; title?: string; username?: string; first_name?: string }
      from?: { id?: number; first_name?: string; username?: string }
      text?: string
      message_id?: number
    }
  }>()
  const msg = update.message
  if (!msg?.chat?.id || !msg.text) {
    return c.json({ ok: true }) // ignore non-text updates
  }
  const foreignId = String(msg.chat.id)
  const [owner] = await db.select().from(user).limit(1)
  if (!owner) return c.json({ error: "No users yet" }, 400)

  let [channel] = await db
    .select()
    .from(chatChannels)
    .where(and(eq(chatChannels.source, "telegram"), eq(chatChannels.foreignId, foreignId)))
  if (!channel) {
    const name = msg.chat.title || msg.chat.username || `tg:${foreignId}`
    const id = randomUUID()
    await db.insert(chatChannels).values({
      id,
      name,
      type: "channel",
      source: "telegram",
      foreignId,
      createdBy: owner.id,
      tenantId: getTenantId(c),
    })
    channel = { id } as typeof chatChannels.$inferSelect
  }
  // dedupe on telegram message id
  const foreignMessageId = `tg:${msg.message_id}`
  const [existing] = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.foreignId, foreignMessageId))
  if (!existing) {
    await db.insert(chatMessages).values({
      id: randomUUID(),
      channelId: channel.id,
      userId: owner.id, // bridged messages are attributed to the owner
      senderName: msg.from?.username || msg.from?.first_name || "telegram",
      content: msg.text,
      source: "telegram",
      foreignId: foreignMessageId,
      tenantId: getTenantId(c),
    })
    await db
      .update(chatChannels)
      .set({ updatedAt: new Date() })
      .where(eq(chatChannels.id, channel.id))
  }
  return c.json({ ok: true })
})

export default telegram
