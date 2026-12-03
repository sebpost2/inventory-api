import { describe, it, expect, beforeAll } from "vitest"

import { db } from "../db/client.js"
import { schemaStatements, upgradeUniqueConstraints } from "../db/schema.js"

// The schema as deployed before SKUs and category names became unique per user
async function initOldDb() {
  await db.executeMultiple(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
      name TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE categories (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE products (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
      price REAL NOT NULL CHECK (price >= 0), stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      sku TEXT UNIQUE,
      category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    INSERT INTO users (id, email, password, name) VALUES ('u1', 'a@example.com', 'x', 'A'), ('u2', 'b@example.com', 'x', 'B');
    INSERT INTO categories (id, name, user_id) VALUES ('c1', 'Tools', 'u1');
    INSERT INTO products (id, name, price, stock, sku, category_id, user_id, created_at)
      VALUES ('p1', 'Hammer', 9.5, 3, 'SKU-1', 'c1', 'u1', '2026-01-01 00:00:00'),
             ('p2', 'Nail', 0.1, 500, NULL, NULL, 'u1', '2026-01-02 00:00:00');
  `)
}

const insertProduct = (id: string, sku: string, userId: string) =>
  db.execute({ sql: "INSERT INTO products (id, name, price, sku, user_id) VALUES (?, 'X', 1, ?, ?)", args: [id, sku, userId] })

describe("upgradeUniqueConstraints on a database with the old schema", () => {
  beforeAll(async () => {
    await initOldDb()
    // Same order as npm run db:init; run twice to check it is idempotent
    for (let i = 0; i < 2; i++) {
      for (const statement of schemaStatements) await db.execute(statement)
      await upgradeUniqueConstraints(db)
    }
  })

  it("keeps existing products unchanged", async () => {
    const rows = await db.execute("SELECT id, name, price, stock, sku, category_id, user_id, created_at FROM products ORDER BY id")
    expect(rows.rows.map((r) => ({ ...r }))).toEqual([
      { id: "p1", name: "Hammer", price: 9.5, stock: 3, sku: "SKU-1", category_id: "c1", user_id: "u1", created_at: "2026-01-01 00:00:00" },
      { id: "p2", name: "Nail", price: 0.1, stock: 500, sku: null, category_id: null, user_id: "u1", created_at: "2026-01-02 00:00:00" },
    ])
  })

  it("lets another user reuse a SKU", async () => {
    await expect(insertProduct("p3", "SKU-1", "u2")).resolves.toBeDefined()
  })

  it("still rejects a duplicate SKU for the same user", async () => {
    await expect(insertProduct("p4", "SKU-1", "u1")).rejects.toThrow(/UNIQUE constraint failed/)
  })

  it("rejects a duplicate category name for the same user only", async () => {
    await expect(db.execute("INSERT INTO categories (id, name, user_id) VALUES ('c2', 'Tools', 'u2')")).resolves.toBeDefined()
    await expect(db.execute("INSERT INTO categories (id, name, user_id) VALUES ('c3', 'Tools', 'u1')")).rejects.toThrow(/UNIQUE constraint failed/)
  })
})
