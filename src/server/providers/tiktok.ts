import { createHash, randomBytes } from "node:crypto"
import { isVideoUrl, type ConnectResult, type Credential, type Provider } from "./types.js"

// TikTok Content Posting API — direct post (video.publish scope).
// Until the app passes TikTok's audit, all posts are forced SELF_ONLY (private).

const BASE = "https://open.tiktokapis.com"

function clientKey() {
  return process.env.TIKTOK_CLIENT_KEY!
}
function clientSecret() {
  return process.env.TIKTOK_CLIENT_SECRET!
}

export function tiktokCodeVerifier(): string {
  return randomBytes(32).toString("base64url")
}

export function tiktokCodeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url")
}

async function tokenRequest(body: Record<string, string>) {
  const res = await fetch(`${BASE}/v2/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  })
  const json = await res.json()
  if (!res.ok || json.error) {
    throw new Error(`TikTok token: ${json.error_description || json.error || res.statusText}`)
  }
  return json
}

// TikTok forces SELF_ONLY until the app passes the Content Posting audit. We
// still pick the most public level the creator allows, so audited apps publish
// publicly instead of staying private.
const PRIVACY_ORDER = [
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
]

export function mostPublicPrivacy(options?: string[]): string {
  return PRIVACY_ORDER.find((level) => options?.includes(level)) ?? "SELF_ONLY"
}

export const tiktokProvider: Provider = {
  authUrl(state, codeChallenge, redirectUri) {
    const url = new URL("https://www.tiktok.com/v2/auth/authorize/")
    url.searchParams.set("client_key", clientKey())
    url.searchParams.set("scope", "user.info.basic,video.publish")
    url.searchParams.set("response_type", "code")
    url.searchParams.set("redirect_uri", redirectUri)
    url.searchParams.set("state", state)
    url.searchParams.set("code_challenge", codeChallenge)
    url.searchParams.set("code_challenge_method", "S256")
    return url.toString()
  },

  async exchangeCode(code, codeVerifier, redirectUri): Promise<ConnectResult> {
    const token = await tokenRequest({
      client_key: clientKey(),
      client_secret: clientSecret(),
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    })
    const credential: Credential = {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: new Date(Date.now() + token.expires_in * 1000).toISOString(),
      openId: token.open_id,
    }
    // creator_info: nickname display + privacy options are audit requirements
    let meta: Record<string, unknown> = { privacyLevel: "SELF_ONLY" }
    try {
      const info = await (
        await fetch(`${BASE}/v2/post/publish/creator_info/query/`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token.access_token}`,
            "Content-Type": "application/json; charset=UTF-8",
          },
          body: JSON.stringify({}),
        })
      ).json()
      if (info.data?.creator_nickname) {
        meta = {
          ...meta,
          nickname: info.data.creator_nickname,
          privacyOptions: info.data.privacy_level_options,
          privacyLevel: mostPublicPrivacy(info.data.privacy_level_options),
          maxVideoDurationSec: info.data.max_video_post_duration_sec,
        }
      }
    } catch {
      // non-fatal — creator info is display-only
    }
    const handle = (meta.nickname as string) || token.open_id || "tiktok"
    return {
      accounts: [
        {
          externalId: token.open_id,
          handle,
          credential,
          meta,
        },
      ],
    }
  },

  async publish(input) {
    const { content, mediaUrls, credential, meta } = input
    const videoUrl = mediaUrls.find((u) => isVideoUrl(u))
    if (!videoUrl) {
      throw new Error("TikTok requires exactly one video (MP4) — no text-only posts")
    }
    const res = await fetch(`${BASE}/v2/post/publish/video/init/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify({
        post_info: {
          title: content.slice(0, 2200),
          privacy_level: (meta.privacyLevel as string) || "SELF_ONLY",
          disable_comment: false,
          disable_duet: false,
          disable_stitch: false,
          is_aigc: false,
        },
        source_info: {
          source: "PULL_FROM_URL",
          video_url: videoUrl,
        },
      }),
    })
    const json = await res.json()
    if (!res.ok || json.error?.code !== "ok") {
      throw new Error(`TikTok publish: ${JSON.stringify(json.error || json)}`)
    }
    return { processingRef: json.data.publish_id }
  },

  async checkProcessing(ref, credential) {
    const res = await fetch(`${BASE}/v2/post/publish/status/fetch/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify({ publish_id: ref }),
    })
    const json = await res.json()
    if (!res.ok) return { done: false }
    const status = json.data?.status
    if (status === "PUBLISH_COMPLETE") return { done: true, externalId: ref }
    if (status === "PUBLISH_FAILED") {
      return { done: true, error: json.data?.fail_reason || "TikTok publish failed" }
    }
    return { done: false }
  },

  async refresh(credential) {
    if (!credential.refreshToken) return null
    const token = await tokenRequest({
      client_key: clientKey(),
      client_secret: clientSecret(),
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
