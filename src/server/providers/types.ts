export type Network = "facebook" | "instagram" | "x" | "tiktok"

export const NETWORKS: Network[] = ["facebook", "instagram", "x", "tiktok"]

export interface Credential {
  accessToken: string
  refreshToken?: string
  expiresAt?: string // ISO date
  [k: string]: unknown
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

export interface Provider {
  authUrl(state: string, codeChallenge: string, redirectUri: string): string
  exchangeCode(code: string, codeVerifier: string, redirectUri: string): Promise<ConnectResult>
  publish(input: PublishInput): Promise<PublishResult>
  // poll an async publish (instagram container, tiktok publish_id)
  checkProcessing?(
    ref: string,
    credential: Credential,
    meta: Record<string, unknown>,
  ): Promise<{ done: boolean; externalId?: string; error?: string }>
  // return new credential + expiry, or null if not needed
  refresh?(credential: Credential): Promise<{ credential: Credential; expiresAt?: Date } | null>
}

export function isVideoUrl(url: string): boolean {
  return /\.(mp4|mov|m4v|webm|avi)(\?|$)/i.test(url)
}
