import { and, asc, eq, isNotNull, lte, or } from "drizzle-orm"
import { schema, withPlatform } from "@shopg41/db"
import { db } from "../auth/index.js"
import { getProvider } from "../providers/index.js"
import type { Credential, Network } from "../providers/types.js"
import { decryptJson, encryptJson } from "./crypto.js"
import { resolveApp } from "./apps.js"
import { sendEmail } from "./ses.js"

const { socialAccounts, socialPosts, socialPostTargets, user } = schema

const TERMINAL = ["published", "partial", "failed"]

async function recomputePostStatus(postId: string): Promise<void> {
  const targets = await db
    .select()
    .from(socialPostTargets)
    .where(eq(socialPostTargets.postId, postId))
  if (!targets.length) return

  const allPublished = targets.every((t) => t.status === "published")
  const allFailed = targets.every((t) => t.status === "failed")
  const next = allPublished
    ? "published"
    : allFailed
      ? "failed"
      : targets.some((t) => TERMINAL.includes(t.status))
        ? "partial"
        : "publishing"

  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, postId))
  if (!post) return

  const wasTerminal = TERMINAL.includes(post.status)
  await db
    .update(socialPosts)
    .set({ status: next, updatedAt: new Date() })
    .where(eq(socialPosts.id, postId))

  // one alert email per post when it reaches a terminal state
  if (!wasTerminal && TERMINAL.includes(next)) {
    const [owner] = await db.select().from(user).where(eq(user.id, post.userId))
    if (owner?.email) {
      const published = targets.filter((t) => t.status === "published").length
      const failed = targets.filter((t) => t.status === "failed")
      const subject =
        next === "published"
          ? `coop: post published (${published}/${targets.length})`
          : `coop: post ${next} — ${published}/${targets.length} delivered`
      const html =
        `<p>Post "${post.content.slice(0, 60)}…" finished with status <b>${next}</b>.</p>` +
        (failed.length
          ? `<ul>${failed
              .map((t) => `<li><b>${t.network}</b>: ${t.error || "failed"}</li>`)
              .join("")}</ul>`
          : "")
      await sendEmail(owner.email, subject, html)
    }
  }
}

async function publishPost(post: typeof socialPosts.$inferSelect): Promise<void> {
  const targets = await db
    .select()
    .from(socialPostTargets)
    .where(and(eq(socialPostTargets.postId, post.id), eq(socialPostTargets.status, "pending")))
  if (!targets.length) return

  for (const target of targets) {
    const [account] = await db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, target.accountId))
    if (!account) {
      await db
        .update(socialPostTargets)
        .set({ status: "failed", error: "account deleted" })
        .where(eq(socialPostTargets.id, target.id))
      continue
    }
    const provider = getProvider(account.network)
    if (!provider) {
      await db
        .update(socialPostTargets)
        .set({ status: "failed", error: `no provider for ${account.network}` })
        .where(eq(socialPostTargets.id, target.id))
      continue
    }
    try {
      const credential = decryptJson<Credential>(account.credential)
      const override = post.overrides?.[target.network]?.content
      const result = await provider.publish({
        content: override || post.content,
        mediaUrls: post.mediaUrls || [],
        credential,
        meta: account.meta || {},
      })
      if (result.processingRef) {
        await db
          .update(socialPostTargets)
          .set({
            status: "processing",
            externalPostId: result.processingRef,
          })
          .where(eq(socialPostTargets.id, target.id))
      } else {
        await db
          .update(socialPostTargets)
          .set({
            status: "published",
            externalPostId: result.externalId,
            publishedAt: new Date(),
          })
          .where(eq(socialPostTargets.id, target.id))
      }
    } catch (err) {
      await db
        .update(socialPostTargets)
        .set({ status: "failed", error: String((err as Error).message || err) })
        .where(eq(socialPostTargets.id, target.id))
    }
  }
  await recomputePostStatus(post.id)
}

async function publishDue(): Promise<void> {
  const due = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.status, "scheduled"), lte(socialPosts.publishAt, new Date())))
  for (const post of due) {
    await db
      .update(socialPosts)
      .set({ status: "publishing", updatedAt: new Date() })
      .where(eq(socialPosts.id, post.id))
    await publishPost(post)
  }
}

async function checkProcessingTargets(): Promise<void> {
  const processing = await db
    .select()
    .from(socialPostTargets)
    .where(eq(socialPostTargets.status, "processing"))
  for (const target of processing) {
    const [account] = await db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, target.accountId))
    const provider = account && getProvider(account.network)
    if (!account || !provider?.checkProcessing || !target.externalPostId) {
      continue
    }
    try {
      const credential = decryptJson<Credential>(account.credential)
      const result = await provider.checkProcessing(
        target.externalPostId,
        credential,
        account.meta || {},
      )
      if (result.done) {
        await db
          .update(socialPostTargets)
          .set(
            result.error
              ? { status: "failed", error: result.error }
              : {
                  status: "published",
                  externalPostId: result.externalId,
                  publishedAt: new Date(),
                },
          )
          .where(eq(socialPostTargets.id, target.id))
        await recomputePostStatus(target.postId)
      }
    } catch (err) {
      // transient network errors: leave processing, retry next tick
      console.error("[coop] processing check failed:", err)
    }
  }
}

