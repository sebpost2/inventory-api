import "dotenv/config"
import { db } from "./client.js"
import { schemaStatements, upgradeUniqueConstraints } from "./schema.js"

async function migrate() {
  for (const statement of schemaStatements) {
    await db.execute(statement)
  }
  await upgradeUniqueConstraints(db)
  console.log("✅ Database migrated successfully")
}

migrate().catch((err) => {
  console.error(err)
  // Make a failed migration visible to the shell / CI instead of exiting with 0
  process.exitCode = 1
})
