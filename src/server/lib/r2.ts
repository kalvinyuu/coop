import { randomBytes } from "node:crypto"
import { publicObjectUrl, putMedia } from "@shopg41/media"

export function generateObjectKey(bytes = 24): string {
  return randomBytes(bytes).toString("hex")
}

export function tenantKey(tenantId: number | null, key = generateObjectKey()): string {
  const folder = tenantId ? `tenants/${tenantId}` : "misc"
  return `${folder}/${key}`
}

export async function uploadImageToR2(
  key: string,
  data: ArrayBuffer,
  contentType: string,
): Promise<string> {
  await putMedia({
    bucket: "public",
    key,
    bytes: new Uint8Array(data),
    contentType,
  })
  return publicObjectUrl(key)
}
