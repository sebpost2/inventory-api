# Inventory API

A REST API for inventory management, built with Fastify, TypeScript, Turso (libSQL / SQLite) and JWT auth. Users register, log in, and manage their own products and categories. They can adjust stock and read summary stats.

A few rules hold even under concurrent requests:

- A user can only read and change their own data.
- Stock never goes below 0, even when two adjustments arrive at once.
- A duplicate email, SKU or category name gets a 409, not a 500.

---

## Tech Stack

| Layer       | Choice                                                              |
|-------------|---------------------------------------------------------------------|
| Runtime     | Node.js (20.19+ or 22.12+), TypeScript, ES modules                  |
| Framework   | Fastify v5                                                          |
| Database    | Turso / libSQL (SQLite) via `@libsql/client`, plain parameterized SQL |
| Auth        | JWT via `@fastify/jwt` (7-day tokens), passwords hashed with `bcryptjs` |
| Validation  | Zod v4                                                              |
| API Docs    | OpenAPI 3 via `@fastify/swagger`, Swagger UI at `/docs`             |
| Rate limit  | `@fastify/rate-limit` (100 requests per minute)                     |
| Tests       | Vitest with Fastify `inject` and an in-memory SQLite database       |

---

## Features

- **JWT authentication**: register, login, protected routes
- **Products**: create, read, update, delete, with SKU, price and stock
- **Categories**: user-owned categories that products can point to
- **Stock adjustments**: atomic +/- changes that never take stock below 0
- **Inventory stats**: total products, low-stock count, out-of-stock count, total value
- **Search and filter**: products by name or SKU, by category, or by a low-stock flag
- **Pagination**: `page` and `limit` on `GET /products`
- **OpenAPI docs**: Swagger UI at `/docs`
- **Rate limiting**: 100 requests per minute per client IP
- **CORS**: enabled for any origin

---

## Architecture

```
server.ts  ->  buildApp() in app.ts  ->  routes/*  ->  db/client.ts (libSQL)
                                           |
                                        schemas/* (Zod)
```

- `server.ts` loads `.env`, calls `buildApp()` and listens.
- `buildApp()` registers CORS, rate limiting, JWT and Swagger, adds the `authenticate` hook and a global error handler, and mounts the three route modules.
- Each route handler validates its input with a Zod schema, then runs SQL through a single libSQL client. There is no ORM and no service layer: the SQL lives in the handlers.
- Three tables: `users`, `categories`, `products`. The schema is defined once in `src/db/schema.ts`.

```
src/
├── app.ts              # buildApp(): plugins, auth hook, error handler, routes
├── server.ts           # Entry point: loads .env, builds the app, listens
├── db/
│   ├── client.ts       # libSQL client (TURSO_URL, TURSO_AUTH_TOKEN)
│   ├── schema.ts       # CREATE TABLE statements, upgrade for older databases
│   └── migrate.ts      # npm run db:init: applies schema.ts
├── lib/
│   ├── errors.ts       # notFound / conflict / forbidden helpers, isUniqueViolation
│   └── id.ts           # Random hex IDs from crypto.randomBytes
├── routes/
│   ├── auth.ts         # /auth routes
│   ├── categories.ts   # /categories routes
│   └── products.ts     # /products routes
├── schemas/
│   ├── auth.ts         # Zod schemas for auth
│   ├── category.ts     # Zod schemas for categories
│   └── product.ts      # Zod schemas for products, stock adjustments, list query
├── tests/
│   ├── auth.test.ts
│   ├── categories.test.ts
│   ├── migration.test.ts
│   └── products.test.ts
└── types/
    └── fastify.d.ts    # Type for the authenticate decorator
```

At the repo root: `railway.toml` (deploy config), `vitest.config.ts` (test environment), `tsconfig.json`, `.env.example`.

---

## Getting Started

### Prerequisites

