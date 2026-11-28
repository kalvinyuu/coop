import { Hono } from "hono"
import { getUserId, getTenantId } from "../lib/auth.js"
import { tenantKey, uploadImageToR2 } from "../lib/r2.js"

const media = new Hono()

media.post("/upload", async (c) => {
  const userId = await getUserId(c)
  if (!userId) return c.json({ error: "Unauthorized" }, 401)
  const form = await c.req.formData()
  const file = form.get("file")
  if (!(file instanceof File)) {
    return c.json({ error: "File required" }, 400)
  }
  const key = tenantKey(getTenantId(c))
  const url = await uploadImageToR2(
    key,
    await file.arrayBuffer(),
    file.type || "application/octet-stream",
  )
  return c.json({ url, key })
})

export default media
