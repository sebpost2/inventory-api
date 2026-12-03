import type { Client } from "@libsql/client"

// Single source of truth for the database schema.
// Applied by `npm run db:init` (src/db/migrate.ts) and by the test suite, so
// tests run against the same tables and constraints as a real database.
//
// Every statement is idempotent (CREATE TABLE IF NOT EXISTS). Editing a table
// here does NOT alter a table that already exists in a deployed database;
// upgradeUniqueConstraints() below handles the changes made so far.

// SKUs are unique per user, not globally (NULL SKUs never collide)
const productsTable = `CREATE TABLE IF NOT EXISTS products (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT,
    price       REAL NOT NULL CHECK (price >= 0),
    stock       INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
    sku         TEXT,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now')),
    UNIQUE (user_id, sku)
  )`

export const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS users (
    id         TEXT PRIMARY KEY,
    email      TEXT UNIQUE NOT NULL,
    password   TEXT NOT NULL,
    name       TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  )`,

  // Category names are unique per user, not globally
  `CREATE TABLE IF NOT EXISTS categories (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT DEFAULT (datetime('now')),
    UNIQUE (user_id, name)
  )`,

  productsTable,
]

// Databases created before the per-user constraints still have the global
// `sku TEXT UNIQUE` and no unique category names. Run after schemaStatements;
// it does nothing once the tables are current.
export async function upgradeUniqueConstraints(db: Client) {
  const tableSql = async (name: string) => String(
    (await db.execute({ sql: "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", args: [name] })).rows[0]?.sql ?? "",
  )

  if (!(await tableSql("products")).includes("UNIQUE (user_id, sku)")) {
    // SQLite cannot drop a constraint in place, so rebuild the table in one
    // transaction. Renaming the old table is safe: no other table references products.
    const cols = "id, name, description, price, stock, sku, category_id, user_id, created_at, updated_at"
    await db.batch([
      "ALTER TABLE products RENAME TO products_old",
      productsTable,
      `INSERT INTO products (${cols}) SELECT ${cols} FROM products_old`,
      "DROP TABLE products_old",
    ], "write")
  }

  if (!(await tableSql("categories")).includes("UNIQUE (user_id, name)")) {
    // An index enforces the same rule without rebuilding a table that products
    // references. Fails, changing nothing, if a user already has duplicate names.
    await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS categories_user_id_name ON categories (user_id, name)")
  }
}