- Node.js 20.19+ or 22.12+. The repo does not pin a version. This range comes from the Vite version that Vitest installs.
- A database: either a [Turso](https://turso.tech) database or a local SQLite file.

### 1. Clone and install

```bash
git clone https://github.com/sebpost2/inventory-api.git
cd inventory-api
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

| Variable           | Required        | Notes                                                                 |
|--------------------|-----------------|-----------------------------------------------------------------------|
| `TURSO_URL`        | yes             | `libsql://your-db.turso.io`, or a local file such as `file:local.db`  |
| `TURSO_AUTH_TOKEN` | for Turso only  | Not needed for a local file                                           |
| `JWT_SECRET`       | yes             | Signing key. The app only checks that it is set, so use a long random value (`.env.example` has a command to generate one) |
| `PORT`             | no              | Defaults to 3000                                                      |
| `NODE_ENV`         | no              | Request logging is on unless this is `test`                           |

If you use a local file, do not commit it: `local.db` is not in `.gitignore`.

**Using Turso:** install the Turso CLI (see the [Turso docs](https://docs.turso.tech)), then:

```bash
turso auth login
turso db create inventory-db
turso db show inventory-db            # copy the URL
turso db tokens create inventory-db   # copy the token
```

### 3. Initialize the database

```bash
npm run db:init
```

This creates any missing tables. On a database created by an older version, it also moves SKUs and category names from global to per-user uniqueness (see Design Decisions). It is safe to run more than once.

### 4. Run

```bash
npm run dev      # development, restarts on file changes
npm run build    # compile TypeScript to dist/
npm start        # run the compiled server
```

The server listens on `http://localhost:3000`. Swagger UI is at `/docs` and a health check at `/health`.

### 5. Try it

```bash
# Register (the response contains a token)
curl -X POST http://localhost:3000/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Alice","email":"alice@example.com","password":"secret123"}'

# Create a product
curl -X POST http://localhost:3000/products \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"name":"Widget","price":9.99,"stock":100,"sku":"WGT-001"}'

# Adjust stock
curl -X PATCH http://localhost:3000/products/<id>/stock \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"adjustment":-5,"reason":"Sold at trade show"}'
```

The last call returns:

```json
{ "id": "<id>", "previous_stock": 100, "new_stock": 95, "adjustment": -5, "reason": "Sold at trade show" }
```

---

## Testing

```bash
npm test
```

`vitest.config.ts` points the database client at in-memory SQLite and sets a test JWT secret. You don't need a `.env`, a Turso account or network access. Requests go through Fastify's `inject`, so no port is opened.

29 tests in four files:

- `auth.test.ts` (7): register, duplicate email (409), short password (400), login, wrong password (401), `/auth/me` with and without a token
- `categories.test.ts` (7): create, duplicate name (409), list, get, update, delete, 404 after delete
- `products.test.ts` (11): create, duplicate SKU (409), list, get, 404 for an unknown id, update, stock up, stock below 0 rejected, stats summary, delete, 401 without a token
- `migration.test.ts` (4): builds the old schema with data, runs the upgrade twice, then checks the rows are unchanged, two users can share a SKU, and one user still can't reuse a SKU or category name

Not covered yet: the 403 paths (another user's data), search and filters, `page` / `limit` and query validation, the category ownership check on products, the duplicate checks on `PUT`, and the global error handler. The route tests build their own small Fastify app instead of calling `buildApp()`. Only `categories.test.ts` and `migration.test.ts` use the shared schema in `src/db/schema.ts`.

---

## Design Decisions

### Stock adjustments are one SQL statement

`PATCH /products/:id/stock` runs a single conditional update:

```sql
UPDATE products SET stock = stock + ?, updated_at = datetime('now')
WHERE id = ? AND user_id = ? AND stock + ? >= 0
RETURNING stock
```

Reading and writing happen in one step, so a second request can't change the stock in between. If no row comes back, the API returns 400. The table also has `CHECK (stock >= 0)`.

### Unique constraints live in the database

Emails are unique across all users. SKUs and category names are unique per user (`UNIQUE (user_id, sku)` and `UNIQUE (user_id, name)`), so two users can use the same SKU. Handlers check for a duplicate first to return a clear message. Two concurrent requests can both pass that check, so the constraint has the final say, and `isUniqueViolation()` turns its error into a 409.

Older databases had a global `sku UNIQUE` and no rule on category names. `CREATE TABLE IF NOT EXISTS` doesn't touch an existing table, so `upgradeUniqueConstraints()` in `src/db/schema.ts` fixes it during `npm run db:init`:

- `products`: SQLite can't drop a constraint in place. The table is rebuilt (rename, create, copy, drop) in one transaction, and only when the per-user constraint is missing.
- `categories`: gets a unique index on `(user_id, name)`. If a user already has two categories with the same name, the command fails and changes nothing. Rename one and run it again.

### Every route checks ownership

The user id comes from the verified JWT, never from the request body. List and stats queries filter by `user_id`. Single-resource routes return 404 if the row doesn't exist and 403 if it belongs to someone else. A product can only point at one of the user's own categories (otherwise 400), because product responses include the category name. Deleting a category clears `category_id` on its products in the route. `ON DELETE SET NULL` isn't enough on its own: SQLite only applies it when foreign keys are enabled on the connection.

---

## API Reference

All `/products` and `/categories` routes, and `GET /auth/me`, require `Authorization: Bearer <token>`.

Swagger UI at `/docs` lists every route. Request body schemas are only declared for register and login, so the other request bodies are described below rather than in the UI.

### Auth

| Method | Endpoint          | Description              |
|--------|-------------------|--------------------------|
| POST   | `/auth/register`  | Create a new account     |
| POST   | `/auth/login`     | Login and get JWT token  |
| GET    | `/auth/me`        | Get current user info    |

Register body: `name` (min 2 characters), `email`, `password` (min 6 characters). Register and login both return `{ token, user }`. Tokens expire after 7 days.

### Products

| Method | Endpoint                  | Description                               |
|--------|---------------------------|-------------------------------------------|
| GET    | `/products`               | List products (search, filter, paginate)  |
| POST   | `/products`               | Create a product                          |
| GET    | `/products/:id`           | Get a product by ID                       |
| PUT    | `/products/:id`           | Replace a product                         |
| DELETE | `/products/:id`           | Delete a product                          |
| PATCH  | `/products/:id/stock`     | Adjust stock (+/-)                        |
| GET    | `/products/stats/summary` | Inventory summary stats                   |

Product body: `name` (1 to 200 characters), `price` (number, 0 or more), `stock` (integer, 0 or more, default 0), and optional `description` (up to 1000), `sku` (up to 100), `category_id`.

`PUT` replaces the whole product: optional fields left out are cleared, and `stock` falls back to 0 if omitted. Use the stock endpoint to change stock only.

Stock adjustment body: `adjustment` (integer, positive or negative) and an optional `reason` (1 to 200 characters). The reason is returned in the response but not stored.

**Query parameters for `GET /products`:**

| Param         | Type    | Description                                              |
|---------------|---------|----------------------------------------------------------|
| `search`      | string  | Substring match on name or SKU (`%` and `_` are literal) |
| `category_id` | string  | Filter by category                                       |
| `low_stock`   | boolean | `true` or `1`: only items with stock < 10                |
| `page`        | number  | Page number (default: 1)                                 |
| `limit`       | number  | Items per page (default: 20, max 100)                    |

The response is `{ data, pagination: { page, limit, total } }`. Invalid query values return 400.

`GET /products/stats/summary` returns `{ total_products, low_stock, out_of_stock, inventory_value }`. Here `low_stock` counts products with stock from 1 to 9, `out_of_stock` counts products with stock 0, and `inventory_value` is the sum of price times stock. Note that the `low_stock` list filter above also includes products with stock 0.

### Categories

| Method | Endpoint           | Description                        |
|--------|--------------------|------------------------------------|
| GET    | `/categories`      | List all categories (no pagination) |
| POST   | `/categories`      | Create a category                  |
| GET    | `/categories/:id`  | Get a category                     |
| PUT    | `/categories/:id`  | Replace a category                 |
| DELETE | `/categories/:id`  | Delete a category                  |

Category body: `name` (1 to 100 characters) and optional `description` (up to 500). Deleting a category keeps its products and clears their `category_id`.

### Other

| Method | Endpoint   | Description                          |
|--------|------------|--------------------------------------|
| GET    | `/`        | API name, version and links          |
| GET    | `/health`  | Health check (`status`, `timestamp`) |
| GET    | `/docs`    | Swagger UI                           |

### Errors

Route handlers and the global error handler respond with one shape:

```json
{ "error": "Category name already exists" }
```

| Status | When                                                                                   |
|--------|----------------------------------------------------------------------------------------|
| 400    | Invalid body or query, stock would go below 0, `category_id` is not one of your categories |
| 401    | Missing or invalid token, wrong email or password                                      |
| 403    | The product or category belongs to another user                                        |
| 404    | The product or category does not exist                                                 |
| 409    | Duplicate email, SKU or category name                                                  |
| 429    | Rate limit exceeded                                                                    |
| 500    | Unexpected error: logged on the server, returned as `Internal server error`            |

There is no custom not-found handler, so a request to an unknown URL gets Fastify's default 404 body.

---

## Known Limitations

- No stock history: the `reason` on an adjustment is echoed back, not saved.
- No migration tool or version table. `npm run db:init` creates missing tables and runs the one upgrade above. A future schema change needs its own upgrade step.
- The low-stock threshold (10) is hard-coded.
- Prices are stored as SQLite `REAL` (floating point).
- Tokens last 7 days and there is no refresh or revocation.
- Fastify's `trustProxy` is not set, so behind a reverse proxy the rate limiter may see the proxy's address instead of the client's.

---

## Deployment

The repo includes a `railway.toml` for [Railway](https://railway.app): a Nixpacks build that runs `npm install && npm run build`, a start command of `node dist/server.js`, a health check on `/health`, and restart on failure.

Set these variables on the service:

```
TURSO_URL=libsql://your-db.turso.io
TURSO_AUTH_TOKEN=your-token
JWT_SECRET=your-secret
```

The server reads `PORT` and defaults to 3000. The deploy doesn't touch the database. Run `npm run db:init` against it yourself, once when you set it up and again after pulling a schema change.

---

## License

MIT, as declared in `package.json`.
