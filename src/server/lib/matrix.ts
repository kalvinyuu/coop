import { randomUUID } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { schema, withPlatform, withTenant } from "@shopg41/db"
import { assertPublicUrl } from "@shopg41/net"
import { db } from "../auth/index.js"
import type { ChatAttachment } from "@shopg41/db"
import { decryptJson, encryptJson } from "./crypto.js"
import { parseMatrixSync, type MatrixIncoming } from "./matrix-parse.js"
import { MAX_ATTACHMENT_BYTES, rehostBytes } from "./attachments.js"
import type { DmAttachment, SentDm } from "../providers/types.js"

const { matrixBridges, chatChannels, chatMessages } = schema

export interface MatrixBridge {
  id: string
  tenantId: number
  homeserverUrl: string
  userId: string
  accessToken: string
  sinceToken: string | null
}

const running = new Map<string, AbortController>()
const lastError = new Map<string, string>()

function base(url: string): string {
  return url.replace(/\/+$/, "")
}

function headers(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
}

export function matrixRunning(id: string): boolean {
  return running.has(id)
}

export function matrixError(id: string): string | null {
  return lastError.get(id) ?? null
}

export async function verifyMatrixToken(
  homeserverUrl: string,
  accessToken: string,
): Promise<string> {
  const url = base(homeserverUrl)
  const res = await fetch(`${url}/_matrix/client/v3/account/whoami`, {
    headers: headers(accessToken),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.user_id) {
    throw new Error(json.error || `Matrix whoami failed (${res.status})`)
  }
  return json.user_id
}

export async function getMatrixBridge(tenantId: number): Promise<MatrixBridge | null> {
  const [row] = await db.select().from(matrixBridges).where(eq(matrixBridges.tenantId, tenantId))
  if (!row) return null
  return {
    id: row.id,
    tenantId: row.tenantId,
    homeserverUrl: row.homeserverUrl,
    userId: row.userId,
    accessToken: decryptJson<{ token: string }>(row.accessToken).token,
    sinceToken: row.sinceToken,
  }
}

export async function saveMatrixBridge(
  tenantId: number,
  homeserverUrl: string,
  accessToken: string,
): Promise<MatrixBridge> {
  const url = homeserverUrl.trim().replace(/\/+$/, "")
  // The bot URL is tenant-supplied and fetched by the server: block SSRF in prod.
  if (process.env.NODE_ENV === "production") await assertPublicUrl(url)
  const userId = await verifyMatrixToken(url, accessToken)
  const [existing] = await db
    .select({ id: matrixBridges.id })
    .from(matrixBridges)
    .where(eq(matrixBridges.tenantId, tenantId))
  const values = {
    homeserverUrl: url,
    userId,
    accessToken: encryptJson({ token: accessToken }),
    // credentials may point at a different account/homeserver; re-sync from now
    sinceToken: null,
    updatedAt: new Date(),
  }
  let id = existing?.id
  if (id) {
    await db.update(matrixBridges).set(values).where(eq(matrixBridges.id, id))
  } else {
    id = randomUUID()
    await db.insert(matrixBridges).values({ id, tenantId, ...values })
  }
  startMatrixBridge(id)
  return { id, tenantId, homeserverUrl: url, userId, accessToken, sinceToken: null }
}

export async function deleteMatrixBridge(tenantId: number): Promise<void> {
  const [row] = await db
    .select({ id: matrixBridges.id })
    .from(matrixBridges)
    .where(eq(matrixBridges.tenantId, tenantId))
  if (!row) return
  stopMatrixBridge(row.id)
  await db.delete(matrixBridges).where(eq(matrixBridges.id, row.id))
}

async function sendEvent(
  bridge: MatrixBridge,
  roomId: string,
  content: Record<string, unknown>,
): Promise<string> {
  const res = await fetch(
    `${base(bridge.homeserverUrl)}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}` +
      `/send/m.room.message/${randomUUID()}`,
    {
      method: "PUT",
      headers: headers(bridge.accessToken),
      body: JSON.stringify(content),
    },
  )
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.event_id) {
    throw new Error(json.error || `Matrix send failed (${res.status})`)
  }
  return json.event_id
}

