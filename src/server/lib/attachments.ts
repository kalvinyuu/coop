import type { ChatAttachment } from "@shopg41/db"
import { publicMediaKey, publicObjectUrl, putMedia } from "@shopg41/media"

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

export async function rehostBytes(
  tenantId: number | null,
  bytes: Uint8Array,
  contentType: string,
  name?: string,
  width?: number,
  height?: number,
): Promise<ChatAttachment | null> {
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) return null
  try {
    const key = publicMediaKey(tenantId, contentType)
    await putMedia({
      bucket: "public",
      key,
      bytes,
      contentType,
      cacheControl: "public, max-age=31536000, immutable",
    })
    return { url: publicObjectUrl(key), name, contentType, width, height }
  } catch (err) {
    console.warn(`[coop] attachment rehost failed: ${String(err)}`)
    return null
  }
}

export async function downloadAttachment(
  url: string,
  headers?: Record<string, string>,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) })
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) return null
    return {
      bytes,
      contentType: res.headers.get("content-type") || "application/octet-stream",
    }
  } catch {
    return null
  }
}

/** Rehost a public URL; falls back to the original URL so the thread still shows something. */
export async function rehostUrl(
  tenantId: number | null,
  url: string,
  name?: string,
  contentType?: string,
): Promise<ChatAttachment> {
  const downloaded = await downloadAttachment(url)
  if (!downloaded) return { url, name, contentType }
  const rehosted = await rehostBytes(
    tenantId,
    downloaded.bytes,
    contentType || downloaded.contentType,
    name,
  )
  return rehosted ?? { url, name, contentType }
}
