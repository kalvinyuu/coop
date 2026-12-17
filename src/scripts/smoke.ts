// bun src/scripts/smoke.ts — runnable self-check, no DB required
import { encryptJson, decryptJson } from "../server/lib/crypto.js"
import { getProvider, makeCodeChallenge } from "../server/providers/index.js"
import { isVideoUrl } from "../server/providers/types.js"
import { mostPublicPrivacy } from "../server/providers/tiktok.js"
import {
  metaSignature,
  verifyMetaSignature,
  xCrcResponseToken,
  verifyXSignature,
  xSignature,
} from "../server/lib/webhooks.js"
import { parseMatrixSync } from "../server/lib/matrix-parse.js"
import { parseDiscordMessage } from "../server/lib/discord-parse.js"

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
assert(!!getProvider("youtube"), "youtube registered")
assert(getProvider("bluesky") === null, "unknown network rejected")

// PKCE pairs
for (const n of ["x", "tiktok"] as const) {
  const { verifier, challenge } = makeCodeChallenge(n)
  assert(verifier.length > 20 && challenge.length > 20, `${n} PKCE pair generated`)
  assert(verifier !== challenge, `${n} verifier != challenge`)
}
assert(makeCodeChallenge("youtube").verifier === "", "non-PKCE provider needs no verifier")

// webhook signatures
const raw = '{"hello":"world"}'
assert(
  verifyMetaSignature(raw, metaSignature(raw, "app-secret"), "app-secret"),
  "meta signature ok",
)
assert(!verifyMetaSignature(raw, "sha256=deadbeef", "app-secret"), "meta signature rejected")
assert(xCrcResponseToken("crc", "secret").length === 44, "x crc token is base64 sha256")
assert(
  verifyXSignature(raw, xSignature(raw, "consumer-secret"), "consumer-secret"),
  "x signature ok",
)
assert(!verifyXSignature(raw, xSignature(raw, "other"), "consumer-secret"), "x signature rejected")

// TikTok: pick the most public level the creator allows (still audited by TikTok)
assert(
  mostPublicPrivacy(["SELF_ONLY", "PUBLIC_TO_EVERYONE"]) === "PUBLIC_TO_EVERYONE",
  "tiktok public",
)
assert(mostPublicPrivacy(["SELF_ONLY"]) === "SELF_ONLY", "tiktok stays private while unaudited")
assert(mostPublicPrivacy(undefined) === "SELF_ONLY", "tiktok default private")

// Matrix /sync decoding: own events skipped, room/member names, encrypted marker
const matrixSync = {
  next_batch: "s1",
  rooms: {
    join: {
      "!room:example.org": {
        state: {
          events: [
            { type: "m.room.name", content: { name: "Team" } },
            {
              type: "m.room.member",
              state_key: "@alice:example.org",
              content: { displayname: "Alice" },
            },
          ],
        },
        timeline: {
          events: [
            {
              type: "m.room.message",
              sender: "@alice:example.org",
              event_id: "$1",
              origin_server_ts: 1,
              content: { msgtype: "m.text", body: "hi" },
            },
            {
              type: "m.room.message",
              sender: "@bot:example.org",
              event_id: "$2",
              origin_server_ts: 2,
              content: { msgtype: "m.text", body: "mine" },
            },
            {
              type: "m.room.encrypted",
              sender: "@bob:example.org",
              event_id: "$3",
              origin_server_ts: 3,
              content: {},
            },
            {
              type: "m.room.message",
              sender: "@alice:example.org",
              event_id: "$4",
              origin_server_ts: 4,
              content: {
                msgtype: "m.image",
                body: "pic.png",
                url: "mxc://example.org/abc",
                info: { mimetype: "image/png", w: 10, h: 20 },
              },
            },
          ],
        },
      },
    },
    invite: { "!invited:example.org": {} },
  },
}
const parsed = parseMatrixSync(matrixSync, "@bot:example.org")
assert(parsed.messages.length === 3, "matrix skips the bot's own events")
assert(parsed.messages[0].roomName === "Team", "matrix room name")
assert(parsed.messages[0].senderName === "Alice", "matrix member display name")
assert(parsed.messages[1].text === "[encrypted message]", "matrix encrypted marker")
assert(parsed.messages[2].attachments[0]?.mxcUrl === "mxc://example.org/abc", "matrix image kept")
assert(parsed.invites[0] === "!invited:example.org", "matrix invite detected")
assert(parsed.nextBatch === "s1", "matrix next_batch carried")

// Discord MESSAGE_CREATE decoding
const discord = {
  id: "100",
  channel_id: "200",
  guild_id: "300",
  content: "hi",
  timestamp: "2026-12-13T00:00:00.000Z",
  author: { id: "400", username: "alice", global_name: "Alice" },
  member: { nick: "Ali" },
  attachments: [],
}
const dm = parseDiscordMessage(discord, "bot")
assert(dm?.authorName === "Ali" && dm.text === "hi", "discord message parsed")
assert(dm?.createdAt.toISOString() === "2026-12-13T00:00:00.000Z", "discord timestamp")
assert(
  parseDiscordMessage({ ...discord, author: { ...discord.author, bot: true } }, "bot") === null,
  "discord ignores bots",
)
assert(
  parseDiscordMessage({ ...discord, author: { ...discord.author, id: "bot" } }, "bot") === null,
  "discord ignores the bridge bot",
)
assert(
  parseDiscordMessage({ ...discord, content: "" }, "bot") === null,
  "discord drops empty messages",
)
const withImage = parseDiscordMessage(
  {
    ...discord,
    content: "",
    attachments: [{ id: "1", url: "https://cdn.discordapp.com/a.png", content_type: "image/png" }],
  },
  "bot",
)
assert(withImage?.attachments.length === 1, "discord attachment-only message kept")

// media detection
assert(isVideoUrl("https://x.com/r2/video.mp4"), "mp4 detected as video")
assert(isVideoUrl("https://x.com/r2/clip.mov?w=1"), "mov with query detected")
assert(!isVideoUrl("https://x.com/r2/photo.png"), "png is not video")

console.log("smoke: all passed")
