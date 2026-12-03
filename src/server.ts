import "dotenv/config"
import { buildApp } from "./app.js"

const app = await buildApp()

// ── Start ─────────────────────────────────────────────────────────────────────

const port = Number(process.env.PORT ?? 3000)
const host = "0.0.0.0"

try {
  await app.listen({ port, host })
  console.log(`Server running on http://localhost:${port}`)
  console.log(`API docs:    http://localhost:${port}/docs`)
} catch (err) {
  app.log.error(err)
  process.exit(1)
}