async function uploadMedia(
  bridge: MatrixBridge,
  attachment: DmAttachment,
): Promise<{ contentUri: string; size: number }> {
  const media = await fetch(attachment.url, { signal: AbortSignal.timeout(15_000) })
  if (!media.ok) throw new Error(`Matrix media fetch failed (${media.status})`)
  const bytes = new Uint8Array(await media.arrayBuffer())
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES)
    throw new Error("Matrix attachment is larger than 10MB")
  const name = attachment.name || attachment.url.split("/").pop()?.split("?")[0] || "file"
  const res = await fetch(
    `${base(bridge.homeserverUrl)}/_matrix/media/v3/upload?filename=${encodeURIComponent(name)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bridge.accessToken}`,
        "Content-Type": attachment.contentType || "application/octet-stream",
      },
      body: bytes,
    },
  )
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.content_uri) {
    throw new Error(json.error || `Matrix upload failed (${res.status})`)
  }
  return { contentUri: json.content_uri, size: bytes.byteLength }
}

// Matrix has no caption on media events, so text and each attachment go as
// separate events and the inbox records one row per event for echo-free parity.
export async function sendMatrixMessages(
  bridge: MatrixBridge,
  roomId: string,
  text: string,
  attachments: DmAttachment[],
): Promise<SentDm[]> {
  const sent: SentDm[] = []
  if (text) {
    sent.push({
      externalId: await sendEvent(bridge, roomId, { msgtype: "m.text", body: text }),
      content: text,
      attachments: [],
    })
  }
  for (const attachment of attachments.slice(0, 4)) {
    const uploaded = await uploadMedia(bridge, attachment)
    const type = attachment.contentType || ""
    const msgtype = type.startsWith("image/")
      ? "m.image"
      : type.startsWith("video/")
        ? "m.video"
        : type.startsWith("audio/")
          ? "m.audio"
          : "m.file"
    const name = attachment.name || attachment.url.split("/").pop()?.split("?")[0] || "attachment"
    const externalId = await sendEvent(bridge, roomId, {
      msgtype,
      body: name,
      url: uploaded.contentUri,
      info: { mimetype: type || "application/octet-stream", size: uploaded.size },
    })
    sent.push({ externalId, content: "", attachments: [attachment] })
  }
  if (!sent.length) throw new Error("Matrix: nothing to send")
  return sent
}

async function fetchSync(bridge: MatrixBridge, since: string | undefined, signal: AbortSignal) {
  const params = new URLSearchParams({ timeout: "25000" })
  if (since) params.set("since", since)
  params.set(
    "filter",
    JSON.stringify({ room: { timeline: { limit: 50 }, state: { lazy_load_members: true } } }),
  )
  const res = await fetch(
    `${base(bridge.homeserverUrl)}/_matrix/client/v3/sync?${params.toString()}`,
    { headers: headers(bridge.accessToken), signal },
  )
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `Matrix sync failed (${res.status})`)
  return json
}

async function joinRoom(bridge: MatrixBridge, roomId: string): Promise<void> {
  const res = await fetch(
    `${base(bridge.homeserverUrl)}/_matrix/client/v3/join/${encodeURIComponent(roomId)}`,
    { method: "POST", headers: headers(bridge.accessToken), body: "{}" },
  )
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    console.warn(`[coop] matrix join ${roomId} failed: ${json.error || res.status}`)
  }
}

async function downloadMedia(
  bridge: MatrixBridge,
  mxcUrl: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const match = /^mxc:\/\/([^/]+)\/(.+)$/.exec(mxcUrl)
  if (!match) return null
  const [, server, mediaId] = match
  const paths = [
    `/_matrix/client/v1/media/download/${encodeURIComponent(server)}/${encodeURIComponent(mediaId)}`,
    `/_matrix/media/v3/download/${encodeURIComponent(server)}/${encodeURIComponent(mediaId)}`,
  ]
  for (const path of paths) {
    try {
      const res = await fetch(`${base(bridge.homeserverUrl)}${path}`, {
        headers: { Authorization: `Bearer ${bridge.accessToken}` },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) continue
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength > MAX_ATTACHMENT_BYTES) return null
      return {
        bytes,
        contentType: res.headers.get("content-type") || "application/octet-stream",
      }
    } catch {
      // try the legacy endpoint next
    }
  }
  return null
}

