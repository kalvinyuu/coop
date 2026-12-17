import { isVideoUrl, type AppCredentials, type ConnectResult, type Provider } from "./types.js"

// YouTube Data API v3 — resumable video upload. DMs do not exist on YouTube.

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN = "https://oauth2.googleapis.com/token"
const API = "https://www.googleapis.com/youtube/v3"
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos"

const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
].join(" ")

function appCredentials(app?: AppCredentials) {
  const clientId = app?.clientId || process.env.YOUTUBE_CLIENT_ID
  const clientSecret = app?.clientSecret || process.env.YOUTUBE_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    throw new Error("YouTube OAuth not configured — set YOUTUBE_CLIENT_ID/SECRET")
  }
  return { clientId, clientSecret }
}

async function tokenRequest(body: Record<string, string>, app?: AppCredentials) {
  const { clientId, clientSecret } = appCredentials(app)
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...body, client_id: clientId, client_secret: clientSecret }),
  })
  const json = await res.json()
  if (!res.ok) throw new Error(`YouTube token: ${json.error_description || json.error}`)
  return json
}

function clean(text: string): string {
  // YouTube rejects angle brackets in title/description
  return text.replace(/[<>]/g, "")
}

function privacyStatus(meta: Record<string, unknown>): string {
  const value = String(meta.privacy || process.env.YOUTUBE_DEFAULT_PRIVACY || "public")
  return ["public", "unlisted", "private"].includes(value) ? value : "public"
}

export const youtubeProvider: Provider = {
  authUrl(state, _codeChallenge, redirectUri, app) {
    const { clientId } = appCredentials(app)
    const url = new URL(AUTH)
    url.searchParams.set("response_type", "code")
    url.searchParams.set("client_id", clientId)
    url.searchParams.set("redirect_uri", redirectUri)
    url.searchParams.set("scope", SCOPES)
    url.searchParams.set("state", state)
    url.searchParams.set("access_type", "offline")
    url.searchParams.set("prompt", "consent")
    url.searchParams.set("include_granted_scopes", "true")
    return url.toString()
  },

  async exchangeCode(code, _verifier, redirectUri, app): Promise<ConnectResult> {
    const token = await tokenRequest(
      { grant_type: "authorization_code", code, redirect_uri: redirectUri },
      app,
    )
    const res = await fetch(`${API}/channels?part=snippet&mine=true`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
    })
    const json = await res.json()
    if (!res.ok) throw new Error(`YouTube channel: ${JSON.stringify(json.error || json)}`)
    const channel = json.items?.[0]
    if (!channel) {
      throw new Error("YouTube: this Google account has no channel — create one first")
    }
    return {
      accounts: [
        {
          externalId: channel.id,
          handle: channel.snippet?.title || channel.id,
          credential: {
            accessToken: token.access_token,
            refreshToken: token.refresh_token,
            expiresAt: new Date(Date.now() + token.expires_in * 1000).toISOString(),
          },
          meta: { channelId: channel.id, title: channel.snippet?.title },
          expiresAt: new Date(Date.now() + token.expires_in * 1000),
        },
      ],
    }
  },

  async publish({ content, mediaUrls, credential, meta }) {
    const videoUrl = mediaUrls.find((url) => isVideoUrl(url))
    if (!videoUrl) throw new Error("YouTube needs one video (MP4/MOV) — no text-only posts")
    const media = await fetch(videoUrl)
    if (!media.ok) throw new Error(`YouTube media fetch failed: ${videoUrl}`)
    // shortcut: the whole video is buffered in memory — stream it if uploads grow
    const bytes = Buffer.from(await media.arrayBuffer())

    const title = clean(content.split("\n").find((line) => line.trim()) || "Untitled").slice(0, 100)
    const description = clean(content).slice(0, 5000)
    const init = await fetch(`${UPLOAD}?uploadType=resumable&part=snippet,status`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "video/*",
        "X-Upload-Content-Length": String(bytes.length),
      },
      body: JSON.stringify({
        snippet: { title, description },
        status: {
          privacyStatus: privacyStatus(meta),
          // Legal declaration made on the channel owner's behalf; set per
          // account when a made-for-kids toggle exists.
          selfDeclaredMadeForKids: meta.madeForKids === true,
        },
      }),
    })
    const location = init.headers.get("location")
    if (!init.ok || !location) {
      const body = await init.text()
      throw new Error(`YouTube upload init: ${body.slice(0, 300)}`)
    }
    const upload = await fetch(location, {
      method: "PUT",
      headers: { "Content-Type": "video/*", "Content-Length": String(bytes.length) },
      body: bytes,
    })
    const json = await upload.json()
    if (!upload.ok || !json.id) {
      throw new Error(`YouTube upload: ${JSON.stringify(json.error || json)}`)
    }
    return { externalId: json.id }
  },

  async refresh(credential, app) {
    if (!credential.refreshToken) return null
    const token = await tokenRequest(
      { grant_type: "refresh_token", refresh_token: credential.refreshToken },
      app,
    )
    return {
      credential: {
        ...credential,
        accessToken: token.access_token,
        // Google only returns a new refresh token on first consent
        refreshToken: token.refresh_token || credential.refreshToken,
        expiresAt: new Date(Date.now() + token.expires_in * 1000).toISOString(),
      },
      expiresAt: new Date(Date.now() + token.expires_in * 1000),
    }
  },
}
