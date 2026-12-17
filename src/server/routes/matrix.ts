import { Hono } from "hono"
import { getWorkspace } from "../lib/auth.js"
import {
  deleteMatrixBridge,
  getMatrixBridge,
  matrixError,
  matrixRunning,
  saveMatrixBridge,
} from "../lib/matrix.js"

const matrix = new Hono()

matrix.get("/", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const bridge = await getMatrixBridge(ws.tenantId)
  if (!bridge) return c.json({ configured: false })
  return c.json({
    configured: true,
    homeserverUrl: bridge.homeserverUrl,
    userId: bridge.userId,
    running: matrixRunning(bridge.id),
    error: matrixError(bridge.id),
  })
})

matrix.put("/", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  if (ws.role !== "owner") return c.json({ error: "Owner only" }, 403)
  const body = await c.req.json<{ homeserverUrl?: string; accessToken?: string }>()
  if (!body.homeserverUrl?.trim() || !body.accessToken?.trim()) {
    return c.json({ error: "Homeserver URL and access token required" }, 400)
  }
  try {
    const bridge = await saveMatrixBridge(ws.tenantId, body.homeserverUrl, body.accessToken.trim())
    return c.json({ ok: true, userId: bridge.userId })
  } catch (err) {
    return c.json({ error: String((err as Error).message || err) }, 400)
  }
})

matrix.delete("/", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  if (ws.role !== "owner") return c.json({ error: "Owner only" }, 403)
  await deleteMatrixBridge(ws.tenantId)
  return c.json({ ok: true })
})

export default matrix
