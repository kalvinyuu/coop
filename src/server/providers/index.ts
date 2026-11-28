import { metaProvider } from "./meta.js"
import { xProvider, xCodeChallenge, xCodeVerifier } from "./x.js"
import { tiktokProvider, tiktokCodeChallenge, tiktokCodeVerifier } from "./tiktok.js"
import type { Network, Provider } from "./types.js"

export const providers: Record<Network, Provider> = {
  facebook: metaProvider,
  instagram: metaProvider,
  x: xProvider,
  tiktok: tiktokProvider,
}

export function getProvider(network: string): Provider | null {
  return (providers as Record<string, Provider>)[network] ?? null
}

// x + tiktok use PKCE: verifier is generated at /connect and consumed at /callback
export function makeCodeChallenge(network: Network): {
  verifier: string
  challenge: string
} {
  const verifier = network === "x" ? xCodeVerifier() : tiktokCodeVerifier()
  return {
    verifier,
    challenge: network === "x" ? xCodeChallenge(verifier) : tiktokCodeChallenge(verifier),
  }
}
