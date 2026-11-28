import { randomUUID, randomBytes } from "node:crypto"
import { Hono } from "hono"
import { and, eq } from "drizzle-orm"
import { schema } from "@shopg41/db"
import { db } from "../auth/index.js"
import { getProvider, makeCodeChallenge } from "../providers/index.js"
import { NETWORKS, type Network } from "../providers/types.js"
import { encryptJson } from "../lib/crypto.js"
import { getUserId, getWorkspace } from "../lib/auth.js"

const { socialAccounts } = schema

// ponytail: in-memory OAuth state (PKCE verifier + anti-CSRF); single process only
const pendingStates = new Map<string, { network: Network; verifier: string; createdAt: number }>()
const STATE_TTL_MS = 10 * 60 * 1000

function frontendUrl(): string {
  return process.env.FRONTEND_URL || "http://localhost:5174"
}

function redirectUri(network: Network): string {
  // goes through the vite proxy so the better-auth session cookie is first-party
  return `${frontendUrl()}/api/accounts/callback/${network}`
}

const accounts = new Hono()

accounts.get("/", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const rows = await db
    .select({
      id: socialAccounts.id,
      network: socialAccounts.network,
      handle: socialAccounts.handle,
      externalId: socialAccounts.externalId,
      meta: socialAccounts.meta,
      expiresAt: socialAccounts.expiresAt,
    })
    .from(socialAccounts)
    .where(eq(socialAccounts.tenantId, ws.tenantId))
  return c.json(rows)
})

accounts.get("/connect/:network", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  const network = c.req.param("network") as Network
  if (!NETWORKS.includes(network)) {
    return c.json({ error: "Unknown network" }, 400)
  }
  const provider = getProvider(network)!
  const missing = ["facebook", "instagram"].includes(network)
    ? !process.env.META_APP_ID
    : network === "x"
      ? !process.env.X_CLIENT_ID
      : !process.env.TIKTOK_CLIENT_KEY
  if (missing) {
    return c.json({ error: `${network} OAuth not configured — set credentials in .env` }, 400)
  }
  const state = randomBytes(16).toString("hex")
  const { verifier, challenge } = makeCodeChallenge(network)
  pendingStates.set(state, { network, verifier, createdAt: Date.now() })
  return c.redirect(provider.authUrl(state, challenge, redirectUri(network)))
})

accounts.get("/callback/:network", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.redirect(`${frontendUrl()}/settings?error=unauthorized`)
  const network = c.req.param("network") as Network
  const state = c.req.query("state")
  const code = c.req.query("code")
  const pending = state ? pendingStates.get(state) : undefined
  if (!pending || pending.network !== network || Date.now() - pending.createdAt > STATE_TTL_MS) {
    return c.redirect(`${frontendUrl()}/settings?error=invalid_state`)
  }
  pendingStates.delete(state!)
  const provider = getProvider(network)
  if (!provider || !code) {
    return c.redirect(`${frontendUrl()}/settings?error=oauth_failed`)
  }
  try {
    const result = await provider.exchangeCode(code, pending.verifier, redirectUri(network))
    const ws = await getWorkspace(c)
    if (!ws) return c.redirect(`${frontendUrl()}/settings?error=no_workspace`)
    for (const account of result.accounts) {
      // one row per workspace+network+external id — re-connecting refreshes credentials
      const [existing] = await db
        .select()
        .from(socialAccounts)
        .where(
          and(
            eq(socialAccounts.tenantId, ws.tenantId),
            eq(socialAccounts.network, network),
            eq(socialAccounts.externalId, account.externalId),
          ),
        )
      const values = {
        handle: account.handle,
        credential: encryptJson(account.credential),
        meta: account.meta,
        expiresAt: account.expiresAt ?? null,
        updatedAt: new Date(),
      }
      if (existing) {
        await db.update(socialAccounts).set(values).where(eq(socialAccounts.id, existing.id))
      } else {
        await db.insert(socialAccounts).values({
          id: randomUUID(),
          userId,
          tenantId: ws.tenantId,
          network,
          externalId: account.externalId,
          ...values,
        })
      }
    }
    return c.redirect(`${frontendUrl()}/settings?connected=${network}`)
  } catch (err) {
    console.error("[coop] oauth callback failed:", err)
    return c.redirect(
      `${frontendUrl()}/settings?error=${encodeURIComponent(String((err as Error).message || err).slice(0, 200))}`,
    )
  }
})

accounts.delete("/:id", async (c) => {
  const ws = await getWorkspace(c)
  if (!ws) return c.json({ error: "No workspace" }, 403)
  await db
    .delete(socialAccounts)
    .where(and(eq(socialAccounts.id, c.req.param("id")), eq(socialAccounts.tenantId, ws.tenantId)))
  return c.json({ ok: true })
})

export default accounts
