import {
  isVideoUrl,
  type ConnectResult,
  type Provider,
  type PublishInput,
  type PublishResult,
  type SentDm,
} from "./types.js"

const GRAPH = "https://graph.facebook.com/v21.0"
// one Meta app covers both facebook pages + linked instagram business accounts
// (no app review needed for pages/accounts you own — dev mode + tester roles)

const SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "pages_manage_metadata",
  "pages_messaging",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_business_manage_messages",
].join(",")

function appId() {
  return process.env.META_APP_ID!
}
function appSecret() {
  return process.env.META_APP_SECRET!
}

async function graph(path: string, params: Record<string, string>, method = "GET") {
  const url = new URL(`${GRAPH}/${path}`)
  if (method === "GET") Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v))
  const res = await fetch(url.toString(), {
    method,
    ...(method === "POST"
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(params) }
      : {}),
  })
  const json = await res.json()
  if (!res.ok || json.error) {
    throw new Error(`Meta: ${json.error?.message || res.statusText}`)
  }
  return json
}

export const metaProvider: Provider = {
  authUrl(state, _codeChallenge, redirectUri) {
    const url = new URL(`https://www.facebook.com/v21.0/dialog/oauth`)
    url.searchParams.set("client_id", appId())
    url.searchParams.set("redirect_uri", redirectUri)
    url.searchParams.set("state", state)
    url.searchParams.set("scope", SCOPES)
    return url.toString()
  },

  async exchangeCode(code, _verifier, redirectUri): Promise<ConnectResult> {
    // short-lived user token
    const short = await graph("oauth/access_token", {
      client_id: appId(),
      client_secret: appSecret(),
      redirect_uri: redirectUri,
      code,
    })
    // long-lived user token (~60d); page tokens derived from it never expire
    const long = await graph("oauth/access_token", {
      grant_type: "fb_exchange_token",
      client_id: appId(),
      client_secret: appSecret(),
      fb_exchange_token: short.access_token,
    })
    const userToken = long.access_token

    const pages = await graph("me/accounts", {
      access_token: userToken,
      fields: "id,name,access_token,instagram_business_account{id,username}",
    })

    const accounts: ConnectResult["accounts"] = []
    for (const page of pages.data ?? []) {
      accounts.push({
        externalId: page.id,
        handle: page.name,
        // page access tokens are long-lived
        credential: { accessToken: page.access_token },
        meta: { pageId: page.id },
      })
      const ig = page.instagram_business_account
      if (ig) {
        accounts.push({
          externalId: ig.id,
          handle: ig.username || "instagram",
          // IG publishing uses the page token against the IG user id
          credential: { accessToken: page.access_token },
          meta: { igUserId: ig.id, linkedPageId: page.id },
        })
      }
    }
    if (!accounts.length) {
      throw new Error("Meta: no pages found — grant access to at least one page")
    }
    return { accounts }
  },

  async publish(input: PublishInput): Promise<PublishResult> {
    const { content, mediaUrls, credential, meta } = input
    const token = credential.accessToken

    if (meta.igUserId) {
      // instagram: container flow (async)
      if (!mediaUrls.length) {
        throw new Error("Instagram requires at least one image or video")
      }
      const video = isVideoUrl(mediaUrls[0])
      const container = await graph(`${meta.igUserId}/media`, {
        access_token: token,
        ...(video ? { media_type: "REELS", video_url: mediaUrls[0] } : { image_url: mediaUrls[0] }),
        caption: content,
      })
      return { processingRef: container.id }
    }

    // facebook page
    const pageId = meta.pageId as string
    if (mediaUrls.length) {
      const video = isVideoUrl(mediaUrls[0])
      if (video) {
        const r = await graph(`${pageId}/videos`, {
          access_token: token,
          file_url: mediaUrls[0],
          description: content,
        })
        return { externalId: r.id }
      }
      const r = await graph(`${pageId}/photos`, {
        access_token: token,
        url: mediaUrls[0],
        caption: content,
      })
      return { externalId: r.post_id || r.id }
    }
    const r = await graph(`${pageId}/feed`, {
      access_token: token,
      message: content,
    })
    return { externalId: r.id }
  },

  async checkProcessing(ref, credential, meta) {
    const status = await graph(`${ref}`, {
      access_token: credential.accessToken,
      fields: "status_code,status",
    })
    if (status.status_code === "FINISHED") {
      const published = await graph(`${meta.igUserId}/media_publish`, {
        access_token: credential.accessToken,
        creation_id: ref,
      })
      return { done: true, externalId: published.id }
    }
    if (status.status_code === "ERROR") {
      return { done: true, error: status.status || "Instagram container failed" }
    }
    return { done: false }
  },
  async sendDm({ conversationId, text, credential, meta, attachments }) {
    // page token works for both the Page thread and its linked IG account
    const id = meta.igUserId || meta.pageId
    if (!id) throw new Error("Meta: account is missing its page/IG id")
    const ig = !!meta.igUserId
    const sent: SentDm[] = []
    const send = async (message: Record<string, unknown>) => {
      const res = await fetch(`${GRAPH}/${id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          access_token: credential.accessToken,
          recipient: { id: conversationId },
          message,
          ...(ig ? {} : { messaging_type: "RESPONSE" }),
        }),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        throw new Error(`Meta DM: ${json.error?.message || res.statusText}`)
      }
      return json.message_id as string
    }
    if (text) {
      sent.push({ externalId: await send({ text }), content: text, attachments: [] })
    }
    for (const attachment of (attachments ?? []).slice(0, 4)) {
      const type = attachment.contentType?.startsWith("video/")
        ? "video"
        : attachment.contentType?.startsWith("audio/")
          ? "audio"
          : attachment.contentType?.startsWith("image/")
            ? "image"
            : "file"
      const messageId = await send({
        attachment: { type, payload: { url: attachment.url, is_reusable: false } },
      })
      sent.push({ externalId: messageId, content: "", attachments: [attachment] })
    }
    if (!sent.length) throw new Error("Meta DM: nothing to send")
    return sent
  },

  // Subscribe the page/IG account to message webhooks after OAuth. Best effort:
  // publishing still works without it, but DMs will not arrive until it does.
  async subscribe(account) {
    const token = account.credential.accessToken
    const ig = account.meta.igUserId as string | undefined
    const id = ig || (account.meta.pageId as string) || account.externalId
    const fields = ig ? "messages" : "messages,message_echoes"
    const res = await fetch(
      `${GRAPH}/${id}/subscribed_apps?access_token=${encodeURIComponent(token)}` +
        `&subscribed_fields=${encodeURIComponent(fields)}`,
      { method: "POST" },
    )
    if (!res.ok) {
      const body = await res.text()
      console.warn(`[coop] meta webhook subscription failed for ${account.handle}: ${body}`)
    }
  },
  // page/ig tokens don't expire — no refresh needed
}
