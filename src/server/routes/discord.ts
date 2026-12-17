import { Hono } from "hono"
import { getWorkspace } from "../lib/auth.js"
import {
  deleteDiscordBridge,
  discordError,
  discordRunning,
  getDiscordBridge,
  saveDiscordBridge,
} from "../lib/discord.js"

const discord = new Hono()

discord.get("/", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const bridge = await getDiscordBridge(ws.tenantId)
  if (!bridge) return c.json({ configured: false })
  return c.json({
    configured: true,
    botUsername: bridge.botUsername,
    channelIds: bridge.channelIds.join(", "),
    running: discordRunning(bridge.id),
    error: discordError(bridge.id),
  })
})

discord.put("/", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  if (ws.role !== "owner") return c.json({ error: "Owner only" }, 403)
  const body = await c.req.json<{ botToken?: string; channelIds?: string }>()
  if (!body.botToken?.trim()) return c.json({ error: "Bot token required" }, 400)
  try {
    const bridge = await saveDiscordBridge(ws.tenantId, body.botToken.trim(), body.channelIds ?? "")
    return c.json({ ok: true, botUsername: bridge.botUsername })
  } catch (err) {
    return c.json({ error: String((err as Error).message || err) }, 400)
  }
})

discord.delete("/", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  if (ws.role !== "owner") return c.json({ error: "Owner only" }, 403)
  await deleteDiscordBridge(ws.tenantId)
  return c.json({ ok: true })
})

export default discord
