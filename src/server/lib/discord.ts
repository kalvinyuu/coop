import { randomUUID } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { schema, withPlatform, withTenant, type ChatAttachment } from "@shopg41/db"
import { keyFromPublicUrl, publicMediaKey, publicObjectUrl, putMedia } from "@shopg41/media"
import { db } from "../auth/index.js"
import { decryptJson, encryptJson } from "./crypto.js"
import { parseDiscordMessage, type DiscordAttachment } from "./discord-parse.js"
import type { DmAttachment } from "../providers/types.js"

const { discordBridges, chatChannels, chatMessages } = schema

const API = "https://discord.com/api/v10"
const GATEWAY = "wss://gateway.discord.gg/?v=10&encoding=json"
// GUILDS | GUILD_MESSAGES | DIRECT_MESSAGES | MESSAGE_CONTENT
const INTENTS = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15)
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

export interface DiscordBridge {
  id: string
  tenantId: number
  botToken: string
  botUserId: string
  botUsername: string
  channelIds: string[]
}

const running = new Map<string, { controller: AbortController; close: () => void }>()
const lastError = new Map<string, string>()

function headers(token: string): Record<string, string> {
  return { Authorization: `Bot ${token}`, "Content-Type": "application/json" }
}

export function discordRunning(id: string): boolean {
  return running.has(id)
}

export function discordError(id: string): string | null {
  return lastError.get(id) ?? null
}

