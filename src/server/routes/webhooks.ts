import { randomUUID } from "node:crypto"
import { Hono } from "hono"
import { and, eq } from "drizzle-orm"
import { schema, withPlatform, withTenant } from "@shopg41/db"
import { db } from "../auth/index.js"
import { decryptJson } from "../lib/crypto.js"
import { rehostUrl } from "../lib/attachments.js"
import { verifyMetaSignature } from "../lib/webhooks.js"
import type { Credential } from "../providers/types.js"

const { chatChannels, chatMessages, socialAccounts } = schema
const GRAPH = "https://graph.facebook.com/v21.0"

type MetaMessage = {
  mid?: string
  text?: string
  is_echo?: boolean
  attachments?: { type?: string; payload?: { url?: string } }[]
}
type MetaEvent = {
  sender?: { id?: string }
  recipient?: { id?: string }
  timestamp?: number
  message?: MetaMessage
}
type MetaEntry = { id?: string; messaging?: MetaEvent[] }
type MetaBody = { object?: string; entry?: MetaEntry[] }

async function profileName(
  network: "facebook" | "instagram",
  customerId: string,
  token: string,
): Promise<string> {
  try {
    const field = network === "instagram" ? "username" : "name"
    const res = await fetch(
      `${GRAPH}/${customerId}?fields=${field}&access_token=${encodeURIComponent(token)}`,
    )
    const json = await res.json()
    return json[field] || customerId
  } catch {
    return customerId
  }
}

async function importMessage(
  network: "facebook" | "instagram",
  externalAccountId: string,
  event: MetaEvent,
) {
  const mid = event.message?.mid
  const customerId = event.message?.is_echo ? event.recipient?.id : event.sender?.id
  if (!mid || !customerId) return

  // Webhooks carry no session/tenant: find the owning account in platform scope.
  const [account] = await withPlatform(() =>
    db
      .select()
      .from(socialAccounts)
      .where(
        and(eq(socialAccounts.network, network), eq(socialAccounts.externalId, externalAccountId)),
      )
      .limit(1),
  )
  if (!account?.tenantId) return
  const tenantId = account.tenantId
  const credential = decryptJson<Credential>(account.credential)

  const existing = await withPlatform(() =>
    db
      .select({ id: chatChannels.id, name: chatChannels.name })
      .from(chatChannels)
      .where(
        and(
          eq(chatChannels.tenantId, tenantId),
          eq(chatChannels.source, network),
          eq(chatChannels.foreignId, customerId),
        ),
      )
      .limit(1),
  )
  // Resolve the customer's name before opening the write transaction: a fetch
  // must not hold a pooled connection.
  const name = existing[0]?.name ?? (await profileName(network, customerId, credential.accessToken))
  const fromSelf = !!event.message?.is_echo
  const rawAttachments = event.message?.attachments ?? []
  const attachments = (
    await Promise.all(
      rawAttachments.map((attachment) => {
        const url = attachment.payload?.url
        if (!url) return null
        const contentType =
          attachment.type === "image"
            ? "image/jpeg"
            : attachment.type === "video"
              ? "video/mp4"
              : attachment.type === "audio"
                ? "audio/mpeg"
                : "application/octet-stream"
        return rehostUrl(tenantId, url, attachment.type, contentType)
      }),
    )
  ).filter((attachment): attachment is NonNullable<typeof attachment> => !!attachment)
  const text = event.message?.text ?? ""
  if (!text && !attachments.length) return

  await withTenant(tenantId, async () => {
    let channelId = existing[0]?.id
    if (!channelId) {
      channelId = randomUUID()
      await db
        .insert(chatChannels)
        .values({
          id: channelId,
          name,
          type: "dm",
          source: network,
          foreignId: customerId,
          socialAccountId: account.id,
          createdBy: account.userId,
          tenantId,
        })
        .onConflictDoNothing()
      const [created] = await db
        .select({ id: chatChannels.id })
        .from(chatChannels)
        .where(
          and(
            eq(chatChannels.tenantId, tenantId),
            eq(chatChannels.source, network),
            eq(chatChannels.foreignId, customerId),
          ),
        )
        .limit(1)
      if (created) channelId = created.id
      else return
    }

    await db
      .insert(chatMessages)
      .values({
        id: randomUUID(),
        channelId,
        userId: fromSelf ? account.userId : null,
        senderName: fromSelf ? "You" : name,
        content: text,
        attachments,
        source: network,
        foreignId: `${network}:${mid}`,
        tenantId,
        createdAt: event.timestamp ? new Date(event.timestamp) : new Date(),
      })
      .onConflictDoNothing()
    await db
      .update(chatChannels)
      .set({ updatedAt: new Date() })
      .where(eq(chatChannels.id, channelId))
  })
}

const webhooks = new Hono()

// Meta webhook verification handshake.
webhooks.get("/meta", (c) => {
  const mode = c.req.query("hub.mode")
  const token = c.req.query("hub.verify_token")
  const challenge = c.req.query("hub.challenge") ?? ""
  if (mode === "subscribe" && token && token === process.env.META_WEBHOOK_VERIFY_TOKEN) {
    return c.text(challenge)
  }
  return c.text("forbidden", 403)
})

// Meta page + Instagram messaging events.
webhooks.post("/meta", async (c) => {
  const secret = process.env.META_APP_SECRET
  if (!secret) return c.json({ error: "not configured" }, 400)
  const raw = await c.req.text()
  if (!verifyMetaSignature(raw, c.req.header("x-hub-signature-256"), secret)) {
    return c.json({ error: "bad signature" }, 401)
  }
  let body: MetaBody
  try {
    body = JSON.parse(raw)
  } catch {
    return c.json({ error: "bad json" }, 400)
  }
  const network = body.object === "instagram" ? "instagram" : "facebook"
  for (const entry of body.entry ?? []) {
    if (!entry.id) continue
    for (const event of entry.messaging ?? []) {
      try {
        await importMessage(network, entry.id, event)
      } catch (err) {
        console.error("[coop] meta webhook event failed:", err)
      }
    }
  }
  // Meta retries non-200s; always acknowledge handled payloads.
  return c.json({ ok: true })
})

export default webhooks
