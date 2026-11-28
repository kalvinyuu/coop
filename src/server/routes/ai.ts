import { Hono } from "hono"
import { and, asc, eq } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { callChatCompletions, isAiConfigured } from "@shopg41/ai"
import { db } from "../auth/index.js"
import { getUserId, getTenantId } from "../lib/auth.js"

const { chatChannelMembers, chatMessages } = schema

const ai = new Hono()

async function isMember(channelId: string, userId: string): Promise<boolean> {
  const [member] = await db
    .select()
    .from(chatChannelMembers)
    .where(and(eq(chatChannelMembers.channelId, channelId), eq(chatChannelMembers.userId, userId)))
  return !!member
}

const CAPTION_SYSTEM = `You write concise social media copy. Respond with ONLY minified JSON: {"caption":string,"hashtags":string[]}. Keep the caption ready to post; hashtags WITHOUT the leading '#'. Match the requested networks' conventions when given.`

const REPLY_SYSTEM = `You draft replies to inbox conversations on behalf of the account owner. Reply in first person, be helpful and concise (<=80 words), never invent facts. Output ONLY the reply text.`

ai.post("/caption", async (c) => {
  const tenantId = getTenantId(c)
  if (!tenantId) return c.json({ error: "No tenant resolved" }, 400)
  if (!(await isAiConfigured(tenantId))) {
    return c.json({ error: "AI is not configured" }, 503)
  }

  const body = await c.req.json().catch(() => ({}))
  const topic = typeof body.topic === "string" ? body.topic.trim() : ""
  const content = typeof body.content === "string" ? body.content.trim() : ""
  if (!topic && !content) {
    return c.json({ error: "Provide a topic or existing copy" }, 400)
  }
  const networks: string[] = Array.isArray(body.networks)
    ? body.networks.filter((n: unknown): n is string => typeof n === "string")
    : []

  const prompt = [
    topic ? `Topic: ${topic}` : "",
    content ? `Draft to improve: ${content}` : "",
    networks.length ? `Networks: ${networks.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n")

  const res = await callChatCompletions(
    tenantId,
    [
      { role: "system", content: CAPTION_SYSTEM },
      { role: "user", content: prompt },
    ],
    { temperature: 0.7, maxTokens: 400 },
  )
  if (!res.ok) return c.json({ error: res.error }, 502)

  const parsed = (res.parsed && typeof res.parsed === "object" ? res.parsed : {}) as {
    caption?: unknown
    hashtags?: unknown
  }

  return c.json({
    caption: typeof parsed.caption === "string" ? parsed.caption : res.reply,
    hashtags: Array.isArray(parsed.hashtags)
      ? parsed.hashtags.filter((h): h is string => typeof h === "string")
      : [],
    usage: res.usage,
  })
})

ai.post("/reply", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const tenantId = getTenantId(c)
  if (!tenantId) return c.json({ error: "No tenant resolved" }, 400)
  if (!(await isAiConfigured(tenantId))) {
    return c.json({ error: "AI is not configured" }, 503)
  }

  const { channelId, tone } = await c.req.json<{
    channelId?: string
    tone?: string
  }>()
  if (!channelId) return c.json({ error: "channelId required" }, 400)
  if (!(await isMember(channelId, userId))) {
    return c.json({ error: "Forbidden" }, 403)
  }

  const messages = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.channelId, channelId))
    .orderBy(asc(chatMessages.createdAt))
    .limit(100)

  const transcript = messages
    .slice(-20)
    .map((m) => `${m.senderName || m.userId?.slice(0, 8) || "them"}: ${m.content}`)
    .join("\n")
  if (!transcript.trim()) {
    return c.json({ error: "No messages to reply to" }, 400)
  }

  const system = tone ? `${REPLY_SYSTEM}\nTone: ${tone}.` : REPLY_SYSTEM
  const res = await callChatCompletions(
    tenantId,
    [
      { role: "system", content: system },
      { role: "user", content: transcript },
    ],
    { temperature: 0.7, maxTokens: 300 },
  )
  if (!res.ok) return c.json({ error: res.error }, 502)

  return c.json({ reply: res.reply.trim(), usage: res.usage })
})

export default ai
