import { readFile } from "node:fs/promises"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { serve } from "@hono/node-server"
import { serveStatic } from "@hono/node-server/serve-static"
import { tenantMiddleware, type AppVariables } from "@shopg41/auth"
import { assertTenantRoleScoped } from "@shopg41/db"
import { auth } from "./auth/index.js"
import accountsRoute from "./routes/accounts.js"
import ssoRoute from "./routes/sso.js"
import postsRoute from "./routes/posts.js"
import inboxRoute from "./routes/inbox.js"
import telegramRoute from "./routes/telegram.js"
import mediaRoute, { mediaShare } from "./routes/media.js"
import aiRoute from "./routes/ai.js"
import workspaceRoute from "./routes/workspace.js"
import webhooksRoute from "./routes/webhooks.js"
import matrixRoute from "./routes/matrix.js"
import discordRoute from "./routes/discord.js"
import { startPoller } from "./lib/poller.js"
import { startMatrixBridges } from "./lib/matrix.js"
import { startDiscordBridges } from "./lib/discord.js"

const frontendUrl = process.env.FRONTEND_URL || "http://localhost:5174"

const app = new Hono<{ Variables: AppVariables }>()

app.use(
  "*",
  cors({
    origin: [frontendUrl, process.env.BETTER_AUTH_URL || "http://localhost:3004"],
    credentials: true,
  }),
)

app.on(["POST", "GET"], "/api/auth/**", (c) => auth.handler(c.req.raw))
// Public, token-addressed links: no tenant/session, resolved with platform scope.
app.route("/api/media/share", mediaShare)
// Network webhooks are public and signature-verified; mount before tenantMiddleware.
app.route("/api/webhooks", webhooksRoute)
app.route("/api", ssoRoute)
app.use("/api/*", tenantMiddleware)

app.route("/api/accounts", accountsRoute)
app.route("/api/posts", postsRoute)
app.route("/api/inbox", inboxRoute)
app.route("/api/telegram", telegramRoute)
app.route("/api/media", mediaRoute)
app.route("/api/ai", aiRoute)
app.route("/api/workspace", workspaceRoute)
app.route("/api/matrix", matrixRoute)
app.route("/api/discord", discordRoute)

app.get("/api/health", (c) => c.json({ ok: true }))

// production: serve the built SPA. HTML gets a <base> pointing at the mount
// prefix (Caddy X-Forwarded-Prefix), so relative asset URLs resolve whether
// served at the root or under /coop/.
if (process.env.NODE_ENV === "production") {
  let indexHtml: string | null = null
  app.use("*", async (c, next) => {
    const accept = c.req.header("accept") ?? ""
    if (!accept.includes("text/html")) return next()
    if (!indexHtml) indexHtml = await readFile("./dist/index.html", "utf8")
    const html = indexHtml
    const prefix = (c.req.header("x-forwarded-prefix") ?? "").replace(/\/$/, "")
    return c.html(html.replace("<head>", `<head>\n    <base href="${prefix}/">`))
  })
  app.use("*", serveStatic({ root: "./dist" }))
}

const port = parseInt(process.env.PORT || "3004")

// Prove the tenant pool is non-owner (or warn / refuse when RLS_ENFORCE=1).
await assertTenantRoleScoped()

console.log(`coop API running on http://localhost:${port}`)
startPoller()
await startMatrixBridges()
await startDiscordBridges()

// no default export: bun auto-serves default exports, which would double-bind with serve()
export { app }

serve({ fetch: app.fetch, port })
