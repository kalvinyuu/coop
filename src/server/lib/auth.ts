import { randomUUID } from "node:crypto"
import type { Context } from "hono"
import { asc, eq, isNull, type SQL } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { getTenant } from "@shopg41/auth"
import { auth, db } from "../auth/index.js"
import type { SocialRole } from "./approval.js"

const { socialMembers, tenants } = schema

export async function getUserId(c: Context): Promise<string | null> {
  try {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    return session?.user?.id ?? null
  } catch {
    return null
  }
}

export function getTenantId(c: Context): number | null {
  return getTenant(c)?.id ?? null
}

export function tenantFilter(column: any, tenantId: number | null): SQL {
  return tenantId == null ? isNull(column) : eq(column, tenantId)
}

export interface Workspace {
  tenantId: number
  role: SocialRole
}

/**
 * The Coop is served on the platform host, where tenantMiddleware resolves no
 * tenant, so ownership comes from the signed-in user's tenant instead of the
 * request host. The first visit provisions the owner membership row.
 *
 * shortcut: one workspace per user (their first membership) — add a workspace
 * switcher when a person can belong to several.
 */
export async function resolveWorkspace(userId: string): Promise<Workspace | null> {
  const [member] = await db
    .select({ tenantId: socialMembers.tenantId, role: socialMembers.role })
    .from(socialMembers)
    .where(eq(socialMembers.userId, userId))
    .orderBy(asc(socialMembers.createdAt))
    .limit(1)
  if (member) return { tenantId: member.tenantId, role: member.role }

  const [tenant] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.userId, userId))
    .orderBy(asc(tenants.id))
    .limit(1)
  if (!tenant) return null

  await db
    .insert(socialMembers)
    .values({ id: randomUUID(), tenantId: tenant.id, userId, role: "owner" })
    .onConflictDoNothing()
  return { tenantId: tenant.id, role: "owner" }
}

export async function getWorkspace(c: Context): Promise<Workspace | null> {
  const userId = await getUserId(c)
  return userId ? resolveWorkspace(userId) : null
}
