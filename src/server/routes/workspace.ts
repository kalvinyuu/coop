import { randomUUID } from "node:crypto"
import { Hono } from "hono"
import { and, eq, ilike } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { db } from "../auth/index.js"
import { getWorkspace } from "../lib/auth.js"
import { canManageSeats } from "../lib/approval.js"

const { socialMembers, user } = schema

const workspace = new Hono()

workspace.get("/", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const members = await db
    .select({
      userId: socialMembers.userId,
      role: socialMembers.role,
      name: user.name,
      email: user.email,
    })
    .from(socialMembers)
    .innerJoin(user, eq(user.id, socialMembers.userId))
    .where(eq(socialMembers.tenantId, ws.tenantId))
  return c.json({ role: ws.role, members })
})

// Seats are granted to an existing account: there is no invite-email flow yet.
workspace.post("/members", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  if (!canManageSeats(ws.role)) return c.json({ error: "Forbidden" }, 403)
  const body = await c.req.json<{ email?: string; role?: string }>()
  const email = body.email?.trim()
  const role = body.role ?? "editor"
  if (!email) return c.json({ error: "Email required" }, 400)
  // Ownership cannot be granted through the API.
  if (role !== "approver" && role !== "editor") {
    return c.json({ error: "Role must be approver or editor" }, 400)
  }
  const [invitee] = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(ilike(user.email, email))
    .limit(1)
  if (!invitee) {
    return c.json({ error: "No account with that email — they must sign up first" }, 404)
  }
  const existing = await db
    .select({ id: socialMembers.id })
    .from(socialMembers)
    .where(and(eq(socialMembers.tenantId, ws.tenantId), eq(socialMembers.userId, invitee.id)))
    .limit(1)
  if (existing.length) return c.json({ error: "Already a member" }, 409)
  await db
    .insert(socialMembers)
    .values({ id: randomUUID(), tenantId: ws.tenantId, userId: invitee.id, role })
  return c.json({ ok: true }, 201)
})

workspace.delete("/members/:userId", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  if (!canManageSeats(ws.role)) return c.json({ error: "Forbidden" }, 403)
  const target = c.req.param("userId")
  const [member] = await db
    .select({ role: socialMembers.role })
    .from(socialMembers)
    .where(and(eq(socialMembers.tenantId, ws.tenantId), eq(socialMembers.userId, target)))
    .limit(1)
  if (!member) return c.json({ error: "Not found" }, 404)
  // The owner is the workspace's billing identity; leaving it is a separate flow.
  if (member.role === "owner") return c.json({ error: "Cannot remove the owner" }, 400)
  await db
    .delete(socialMembers)
    .where(and(eq(socialMembers.tenantId, ws.tenantId), eq(socialMembers.userId, target)))
  return c.json({ ok: true })
})

export default workspace