export async function verifyDiscordToken(token: string): Promise<{ id: string; username: string }> {
  const res = await fetch(`${API}/users/@me`, { headers: headers(token) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.id)
    throw new Error(json.message || `Discord token check failed (${res.status})`)
  return { id: json.id, username: json.global_name || json.username || json.id }
}

export async function getDiscordBridge(tenantId: number): Promise<DiscordBridge | null> {
  const [row] = await db.select().from(discordBridges).where(eq(discordBridges.tenantId, tenantId))
  if (!row) return null
  return {
    id: row.id,
    tenantId: row.tenantId,
    botToken: decryptJson<{ token: string }>(row.botToken).token,
    botUserId: row.botUserId,
    botUsername: row.botUsername,
    channelIds: (row.channelIds ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  }
}

export async function saveDiscordBridge(
  tenantId: number,
  token: string,
  channelIds: string,
): Promise<DiscordBridge> {
  const bot = await verifyDiscordToken(token)
  const [existing] = await db
    .select({ id: discordBridges.id })
    .from(discordBridges)
    .where(eq(discordBridges.tenantId, tenantId))
  const values = {
    botToken: encryptJson({ token }),
    botUserId: bot.id,
    botUsername: bot.username,
    channelIds: channelIds.trim() || null,
    updatedAt: new Date(),
  }
  let id = existing?.id
  if (id) {
    await db.update(discordBridges).set(values).where(eq(discordBridges.id, id))
  } else {
    id = randomUUID()
    await db.insert(discordBridges).values({ id, tenantId, ...values })
  }
  const bridge = (await getDiscordBridge(tenantId))!
  startDiscordBridge(id)
  return bridge
}

export async function deleteDiscordBridge(tenantId: number): Promise<void> {
  const [row] = await db
    .select({ id: discordBridges.id })
    .from(discordBridges)
    .where(eq(discordBridges.tenantId, tenantId))
  if (!row) return
  stopDiscordBridge(row.id)
  await db.delete(discordBridges).where(eq(discordBridges.id, row.id))
}

async function fetchChannelName(bridge: DiscordBridge, channelId: string): Promise<string> {
  try {
    const res = await fetch(`${API}/channels/${channelId}`, { headers: headers(bridge.botToken) })
    const json = await res.json()
    if (!res.ok) return `#${channelId}`
    if (json.type === 1 || json.type === 3) {
      const names = (json.recipients ?? []).map(
        (user: { global_name?: string; username?: string }) => user.global_name || user.username,
      )
      return names.filter(Boolean).join(", ") || "Discord DM"
    }
    return `#${json.name || channelId}`
  } catch {
    return `#${channelId}`
  }
}

async function rehostAttachment(
  tenantId: number,
  attachment: DiscordAttachment,
): Promise<ChatAttachment> {
  const isImage =
    attachment.content_type?.startsWith("image/") ||
    /\.(png|jpe?g|gif|webp)(\?|$)/i.test(attachment.url)
  if (!isImage) {
    return {
      url: attachment.url,
      name: attachment.filename,
      contentType: attachment.content_type,
      width: attachment.width,
      height: attachment.height,
    }
  }
  try {
    const res = await fetch(attachment.url, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`attachment fetch ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("attachment too large")
    const contentType = attachment.content_type || res.headers.get("content-type") || "image/png"
    const key = publicMediaKey(tenantId, contentType)
    await putMedia({
      bucket: "public",
      key,
      bytes,
      contentType,
      cacheControl: "public, max-age=31536000, immutable",
    })
    return {
      url: publicObjectUrl(key),
      name: attachment.filename,
      contentType,
      width: attachment.width,
      height: attachment.height,
    }
  } catch (err) {
    // Discord CDN links are signed and expire; the R2 copy is the durable one.
    console.warn(`[coop] discord attachment rehost failed: ${String(err)}`)
    return {
      url: attachment.url,
      name: attachment.filename,
      contentType: attachment.content_type,
      width: attachment.width,
      height: attachment.height,
    }
  }
}

export async function sendDiscordMessage(
  bridge: DiscordBridge,
  channelId: string,
  text: string,
  attachments: DmAttachment[] = [],
): Promise<string> {
  const content = text.slice(0, 2000)
  if (!attachments.length) {
    const res = await fetch(`${API}/channels/${channelId}/messages`, {
      method: "POST",
      headers: headers(bridge.botToken),
      body: JSON.stringify({ content }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok || !json.id) throw new Error(json.message || `Discord send failed (${res.status})`)
    return json.id
  }

  if (!attachments.every((attachment) => keyFromPublicUrl(attachment.url))) {
    throw new Error("Discord image replies must use an uploaded media URL")
  }
  const files = attachments.slice(0, 4)
  const payload: { content: string; attachments: { id: number; filename: string }[] } = {
    content,
    attachments: [],
  }
  const form = new FormData()
  for (const [index, attachment] of files.entries()) {
    const media = await fetch(attachment.url)
    if (!media.ok) throw new Error(`Discord image fetch failed (${media.status})`)
    const bytes = await media.arrayBuffer()
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("Discord image is larger than 10MB")
    const name = attachment.name || attachment.url.split("/").pop()?.split("?")[0] || "file"
    payload.attachments.push({ id: index, filename: name })
    form.append(
      `files[${index}]`,
      new Blob([bytes], { type: attachment.contentType || "application/octet-stream" }),
      name,
    )
  }
  form.set("payload_json", JSON.stringify(payload))
  const res = await fetch(`${API}/channels/${channelId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bot ${bridge.botToken}` },
    body: form,
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.id) throw new Error(json.message || `Discord send failed (${res.status})`)
  return json.id
}

async function applyMessage(bridge: DiscordBridge, payload: unknown): Promise<void> {
  const message = parseDiscordMessage(payload, bridge.botUserId)
  if (!message) return
  if (bridge.channelIds.length && !bridge.channelIds.includes(message.channelId)) return

  const [existing] = await withTenant(bridge.tenantId, () =>
    db
      .select({ id: chatChannels.id })
      .from(chatChannels)
      .where(
        and(
          eq(chatChannels.tenantId, bridge.tenantId),
          eq(chatChannels.source, "discord"),
          eq(chatChannels.foreignId, message.channelId),
        ),
      )
      .limit(1),
  )
  const name = existing ? null : await fetchChannelName(bridge, message.channelId)
  const attachments = await Promise.all(
    message.attachments.map((attachment) => rehostAttachment(bridge.tenantId, attachment)),
  )

  await withTenant(bridge.tenantId, async () => {
    let channelId = existing?.id
    if (!channelId) {
      const id = randomUUID()
      await db
        .insert(chatChannels)
        .values({
          id,
          name: name || `#${message.channelId}`,
          type: message.guildId ? "channel" : "dm",
          source: "discord",
          foreignId: message.channelId,
          tenantId: bridge.tenantId,
        })
        .onConflictDoNothing()
      const [created] = await db
        .select({ id: chatChannels.id })
        .from(chatChannels)
        .where(
          and(
            eq(chatChannels.tenantId, bridge.tenantId),
            eq(chatChannels.source, "discord"),
            eq(chatChannels.foreignId, message.channelId),
          ),
        )
        .limit(1)
      channelId = created?.id
      if (!channelId) return
    }
    const inserted = await db
      .insert(chatMessages)
      .values({
        id: randomUUID(),
        channelId,
        senderName: message.authorName,
        content: message.text.trim(),
        attachments,
        source: "discord",
        foreignId: `discord:${message.messageId}`,
        tenantId: bridge.tenantId,
        createdAt: message.createdAt,
      })
      .onConflictDoNothing()
      .returning({ id: chatMessages.id })
    if (inserted.length) {
      await db
        .update(chatChannels)
        .set({ updatedAt: new Date() })
        .where(eq(chatChannels.id, channelId))
    }
  })
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

async function runBridge(
  id: string,
  signal: AbortSignal,
  setClose: (close: () => void) => void,
): Promise<void> {
  const [row] = await withPlatform(() =>
    db.select().from(discordBridges).where(eq(discordBridges.id, id)).limit(1),
  )
  if (!row) return
  const bridge: DiscordBridge = {
    id: row.id,
    tenantId: row.tenantId,
    botToken: decryptJson<{ token: string }>(row.botToken).token,
    botUserId: row.botUserId,
    botUsername: row.botUsername,
    channelIds: (row.channelIds ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  }
  let backoff = 1000

  while (!signal.aborted) {
    const ws = new WebSocket(GATEWAY)
    setClose(() => {
      try {
        ws.close()
      } catch {
        // already closed
      }
    })
    let heartbeat: ReturnType<typeof setInterval> | null = null
    let sequence: number | null = null
    let fatal = ""
    const closed = new Promise<void>((resolve) => {
      ws.onclose = (event) => {
        if (event.code === 4004) fatal = "Invalid Discord bot token — reconnect with a valid token"
        if (event.code === 4013) fatal = "Invalid Discord gateway intents"
        if (event.code === 4014) {
          fatal = "Enable the Message Content intent in the Discord developer portal"
        }
        resolve()
      }
      ws.onerror = () => {
        try {
          ws.close()
        } catch {
          // ignore
        }
      }
      ws.onmessage = (event) => {
        let packet: {
          op: number
          s?: number
          t?: string
          d?: Record<string, unknown>
        }
        try {
          packet = JSON.parse(String(event.data))
        } catch {
          return
        }
        if (packet.s != null) sequence = packet.s
        if (packet.op === 10) {
          const interval = Number((packet.d as { heartbeat_interval?: number })?.heartbeat_interval)
          heartbeat = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ op: 1, d: sequence }))
            }
          }, interval || 41_250)
          ws.send(
            JSON.stringify({
              op: 2,
              d: {
                token: bridge.botToken,
                intents: INTENTS,
                properties: { os: "linux", browser: "coop", device: "coop" },
              },
            }),
          )
        } else if (packet.op === 1) {
          ws.send(JSON.stringify({ op: 1, d: sequence }))
        } else if (packet.op === 7 || packet.op === 9) {
          try {
            ws.close()
          } catch {
            // ignore
          }
        } else if (packet.op === 0) {
          if (packet.t === "READY") {
            lastError.delete(id)
            backoff = 1000
          }
          if (packet.t === "MESSAGE_CREATE") {
            void applyMessage(bridge, packet.d).catch((err) => {
              console.error("[coop] discord message failed:", err)
            })
          }
        }
      }
    })
    await closed
    if (heartbeat) clearInterval(heartbeat)
    if (signal.aborted) break
    if (fatal) {
      lastError.set(id, fatal)
      break
    }
    await sleep(backoff, signal)
    backoff = Math.min(backoff * 2, 30_000)
  }
}

export function startDiscordBridge(id: string): void {
  stopDiscordBridge(id)
  lastError.delete(id)
  const controller = new AbortController()
  const entry = { controller, close: () => {} }
  running.set(id, entry)
  void runBridge(id, controller.signal, (close) => {
    entry.close = close
  }).finally(() => {
    if (running.get(id) === entry) running.delete(id)
  })
}

export function stopDiscordBridge(id: string): void {
  const entry = running.get(id)
  entry?.controller.abort()
  entry?.close()
  running.delete(id)
}

export async function startDiscordBridges(): Promise<void> {
  const rows = await withPlatform(() => db.select({ id: discordBridges.id }).from(discordBridges))
  for (const row of rows) startDiscordBridge(row.id)
}
