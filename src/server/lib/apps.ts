import { randomUUID } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { db } from "../auth/index.js"
import { decryptJson, encryptJson } from "./crypto.js"
import type { AppCredentials, Network } from "../providers/types.js"

const { socialApps } = schema

// Keep the secret encrypted at rest; the row's clientId is not sensitive.
export async function saveTenantApp(
  network: Network,
  tenantId: number,
  clientId: string,
  clientSecret: string,
): Promise<void> {
  const [existing] = await db
    .select({ id: socialApps.id })
    .from(socialApps)
    .where(and(eq(socialApps.tenantId, tenantId), eq(socialApps.network, network)))
  const values = {
    clientId: clientId.trim(),
    clientSecret: encryptJson({ secret: clientSecret.trim() }),
    updatedAt: new Date(),
  }
  if (existing) {
    await db.update(socialApps).set(values).where(eq(socialApps.id, existing.id))
    return
  }
  await db.insert(socialApps).values({
    id: randomUUID(),
    tenantId,
    network,
    ...values,
  })
}

export async function getTenantApp(
  network: Network,
  tenantId: number,
): Promise<AppCredentials | null> {
  const [row] = await db
    .select()
    .from(socialApps)
    .where(and(eq(socialApps.tenantId, tenantId), eq(socialApps.network, network)))
  if (!row) return null
  const { secret } = decryptJson<{ secret: string }>(row.clientSecret)
  return { clientId: row.clientId, clientSecret: secret }
}

/**
 * X is BYOK: a workspace's own developer app is required. Other networks still
 * use the platform app from env, with a per-workspace override winning when set.
 */
export async function resolveApp(
  network: Network,
  tenantId: number | null,
): Promise<AppCredentials | null> {
  if (tenantId != null) {
    const own = await getTenantApp(network, tenantId)
    if (own) return own
  }
  const pairs: Record<Network, [string, string]> = {
    facebook: ["META_APP_ID", "META_APP_SECRET"],
    instagram: ["META_APP_ID", "META_APP_SECRET"],
    x: ["X_CLIENT_ID", "X_CLIENT_SECRET"],
    tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
    youtube: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"],
  }
  const [idKey, secretKey] = pairs[network]
  const clientId = process.env[idKey]
  const clientSecret = process.env[secretKey]
  return clientId && clientSecret ? { clientId, clientSecret } : null
}
