export type Network = "facebook" | "instagram" | "x" | "tiktok" | "youtube"

export const NETWORKS: Network[] = ["facebook", "instagram", "x", "tiktok", "youtube"]

export interface Credential {
  accessToken: string
  refreshToken?: string
  expiresAt?: string // ISO date
  [k: string]: unknown
}

// A workspace's own OAuth app (BYOK). Only some networks use it today.
export interface AppCredentials {
  clientId: string
  clientSecret: string
}

export interface ConnectedAccount {
  externalId: string
  handle: string
  credential: Credential
  meta: Record<string, unknown>
  expiresAt?: Date
}

export interface ConnectResult {
  accounts: ConnectedAccount[]
}

export interface PublishInput {
  content: string
  mediaUrls: string[]
  credential: Credential
  meta: Record<string, unknown>
}

export interface PublishResult {
  // final post id (sync publish: facebook, x)
  externalId?: string
  // intermediate ref for async publish (instagram container id, tiktok publish_id)
  processingRef?: string
}

export interface DmAttachment {
  url: string
  name?: string
  contentType?: string
  width?: number
  height?: number
}

export interface DmInput {
  // provider thread id (participant id for Meta, dm_conversation_id for X)
  conversationId: string
  text: string
  credential: Credential
  meta: Record<string, unknown>
  attachments?: DmAttachment[]
}

// One DM the provider actually sent. Providers that split text + media (Meta,
// Matrix) return one entry per message so echoes dedupe against every id.
export interface SentDm {
  externalId: string
  content: string
  attachments: DmAttachment[]
}

// Normalised inbound DM, shared by webhook and pull-sync providers.
export interface IncomingDm {
  externalId: string
  conversationId: string
  senderId: string
  senderName: string
  text: string
  attachments: DmAttachment[]
  fromSelf: boolean
  createdAt: Date
}

export interface Provider {
  authUrl(state: string, codeChallenge: string, redirectUri: string, app?: AppCredentials): string
  exchangeCode(
    code: string,
    codeVerifier: string,
    redirectUri: string,
    app?: AppCredentials,
  ): Promise<ConnectResult>
  publish(input: PublishInput): Promise<PublishResult>
  // poll an async publish (instagram container, tiktok publish_id)
  checkProcessing?(
    ref: string,
    credential: Credential,
    meta: Record<string, unknown>,
  ): Promise<{ done: boolean; externalId?: string; error?: string }>
  // return new credential + expiry, or null if not needed
  refresh?(
    credential: Credential,
    app?: AppCredentials,
  ): Promise<{ credential: Credential; expiresAt?: Date } | null>
  // send a reply back to the network (inbox)
  sendDm?(input: DmInput): Promise<SentDm[]>
  // pull recent DMs, for networks without a usable webhook (X BYOK)
  syncDms?(credential: Credential, meta: Record<string, unknown>): Promise<IncomingDm[]>
  // subscribe the account to events, after OAuth (Meta)
  subscribe?(account: ConnectedAccount): Promise<void>
}

export function isVideoUrl(url: string): boolean {
  return /\.(mp4|mov|m4v|webm|avi)(\?|$)/i.test(url)
}
