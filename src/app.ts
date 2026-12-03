import Fastify from "fastify"
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify"
import cors from "@fastify/cors"
import jwt from "@fastify/jwt"
import rateLimit from "@fastify/rate-limit"
import swagger from "@fastify/swagger"
import swaggerUi from "@fastify/swagger-ui"

import { authRoutes } from "./routes/auth.js"
import { categoryRoutes } from "./routes/categories.js"
import { productRoutes } from "./routes/products.js"

export interface BuildAppOptions {
  logger?:       boolean
  rateLimitMax?: number
}

// Builds the Fastify instance without starting it, so the server entry point
// and the tests share exactly the same plugins, routes and error handling.
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) throw new Error("JWT_SECRET is required")

  const app = Fastify({ logger: options.logger ?? process.env.NODE_ENV !== "test" })

  // ── Plugins ────────────────────────────────────────────────────────────────

  await app.register(cors, { origin: true })

  await app.register(rateLimit, { max: options.rateLimitMax ?? 100, timeWindow: "1 minute" })

  await app.register(jwt, { secret: jwtSecret })

  await app.register(swagger, {
    openapi: {
      info: {
        title:       "Inventory API",
        description: "RESTful inventory management API — Fastify + Turso + JWT",
        version:     "1.0.0",
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        },
      },
    },
  })

  await app.register(swaggerUi, {
    routePrefix: "/docs",
    uiConfig:    { docExpansion: "list", deepLinking: true },
  })

  // ── Auth decorator ─────────────────────────────────────────────────────────

  app.decorate("authenticate", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await req.jwtVerify()
    } catch {
      reply.status(401).send({ error: "Unauthorized" })
    }
  })

  // ── Error handling ─────────────────────────────────────────────────────────

  // Every error leaves the API as { error: string }. Client errors raised by
  // Fastify or a plugin (body validation, malformed JSON, rate limit) keep
  // their status and message; anything else is logged and answered with a
  // generic 500 so database or driver messages are never sent to the client.
  app.setErrorHandler((err, req, reply) => {
    const { statusCode, message } = err as { statusCode?: number; message?: string }
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      return reply.status(statusCode).send({ error: message ?? "Bad request" })
    }
    req.log.error(err)
    return reply.status(500).send({ error: "Internal server error" })
  })

  // ── Routes ─────────────────────────────────────────────────────────────────

  await app.register(authRoutes,     { prefix: "/auth" })
  await app.register(categoryRoutes, { prefix: "/categories" })
  await app.register(productRoutes,  { prefix: "/products" })

  app.get("/", async () => ({
    name:    "inventory-api",
    version: "1.0.0",
    docs:    "/docs",
    health:  "/health",
  }))

  app.get("/health", async () => ({ status: "ok", timestamp: new Date().toISOString() }))

  return app
}