async function refreshExpiringTokens(): Promise<void> {
  const soon = new Date(Date.now() + 24 * 60 * 60 * 1000)
  const accounts = await db
    .select()
    .from(socialAccounts)
    .where(
      and(
        lte(socialAccounts.expiresAt, soon),
        or(
          eq(socialAccounts.network, "x"),
          eq(socialAccounts.network, "tiktok"),
          eq(socialAccounts.network, "youtube"),
        ),
      ),
    )
  for (const account of accounts) {
    const provider = getProvider(account.network)
    if (!provider?.refresh) continue
    try {
      const credential = decryptJson<Credential>(account.credential)
      const app = await resolveApp(account.network as Network, account.tenantId)
      const refreshed = await provider.refresh(credential, app ?? undefined)
      if (!refreshed) continue
      await db
        .update(socialAccounts)
        .set({
          credential: encryptJson(refreshed.credential),
          expiresAt: refreshed.expiresAt ?? null,
          updatedAt: new Date(),
        })
        .where(eq(socialAccounts.id, account.id))
    } catch (err) {
      console.error(`[coop] token refresh failed for ${account.handle}:`, err)
    }
  }
}

let running = false

export async function tick(): Promise<void> {
  if (running) return
  running = true
  try {
    // Global sweep (30s interval + "publish now" kicks): every tenant's due
    // posts, so it runs in the platform scope.
    // ponytail: holds one pool connection across provider network calls.
    await withPlatform(async () => {
      await publishDue()
      await checkProcessingTargets()
      await refreshExpiringTokens()
    })
  } catch (err) {
    console.error("[coop] poller tick failed:", err)
  } finally {
    running = false
  }
}

// --- wake scheduling --------------------------------------------------------
// This used to be a 30s interval. Postgres (Neon) suspends only after five
// minutes with no queries, so a 30s poll pins the shared database awake around
// the clock (~180 CU-hours/month of idle compute). Instead the loop wakes when
// there is something to do: while async publishes are "processing" it polls at
// PROCESSING_POLL_MS, otherwise it sleeps until the next scheduled post or the
// next token about to enter its refresh window, capped at SAFETY_SWEEP_MS so a
// lost timer self-heals.

const PROCESSING_POLL_MS = 15_000
const KICK_COALESCE_MS = 250
const SAFETY_SWEEP_MS = Number(process.env.SAFETY_SWEEP_MS ?? 60 * 60_000)

let timer: ReturnType<typeof setTimeout> | null = null
let timerDelay = Infinity

function scheduleNext(delayMs: number): void {
  if (timer && timerDelay <= delayMs) return
  if (timer) clearTimeout(timer)
  timerDelay = delayMs
  timer = setTimeout(() => {
    timer = null
    timerDelay = Infinity
    void runAndReschedule()
  }, delayMs)
  timer.unref?.()
}

/** When the loop should wake next. Platform scope: crosses every tenant. */
async function nextWakeAt(): Promise<Date | null> {
  const [processing] = await db
    .select({ id: socialPostTargets.id })
    .from(socialPostTargets)
    .where(eq(socialPostTargets.status, "processing"))
    .limit(1)
  if (processing) return new Date(Date.now() + PROCESSING_POLL_MS)

  const wakes: number[] = []

  const [nextPost] = await db
    .select({ publishAt: socialPosts.publishAt })
    .from(socialPosts)
    .where(eq(socialPosts.status, "scheduled"))
    .orderBy(asc(socialPosts.publishAt))
    .limit(1)
  if (nextPost?.publishAt) wakes.push(new Date(nextPost.publishAt).getTime())

  const [nextToken] = await db
    .select({ expiresAt: socialAccounts.expiresAt })
    .from(socialAccounts)
    .where(
      and(
        or(
          eq(socialAccounts.network, "x"),
          eq(socialAccounts.network, "tiktok"),
          eq(socialAccounts.network, "youtube"),
        ),
        isNotNull(socialAccounts.expiresAt),
      ),
    )
    .orderBy(asc(socialAccounts.expiresAt))
    .limit(1)
  // Tokens are refreshed once they enter their 24h window.
  if (nextToken?.expiresAt) {
    wakes.push(new Date(nextToken.expiresAt).getTime() - 24 * 60 * 60 * 1000)
  }

  if (!wakes.length) return null
  return new Date(Math.min(...wakes))
}

async function runAndReschedule(): Promise<void> {
  await tick()
  const next = await nextWakeAt().catch((e) => {
    console.error("[coop] wake planning failed:", e)
    return null
  })
  // When nothing is due, land on the next period boundary (:00 UTC for the
  // default hour) so the three apps' safety nets share one Neon wake window.
  // Work with an earlier horizon still wakes precisely and re-aligns after.
  const boundary =
    Math.max(SAFETY_SWEEP_MS, 60_000) - (Date.now() % Math.max(SAFETY_SWEEP_MS, 60_000))
  const delay = next ? Math.min(Math.max(next.getTime() - Date.now(), 1_000), boundary) : boundary
  scheduleNext(delay)
}

// ponytail: single-process scheduler; swap for a queue (BullMQ) if posting volume demands
export function startPoller(): void {
  void runAndReschedule()
}

// immediate kick for "publish now" and new/edited posts — runs in background
export function kick(): void {
  scheduleNext(KICK_COALESCE_MS)
}
