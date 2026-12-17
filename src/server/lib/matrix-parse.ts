// Pure Matrix /sync decoding. No DB imports, so the smoke check can run it.

export interface MatrixMedia {
  mxcUrl?: string
  contentType?: string
  name?: string
  width?: number
  height?: number
}

export interface MatrixIncoming {
  roomId: string
  roomName: string
  eventId: string
  senderId: string
  senderName: string
  text: string
  attachments: MatrixMedia[]
  createdAt: Date
}

export interface MatrixSyncResult {
  messages: MatrixIncoming[]
  invites: string[]
  nextBatch: string | null
}

type MatrixEvent = {
  type?: string
  sender?: string
  state_key?: string
  event_id?: string
  origin_server_ts?: number
  content?: Record<string, unknown>
}

type MatrixRoom = {
  state?: { events?: MatrixEvent[] }
  timeline?: { events?: MatrixEvent[] }
}

type MatrixSync = {
  next_batch?: string
  rooms?: {
    join?: Record<string, MatrixRoom>
    invite?: Record<string, unknown>
  }
}

function senderName(userId: string, names: Map<string, string>): string {
  return names.get(userId) || userId.replace(/^@/, "").split(":")[0] || userId
}

function mediaFrom(event: MatrixEvent): MatrixMedia | null {
  const content = event.content ?? {}
  const url = typeof content.url === "string" ? content.url : ""
  if (!url.startsWith("mxc://")) return null
  const info = (content.info ?? {}) as { mimetype?: string; w?: number; h?: number }
  return {
    mxcUrl: url,
    contentType: info.mimetype,
    name: typeof content.body === "string" ? content.body : undefined,
    width: info.w,
    height: info.h,
  }
}

export function parseMatrixSync(payload: unknown, selfUserId: string): MatrixSyncResult {
  const sync = (payload ?? {}) as MatrixSync
  const messages: MatrixIncoming[] = []

  for (const [roomId, room] of Object.entries(sync.rooms?.join ?? {})) {
    const events = [...(room.state?.events ?? []), ...(room.timeline?.events ?? [])]
    const names = new Map<string, string>()
    let roomName = roomId
    for (const event of events) {
      if (event.type === "m.room.name" && typeof event.content?.name === "string") {
        roomName = event.content.name
      }
      if (event.type === "m.room.member" && event.state_key) {
        const name = event.content?.displayname
        if (typeof name === "string") names.set(event.state_key, name)
      }
    }

    for (const event of room.timeline?.events ?? []) {
      if (!event.event_id || !event.sender || event.sender === selfUserId) continue
      const relates = event.content?.["m.relates_to"] as { rel_type?: string } | undefined
      if (relates?.rel_type === "m.replace") continue
      let text = ""
      let attachments: MatrixMedia[] = []
      if (event.type === "m.room.encrypted") {
        text = "[encrypted message]"
      } else if (event.type === "m.room.message") {
        const msgtype = String(event.content?.msgtype ?? "")
        if (msgtype === "m.text" || msgtype === "m.notice" || msgtype === "m.emote") {
          text = String(event.content?.body ?? "")
        } else {
          const media = mediaFrom(event)
          if (media) attachments = [media]
          else text = `[${msgtype || "attachment"}]`
        }
      } else {
        continue
      }
      if (!text && !attachments.length) text = "[message]"
      messages.push({
        roomId,
        roomName,
        eventId: event.event_id,
        senderId: event.sender,
        senderName: senderName(event.sender, names),
        text,
        attachments,
        createdAt: new Date(event.origin_server_ts ?? Date.now()),
      })
    }
  }

  return {
    messages,
    invites: Object.keys(sync.rooms?.invite ?? {}),
    nextBatch: sync.next_batch ?? null,
  }
}
