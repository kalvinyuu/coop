// bun src/scripts/smoke.ts — runnable self-check, no DB required
import { encryptJson, decryptJson } from "../server/lib/crypto.js"
import { getProvider, makeCodeChallenge } from "../server/providers/index.js"
import { isVideoUrl } from "../server/providers/types.js"

function assert(cond: boolean, label: string) {
  if (!cond) {
    console.error(`FAIL: ${label}`)
    process.exit(1)
  }
  console.log(`ok: ${label}`)
}

// credential encryption round-trip (token storage money path)
const cred = { accessToken: "secret-token-123", refreshToken: "rt-456" }
const sealed = encryptJson(cred)
assert(!sealed.includes("secret-token-123"), "ciphertext hides the token")
assert(JSON.stringify(decryptJson(sealed)) === JSON.stringify(cred), "decrypt restores credential")

// tamper detection (GCM auth tag)
const [iv, tag, data] = sealed.split(".")
const tampered = [iv, tag, Buffer.from(data, "base64").slice(1).toString("base64")].join(".")
let threw = false
try {
  decryptJson(tampered)
} catch {
  threw = true
}
assert(threw, "tampered ciphertext rejected")

// provider registry
assert(getProvider("facebook") === getProvider("instagram"), "meta serves fb+ig")
assert(!!getProvider("x") && !!getProvider("tiktok"), "x + tiktok registered")
assert(getProvider("bluesky") === null, "unknown network rejected")

// PKCE pairs
for (const n of ["x", "tiktok"] as const) {
  const { verifier, challenge } = makeCodeChallenge(n)
  assert(verifier.length > 20 && challenge.length > 20, `${n} PKCE pair generated`)
  assert(verifier !== challenge, `${n} verifier != challenge`)
}

// media detection
assert(isVideoUrl("https://x.com/r2/video.mp4"), "mp4 detected as video")
assert(isVideoUrl("https://x.com/r2/clip.mov?w=1"), "mov with query detected")
assert(!isVideoUrl("https://x.com/r2/photo.png"), "png is not video")

console.log("smoke: all passed")
