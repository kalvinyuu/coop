import type { ChatAttachment } from "@shopg41/db"
import type { DmAttachment, SentDm } from "../providers/types.js"
import { downloadAttachment, rehostBytes } from "./attachments.js"

const API = "https://api.telegram.org"

function token(): string {
  const value = process.env.TELEGRAM_BOT_TOKEN
  if (!value) throw new Error("Telegram is not configured (TELEGRAM_BOT_TOKEN)")
  return value
}

function methodFor(attachment: DmAttachment): string {
  const type = attachment.contentType || ""
  if (type.startsWith("image/")) return "sendPhoto"
  if (type.startsWith("video/")) return "sendVideo"
  if (type.startsWith("audio/")) return "sendAudio"
  return "sendDocument"
}

function fieldFor(method: string): string {
  return method === "sendPhoto"
    ? "photo"
    : method === "sendVideo"
      ? "video"
      : method === "sendAudio"
        ? "audio"
        : "document"
}

async function call(method: string, body: Record<string, unknown>): Promise<number> {
  const res = await fetch(`${API}/bot${token()}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.ok) {
    throw new Error(`Telegram ${method}: ${json.description || res.status}`)
  }
  return json.result.message_id as number
}

export async function sendTelegram(
  chatId: string,
  text: string,
  attachments: DmAttachment[],
): Promise<SentDm[]> {
  const sent: SentDm[] = []
  if (!attachments.length) {
    sent.push({
      externalId: String(await call("sendMessage", { chat_id: chatId, text })),
      content: text,
      attachments: [],
    })
    return sent
  }
  for (const [index, attachment] of attachments.slice(0, 4).entries()) {
    const method = methodFor(attachment)
    const caption = index === 0 ? text.slice(0, 1024) : undefined
    const messageId = await call(method, {
      chat_id: chatId,
      [fieldFor(method)]: attachment.url,
      ...(caption ? { caption } : {}),
    })
    sent.push({
      externalId: String(messageId),
      content: index === 0 ? text : "",
      attachments: [attachment],
    })
  }
  return sent
}

export async function downloadTelegramFile(
  fileId: string,
  tenantId: number | null,
): Promise<ChatAttachment | null> {
  const res = await fetch(`${API}/bot${token()}/getFile?file_id=${encodeURIComponent(fileId)}`)
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.ok || !json.result?.file_path) return null
  const downloaded = await downloadAttachment(`${API}/file/bot${token()}/${json.result.file_path}`)
  if (!downloaded) return null
  return rehostBytes(
    tenantId,
    downloaded.bytes,
    downloaded.contentType,
    String(json.result.file_path).split("/").pop(),
  )
}
