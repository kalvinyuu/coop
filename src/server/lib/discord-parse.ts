// Pure Discord MESSAGE_CREATE decoding. No DB imports, so smoke can run it.

export interface DiscordAttachment {
  id?: string
  url: string
  filename?: string
  content_type?: string
  size?: number
  width?: number
  height?: number
}

export interface DiscordIncoming {
  messageId: string
  channelId: string
  guildId?: string
  authorId: string
  authorName: string
  text: string
  attachments: DiscordAttachment[]
  createdAt: Date
}

type DiscordMessage = {
  id?: string
  channel_id?: string
  guild_id?: string
  content?: string
  timestamp?: string
  author?: {
    id?: string
    username?: string
    global_name?: string
    bot?: boolean
  }
  member?: { nick?: string }
  attachments?: DiscordAttachment[]
}

export function parseDiscordMessage(payload: unknown, botUserId: string): DiscordIncoming | null {
  const message = (payload ?? {}) as DiscordMessage
  const author = message.author
  if (!message.id || !message.channel_id || !author?.id) return null
  // The bot's own posts are stored when coop sends them; other bots would spam.
  if (author.bot || author.id === botUserId) return null
  const attachments = (message.attachments ?? []).filter((a) => a?.url)
  const text = message.content ?? ""
  if (!text.trim() && !attachments.length) return null
  return {
    messageId: message.id,
    channelId: message.channel_id,
    guildId: message.guild_id,
    authorId: author.id,
    authorName: message.member?.nick || author.global_name || author.username || author.id,
    text,
    attachments,
    createdAt: message.timestamp ? new Date(message.timestamp) : new Date(),
  }
}
