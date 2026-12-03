import { FastifyInstance } from "fastify"
import { db } from "../db/client.js"
import { generateId } from "../lib/id.js"
import { ProductSchema, StockAdjustSchema, ProductQuerySchema } from "../schemas/product.js"
import { notFound, conflict, forbidden, isUniqueViolation } from "../lib/errors.js"

// Escape LIKE wildcards so "%" and "_" in a search term match literally (used with ESCAPE '\')
const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&")

// A product may only point at a category owned by the same user. Without this
// check a product could reference someone else's category and the JOIN on
// category_name would expose that category's name.
async function categoryBelongsToUser(categoryId: string, userId: string) {
  const rows = await db.execute({ sql: "SELECT id FROM categories WHERE id = ? AND user_id = ?", args: [categoryId, userId] })
  return rows.rows.length > 0
}

export async function productRoutes(app: FastifyInstance) {
  const auth = { onRequest: [app.authenticate] }
  const tag  = { tags: ["Products"], security: [{ bearerAuth: [] }] }

  // GET /products
  app.get("/", { ...auth, schema: { ...tag, summary: "List products (supports search, filter, pagination)" } }, async (req, reply) => {
    const { id: userId } = req.user as { id: string }
    const query = ProductQuerySchema.safeParse(req.query)
    if (!query.success) return reply.status(400).send({ error: query.error.issues[0].message })
    const q = query.data

    const conditions: string[] = ["p.user_id = ?"]
    const args: (string | number | boolean)[] = [userId]

    if (q.search) {
      const pattern = `%${escapeLike(q.search)}%`
      conditions.push("(p.name LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\')")
      args.push(pattern, pattern)
    }
    if (q.category_id) {
      conditions.push("p.category_id = ?")
      args.push(q.category_id)
    }
    if (q.low_stock) {
      conditions.push("p.stock < 10")
    }

    const where  = conditions.join(" AND ")
    const offset = (q.page - 1) * q.limit

    const [rows, total] = await Promise.all([
      db.execute({ sql: `SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE ${where} ORDER BY p.created_at DESC LIMIT ? OFFSET ?`, args: [...args, q.limit, offset] }),
      db.execute({ sql: `SELECT COUNT(*) AS count FROM products p WHERE ${where}`, args }),
    ])

    return reply.send({
      data:       rows.rows,
      pagination: { page: q.page, limit: q.limit, total: Number(total.rows[0].count) },
    })
  })

  // POST /products
  app.post("/", { ...auth, schema: { ...tag, summary: "Create a product" } }, async (req, reply) => {
    const { id: userId } = req.user as { id: string }
    const result = ProductSchema.safeParse(req.body)
    if (!result.success) return reply.status(400).send({ error: result.error.issues[0].message })
    const data = result.data

    // Empty strings mean "not set": store NULL so they never collide on the SKU constraint
    const sku        = data.sku || null
    const categoryId = data.category_id || null

    if (sku) {
      const exists = await db.execute({ sql: "SELECT id FROM products WHERE sku = ? AND user_id = ?", args: [sku, userId] })
      if (exists.rows.length > 0) return conflict(reply, "SKU already in use")
    }
    if (categoryId && !(await categoryBelongsToUser(categoryId, userId))) {
      return reply.status(400).send({ error: "Category not found" })
    }

    const id = generateId()
    try {
      await db.execute({
        sql:  "INSERT INTO products (id, name, description, price, stock, sku, category_id, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        args: [id, data.name, data.description ?? null, data.price, data.stock, sku, categoryId, userId],
      })
    } catch (err) {
      // A concurrent request can pass the SKU check above; the UNIQUE constraint decides
      if (isUniqueViolation(err)) return conflict(reply, "SKU already in use")
      throw err
    }
    const row = await db.execute({ sql: "SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?", args: [id] })
    return reply.status(201).send(row.rows[0])
  })

  // GET /products/:id
  app.get("/:id", { ...auth, schema: { ...tag, summary: "Get a product" } }, async (req, reply) => {
    const { id: userId } = req.user as { id: string }
    const { id } = req.params as { id: string }
    const rows = await db.execute({ sql: "SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?", args: [id] })
    if (rows.rows.length === 0) return notFound(reply, "Product")
    if (rows.rows[0].user_id !== userId) return forbidden(reply)
    return reply.send(rows.rows[0])
  })

  // PUT /products/:id
  app.put("/:id", { ...auth, schema: { ...tag, summary: "Update a product" } }, async (req, reply) => {
    const { id: userId } = req.user as { id: string }
    const { id } = req.params as { id: string }
    const result = ProductSchema.safeParse(req.body)
    if (!result.success) return reply.status(400).send({ error: result.error.issues[0].message })

    const rows = await db.execute({ sql: "SELECT user_id FROM products WHERE id = ?", args: [id] })
    if (rows.rows.length === 0) return notFound(reply, "Product")
    if (rows.rows[0].user_id !== userId) return forbidden(reply)

    const data       = result.data
    const sku        = data.sku || null
    const categoryId = data.category_id || null

    if (sku) {
      const exists = await db.execute({ sql: "SELECT id FROM products WHERE sku = ? AND user_id = ? AND id != ?", args: [sku, userId, id] })
      if (exists.rows.length > 0) return conflict(reply, "SKU already in use")
    }
    if (categoryId && !(await categoryBelongsToUser(categoryId, userId))) {
      return reply.status(400).send({ error: "Category not found" })
    }

    try {
      await db.execute({
        sql:  "UPDATE products SET name = ?, description = ?, price = ?, stock = ?, sku = ?, category_id = ?, updated_at = datetime('now') WHERE id = ?",
        args: [data.name, data.description ?? null, data.price, data.stock, sku, categoryId, id],
      })
    } catch (err) {
      if (isUniqueViolation(err)) return conflict(reply, "SKU already in use")
      throw err
    }
    const updated = await db.execute({ sql: "SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?", args: [id] })
    return reply.send(updated.rows[0])
  })

  // DELETE /products/:id
  app.delete("/:id", { ...auth, schema: { ...tag, summary: "Delete a product" } }, async (req, reply) => {
    const { id: userId } = req.user as { id: string }
    const { id } = req.params as { id: string }
    const rows = await db.execute({ sql: "SELECT user_id FROM products WHERE id = ?", args: [id] })
    if (rows.rows.length === 0) return notFound(reply, "Product")
    if (rows.rows[0].user_id !== userId) return forbidden(reply)
    await db.execute({ sql: "DELETE FROM products WHERE id = ?", args: [id] })
    return reply.status(204).send()
  })

  // PATCH /products/:id/stock — adjust stock (increment or decrement)
  app.patch("/:id/stock", { ...auth, schema: { ...tag, summary: "Adjust product stock (+/-)" } }, async (req, reply) => {
    const { id: userId } = req.user as { id: string }
    const { id } = req.params as { id: string }
    const result = StockAdjustSchema.safeParse(req.body)
    if (!result.success) return reply.status(400).send({ error: result.error.issues[0].message })

    const rows = await db.execute({ sql: "SELECT user_id FROM products WHERE id = ?", args: [id] })
    if (rows.rows.length === 0) return notFound(reply, "Product")
    if (rows.rows[0].user_id !== userId) return forbidden(reply)

    const { adjustment, reason } = result.data

    // One conditional UPDATE instead of read-then-write: the database applies
    // the delta and the "never below 0" rule in a single statement, so two
    // concurrent adjustments cannot overwrite each other.
    const updated = await db.execute({
      sql:  "UPDATE products SET stock = stock + ?, updated_at = datetime('now') WHERE id = ? AND user_id = ? AND stock + ? >= 0 RETURNING stock",
      args: [adjustment, id, userId, adjustment],
    })
    if (updated.rows.length === 0) return reply.status(400).send({ error: "Stock cannot go below 0" })

    const newStock = Number(updated.rows[0].stock)
    return reply.send({ id, previous_stock: newStock - adjustment, new_stock: newStock, adjustment, reason })
  })

  // GET /products/stats/summary
  app.get("/stats/summary", { ...auth, schema: { ...tag, summary: "Get inventory summary stats" } }, async (req, reply) => {
    const { id: userId } = req.user as { id: string }
    const [total, lowStock, outOfStock, value] = await Promise.all([
      db.execute({ sql: "SELECT COUNT(*) AS count FROM products WHERE user_id = ?", args: [userId] }),
      db.execute({ sql: "SELECT COUNT(*) AS count FROM products WHERE user_id = ? AND stock < 10 AND stock > 0", args: [userId] }),
      db.execute({ sql: "SELECT COUNT(*) AS count FROM products WHERE user_id = ? AND stock = 0", args: [userId] }),
      db.execute({ sql: "SELECT SUM(price * stock) AS total FROM products WHERE user_id = ?", args: [userId] }),
    ])
    return reply.send({
      total_products:  Number(total.rows[0].count),
      low_stock:       Number(lowStock.rows[0].count),
      out_of_stock:    Number(outOfStock.rows[0].count),
      inventory_value: Number(value.rows[0].total ?? 0),
    })
  })
}
