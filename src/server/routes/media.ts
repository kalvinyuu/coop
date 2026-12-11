import { createMediaRoutes, createMediaShareRoutes, type MediaCaller } from "@shopg41/media"
import { getUserId, getWorkspace } from "../lib/auth.js"

async function callerFor(c: Parameters<typeof getUserId>[0]): Promise<MediaCaller | null> {
  const userId = await getUserId(c)
  if (!userId) return null
  const ws = await getWorkspace(c)
  if (!ws) return null

  const scopes =
    ws.role === "owner"
      ? ["admin", "media:admin", "media:share"]
      : ws.role === "approver"
        ? ["media:read", "media:write", "media:share"]
        : ["media:read", "media:write"]

  return {
    userId,
    tenantId: ws.tenantId,
    isTenantOwner: ws.role === "owner",
    scopes,
  }
}

/** Social posts need public URLs, so coop uploads publish by default. */
const media = createMediaRoutes({ getCaller: callerFor, defaultVisibility: "public" })
export const mediaShare = createMediaShareRoutes()
export default media
