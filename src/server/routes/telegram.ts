import { randomUUID } from "node:crypto"
import { Hono } from "hono"
import { and, eq } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { db } from "../auth/index.js"
import { getTenantId } from "../lib/auth.js"
import { downloadTelegramFile } from "../lib/telegram.js"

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
      caption?: string
      message_id?: number
      photo?: { file_id: string; width?: number; height?: number }[]
      document?: { file_id: string; mime_type?: string; file_name?: string }
      video?: { file_id: string; mime_type?: string; file_name?: string }
      audio?: { file_id: string; mime_type?: string; file_name?: string }
      voice?: { file_id: string; mime_type?: string }
    }
  }>()
  const msg = update.message
  const media = [
    ...(msg?.photo?.length
      ? [
          {
            fileId: msg.photo[msg.photo.length - 1].file_id,
            contentType: "image/jpeg",
            name: "photo.jpg",
            width: msg.photo[msg.photo.length - 1].width,
            height: msg.photo[msg.photo.length - 1].height,
          },
        ]
      : []),
    ...(msg?.document
      ? [
          {
            fileId: msg.document.file_id,
            contentType: msg.document.mime_type,
            name: msg.document.file_name,
          },
        ]
      : []),
    ...(msg?.video
      ? [
          {
            fileId: msg.video.file_id,
            contentType: msg.video.mime_type || "video/mp4",
            name: msg.video.file_name,
          },
        ]
      : []),
    ...(msg?.audio
      ? [
          {
            fileId: msg.audio.file_id,
            contentType: msg.audio.mime_type || "audio/mpeg",
            name: msg.audio.file_name,
          },
        ]
      : []),
    ...(msg?.voice
      ? [{ fileId: msg.voice.file_id, contentType: msg.voice.mime_type || "audio/ogg" }]
      : []),
  ]
  const text = msg?.text || msg?.caption || ""
  if (!msg?.chat?.id || (!text && !media.length)) {
    return c.json({ ok: true }) // ignore unsupported updates
  }
  const foreignId = String(msg.chat.id)
  const [owner] = await db.select().from(user).limit(1)
  if (!owner) return c.json({ error: "No users yet" }, 400)
  const tenantId = getTenantId(c)
  const attachments = (
    await Promise.all(
      media.map(async (item) => {
        const attachment = await downloadTelegramFile(item.fileId, tenantId)
        if (!attachment) return null
        return {
          ...attachment,
          name: attachment.name || item.name,
          width: item.width,
          height: item.height,
        }
      }),
    )
  ).filter((attachment): attachment is NonNullable<typeof attachment> => !!attachment)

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
      userId: null,
      senderName: msg.from?.username || msg.from?.first_name || "telegram",
      content: text,
      attachments,
      source: "telegram",
      foreignId: foreignMessageId,
      tenantId,
    })
    await db
      .update(chatChannels)
      .set({ updatedAt: new Date() })
      .where(eq(chatChannels.id, channel.id))
  }
  return c.json({ ok: true })
})

export default telegram
