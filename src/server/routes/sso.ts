import { Hono } from "hono"
import { consumeSsoToken, createSessionSetCookie, ssoReturnPath } from "@shopg41/auth"
import { auth } from "../auth/index.js"

const sso = new Hono()

// Single sign-on hand-off from shopG41: exchanges a one-time token for a real
// session cookie on this domain, then lands the user in the app.
sso.get("/sso/consume", async (c) => {
  const next = ssoReturnPath(c.req.query("next"))
  let userId: string | null = null
  try {
    userId = await consumeSsoToken(c.req.query("token") ?? "", "coop")
  } catch (error) {
    // A dead auth database is an outage, not an expired link.
    console.error("[sso] token lookup failed:", error)
    return c.text("Sign-in is temporarily unavailable.", 503)
  }
  if (!userId) return c.redirect(`${next}?sso=expired`, 302)
  try {
    const setCookie = await createSessionSetCookie(auth as never, userId)
    c.header("Set-Cookie", setCookie)
  } catch (error) {
    console.error("[sso] session creation failed:", error)
    return c.text("Sign-in is temporarily unavailable.", 503)
  }
  return c.redirect(next, 302)
})

export default sso
