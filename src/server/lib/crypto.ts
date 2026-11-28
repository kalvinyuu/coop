import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto"

// The salt and dev fallback keep their pre-rename values on purpose: both feed
// the derived key, so changing either makes every stored credential undecryptable.
// `SOCIALBEE_ENCRYPTION_KEY` stays as the fallback for boxes that have not
// rotated their .env yet.
const key = scryptSync(
  process.env.COOP_ENCRYPTION_KEY ||
    process.env.SOCIALBEE_ENCRYPTION_KEY ||
    "socialbee-dev-key-change-me",
  "socialbee-cred-salt",
  32,
)

export function encryptJson(data: unknown): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  const enc = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()])
  return [
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    enc.toString("base64"),
  ].join(".")
}

export function decryptJson<T>(payload: string): T {
  const [ivB64, tagB64, dataB64] = payload.split(".")
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"))
  decipher.setAuthTag(Buffer.from(tagB64, "base64"))
  const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()])
  return JSON.parse(dec.toString("utf8"))
}