async function applySync(bridge: MatrixBridge, messages: MatrixIncoming[], invites: string[]) {
  for (const roomId of invites) await joinRoom(bridge, roomId)
  if (!messages.length) return 0

  // Media downloads happen before the tenant transaction; a fetch must not
  // hold a pooled Postgres connection.
  const prepared = await Promise.all(
    messages.map(
      async (
        message,
      ): Promise<
        Omit<MatrixIncoming, "attachments"> & {
          attachments: ChatAttachment[]
        }
      > => {
        if (!message.attachments.length) return { ...message, attachments: [] }
        const attachments = (
          await Promise.all(
            message.attachments.map(async (attachment) => {
              if (!attachment.mxcUrl) return null
              const downloaded = await downloadMedia(bridge, attachment.mxcUrl)
              if (!downloaded) return null
              return rehostBytes(
                bridge.tenantId,
                downloaded.bytes,
                attachment.contentType || downloaded.contentType,
                attachment.name,
                attachment.width,
                attachment.height,
              )
            }),
          )
        ).filter((attachment): attachment is ChatAttachment => !!attachment)
        return {
          ...message,
          attachments,
          text: message.text || (attachments.length ? "" : "[attachment]"),
        }
      },
    ),
  )

  return withTenant(bridge.tenantId, async () => {
    let imported = 0
    for (const message of prepared) {
      let [channel] = await db
        .select({ id: chatChannels.id })
        .from(chatChannels)
        .where(
          and(
            eq(chatChannels.tenantId, bridge.tenantId),
            eq(chatChannels.source, "matrix"),
            eq(chatChannels.foreignId, message.roomId),
          ),
        )
        .limit(1)
      if (!channel) {
        const id = randomUUID()
        await db
          .insert(chatChannels)
          .values({
            id,
            name: message.roomName,
            type: "channel",
            source: "matrix",
            foreignId: message.roomId,
            tenantId: bridge.tenantId,
          })
          .onConflictDoNothing()
        const [created] = await db
          .select({ id: chatChannels.id })
          .from(chatChannels)
          .where(
            and(
              eq(chatChannels.tenantId, bridge.tenantId),
              eq(chatChannels.source, "matrix"),
              eq(chatChannels.foreignId, message.roomId),
            ),
          )
          .limit(1)
        channel = created
        if (!channel) continue
      }
      const inserted = await db
        .insert(chatMessages)
        .values({
          id: randomUUID(),
          channelId: channel.id,
          senderName: message.senderName,
          content: message.text,
          attachments: message.attachments,
          source: "matrix",
          foreignId: `matrix:${message.eventId}`,
          tenantId: bridge.tenantId,
          createdAt: message.createdAt,
        })
        .onConflictDoNothing()
        .returning({ id: chatMessages.id })
      if (inserted.length) imported++
      if (inserted.length) {
        await db
          .update(chatChannels)
          .set({ updatedAt: new Date() })
          .where(eq(chatChannels.id, channel.id))
      }
    }
    return imported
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

async function runBridge(id: string, signal: AbortSignal): Promise<void> {
  const [row] = await withPlatform(() =>
    db.select().from(matrixBridges).where(eq(matrixBridges.id, id)).limit(1),
  )
  if (!row) return
  const bridge: MatrixBridge = {
    id: row.id,
    tenantId: row.tenantId,
    homeserverUrl: row.homeserverUrl,
    userId: row.userId,
    accessToken: decryptJson<{ token: string }>(row.accessToken).token,
    sinceToken: row.sinceToken,
  }
  let since = row.sinceToken ?? undefined
  let backoff = 1000

  while (!signal.aborted) {
    try {
      const sync = await fetchSync(bridge, since, signal)
      const parsed = parseMatrixSync(sync, bridge.userId)
      const imported = await applySync(bridge, parsed.messages, parsed.invites)
      if (parsed.nextBatch) since = parsed.nextBatch
      // Persist the cursor only when something actually arrived: an idle
      // long-poll must not keep the shared Postgres awake.
      if (imported > 0 && since) {
        await withTenant(bridge.tenantId, () =>
          db
            .update(matrixBridges)
            .set({ sinceToken: since, updatedAt: new Date() })
            .where(eq(matrixBridges.id, bridge.id)),
        )
      }
      lastError.delete(id)
      backoff = 1000
    } catch (err) {
      if (signal.aborted) break
      lastError.set(id, String((err as Error).message || err))
      console.warn(`[coop] matrix sync ${bridge.userId} failed:`, err)
      await sleep(backoff, signal)
      backoff = Math.min(backoff * 2, 30_000)
    }
  }
}

export function startMatrixBridge(id: string): void {
  stopMatrixBridge(id)
  lastError.delete(id)
  const controller = new AbortController()
  running.set(id, controller)
  void runBridge(id, controller.signal).finally(() => {
    if (running.get(id) === controller) running.delete(id)
  })
}

export function stopMatrixBridge(id: string): void {
  running.get(id)?.abort()
  running.delete(id)
}

export async function startMatrixBridges(): Promise<void> {
  const rows = await withPlatform(() => db.select({ id: matrixBridges.id }).from(matrixBridges))
  for (const row of rows) startMatrixBridge(row.id)
}
