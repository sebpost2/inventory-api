import { FastifyReply } from "fastify"

export function notFound(reply: FastifyReply, resource = "Resource") {
  return reply.status(404).send({ error: `${resource} not found` })
}

export function conflict(reply: FastifyReply, message: string) {
  return reply.status(409).send({ error: message })
}

export function forbidden(reply: FastifyReply) {
  return reply.status(403).send({ error: "Forbidden" })
}

// True when a database error was caused by a UNIQUE constraint.
// Routes check for duplicates before writing, but two concurrent requests can
// both pass that check; the constraint is what actually decides, and this lets
// the route answer 409 instead of 500.
export function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as { code?: unknown }).code
  return code === "SQLITE_CONSTRAINT_UNIQUE" || err.message.includes("UNIQUE constraint failed")
}
