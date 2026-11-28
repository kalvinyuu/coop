import { createHash, randomBytes } from "node:crypto"
import { isVideoUrl, type ConnectResult, type Credential, type Provider } from "./types.js"

// X API v2: OAuth2 PKCE + tweet posting; media upload via v1.1 endpoints

const SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access", "media.write"].join(
  " ",
)

function clientId() {
  return process.env.X_CLIENT_ID!
}
function clientSecret() {
  return process.env.X_CLIENT_SECRET!
}

export function xCodeVerifier(): string {
  return randomBytes(32).toString("base64url")
}

export function xCodeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url")
}

async function xTokenRequest(body: Record<string, string>, credential?: Credential) {
  const auth = Buffer.from(`${clientId()}:${clientSecret()}`).toString("base64")
  const res = await fetch("https://api.x.com/2/oauth2/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${auth}`,
    },
    body: new URLSearchParams(body),
  })
  const json = await res.json()
  if (!res.ok) throw new Error(`X: ${json.error_description || json.error || res.statusText}`)
  return json
}

async function uploadImage(url: string, token: string): Promise<string> {
  // simple upload: fetch media from R2, base64 POST (≤5MB images)
  const mediaRes = await fetch(url)
  if (!mediaRes.ok) throw new Error(`X media fetch failed: ${url}`)
  const buf = Buffer.from(await mediaRes.arrayBuffer())
  const res = await fetch("https://upload.x.com/1.1/media/upload.json", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: new URLSearchParams({ media_data: buf.toString("base64") }),
  })
  const json = await res.json()
  if (!res.ok) throw new Error(`X media upload: ${JSON.stringify(json)}`)
  return json.media_id_string
}

async function uploadVideo(url: string, token: string): Promise<string> {
  // chunked INIT/APPEND/FINALIZE for video
  const mediaRes = await fetch(url)
  if (!mediaRes.ok) throw new Error(`X media fetch failed: ${url}`)
  const buf = Buffer.from(await mediaRes.arrayBuffer())

  const init = await (
    await fetch(
      "https://upload.x.com/1.1/media/upload.json?command=INIT" +
        `&total_bytes=${buf.length}&media_type=video/mp4`,
      { method: "POST", headers: { Authorization: `Bearer ${token}` } },
    )
  ).json()
  if (!init.media_id_string) throw new Error(`X video INIT: ${JSON.stringify(init)}`)
  const mediaId = init.media_id_string

  const chunkSize = 4 * 1024 * 1024
  for (let i = 0, index = 0; i < buf.length; i += chunkSize, index++) {
    const form = new FormData()
    form.set("command", "APPEND")
    form.set("media_id", mediaId)
    form.set("segment_index", String(index))
    form.set("media", new Blob([new Uint8Array(buf.subarray(i, i + chunkSize))]))
    const appendRes = await fetch("https://upload.x.com/1.1/media/upload.json", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    })
    if (!appendRes.ok) throw new Error(`X video APPEND failed at segment ${index}`)
  }

  const fin = await (
    await fetch(`https://upload.x.com/1.1/media/upload.json?command=FINALIZE&media_id=${mediaId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json()
  if (fin.error) throw new Error(`X video FINALIZE: ${JSON.stringify(fin)}`)
  return mediaId
}

export const xProvider: Provider = {
  authUrl(state, codeChallenge, redirectUri) {
    const url = new URL("https://x.com/i/oauth2/authorize")
    url.searchParams.set("response_type", "code")
    url.searchParams.set("client_id", clientId())
    url.searchParams.set("redirect_uri", redirectUri)
    url.searchParams.set("state", state)
    url.searchParams.set("scope", SCOPES)
    url.searchParams.set("code_challenge", codeChallenge)
    url.searchParams.set("code_challenge_method", "S256")
    return url.toString()
  },

  async exchangeCode(code, codeVerifier, redirectUri): Promise<ConnectResult> {
    const token = await xTokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    })
    const me = await (
      await fetch("https://api.x.com/2/users/me", {
        headers: { Authorization: `Bearer ${token.access_token}` },
      })
    ).json()
    if (!me.data) throw new Error(`X me: ${JSON.stringify(me)}`)
    const credential: Credential = {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: new Date(Date.now() + token.expires_in * 1000).toISOString(),
    }
    return {
      accounts: [
        {
          externalId: me.data.id,
          handle: me.data.username,
          credential,
          meta: { name: me.data.name },
        },
      ],
    }
  },

  async publish(input) {
    const { content, mediaUrls, credential } = input
    const mediaIds: string[] = []
    for (const url of mediaUrls.slice(0, 4)) {
      mediaIds.push(
        isVideoUrl(url)
          ? await uploadVideo(url, credential.accessToken)
          : await uploadImage(url, credential.accessToken),
      )
    }
    const res = await fetch("https://api.x.com/2/tweets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: content,
        ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}),
      }),
    })
    const json = await res.json()
    if (!res.ok || !json.data) throw new Error(`X tweet: ${JSON.stringify(json)}`)
    return { externalId: json.data.id }
  },

  async refresh(credential) {
    if (!credential.refreshToken) return null
    const token = await xTokenRequest({
      grant_type: "refresh_token",
      refresh_token: credential.refreshToken,
    })
    return {
      credential: {
        ...credential,
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: new Date(Date.now() + token.expires_in * 1000).toISOString(),
      },
      expiresAt: new Date(Date.now() + token.expires_in * 1000),
    }
  },
}
