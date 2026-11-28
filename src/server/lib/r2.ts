import { randomBytes } from "node:crypto"
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3"

const endpoint = process.env.ENDPOINT!
const bucket = process.env.BUCKET_IMAGES!
const publicUrl = process.env.PUBLIC_IMAGE_URL || "https://pub-example.r2.dev"

export const r2 = new S3Client({
  region: "auto",
  endpoint,
  credentials: {
    accessKeyId: process.env.ADMIN_ACCESS_KEY_ID!,
    secretAccessKey: process.env.ADMIN_SECRET_ACCESS_KEY!,
  },
})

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
  await r2.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: new Uint8Array(data),
      ContentType: contentType,
    }),
  )
  return `${publicUrl}/${key}`
}
