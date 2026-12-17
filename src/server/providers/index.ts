import { metaProvider } from "./meta.js"
import { xProvider, xCodeChallenge, xCodeVerifier } from "./x.js"
import { tiktokProvider, tiktokCodeChallenge, tiktokCodeVerifier } from "./tiktok.js"
import { youtubeProvider } from "./youtube.js"
import type { Network, Provider } from "./types.js"

export const providers: Record<Network, Provider> = {
  facebook: metaProvider,
  instagram: metaProvider,
  x: xProvider,
  tiktok: tiktokProvider,
  youtube: youtubeProvider,
}

export function getProvider(network: string): Provider | null {
  return (providers as Record<string, Provider>)[network] ?? null
}

// x + tiktok use PKCE: verifier is generated at /connect and consumed at /callback
export function makeCodeChallenge(network: Network): {
  verifier: string
  challenge: string
} {
  if (network === "x") {
    const verifier = xCodeVerifier()
    return { verifier, challenge: xCodeChallenge(verifier) }
  }
  if (network === "tiktok") {
    const verifier = tiktokCodeVerifier()
    return { verifier, challenge: tiktokCodeChallenge(verifier) }
  }
  return { verifier: "", challenge: "" }
}
