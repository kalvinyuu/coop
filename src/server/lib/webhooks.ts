import { createHmac, timingSafeEqual } from "node:crypto"

// Pure verification helpers so the webhook routes stay thin and testable.

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function metaSignature(raw: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`
}

export function verifyMetaSignature(
  raw: string,
  header: string | undefined,
  secret: string,
): boolean {
  if (!header) return false
  return safeEqual(metaSignature(raw, secret), header)
}

// X CRC handshake: base64(HMAC-SHA256(consumer_secret, crc_token))
export function xCrcResponseToken(crcToken: string, consumerSecret: string): string {
  return createHmac("sha256", consumerSecret).update(crcToken).digest("base64")
}

export function xSignature(raw: string, consumerSecret: string): string {
  return `sha256=${createHmac("sha256", consumerSecret).update(raw).digest("base64")}`
}

export function verifyXSignature(
  raw: string,
  header: string | undefined,
  consumerSecret: string,
): boolean {
  if (!header) return false
  return safeEqual(xSignature(raw, consumerSecret), header)
}
