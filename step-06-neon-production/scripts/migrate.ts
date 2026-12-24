import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withPostgresClient } from "../src/postgres.ts";

const migrationDirectory = fileURLToPath(new URL("../db/migrations/", import.meta.url));
const migrationNamePattern = /^(\d{4})_[a-z0-9][a-z0-9_-]*\.sql$/;
const migrationUrl = process.argv.includes("--production")
  ? process.env.PRODUCTION_DATABASE_URL
  : process.env.DATABASE_URL;

if (!migrationUrl) {
  throw new Error(
    process.argv.includes("--production")
      ? "Set PRODUCTION_DATABASE_URL to the production branch owner connection before running production migrations."
      : "Set DATABASE_URL to the development branch owner connection before running migrations."
  );
}

type Migration = {
  name: string;
  checksum: string;
  sql: string;
};

async function loadMigrations(): Promise<Migration[]> {
  await mkdir(migrationDirectory, { recursive: true });

  const filenames = (await readdir(migrationDirectory)).filter((name) =>
    name.endsWith(".sql")
  );
  const migrations = await Promise.all(
    filenames.map(async (name) => {
      const match = migrationNamePattern.exec(name);
      if (!match) {
        throw new Error(
          `Invalid migration filename "${name}". Use ####_description.sql.`
        );
      }

      const sql = await readFile(join(migrationDirectory, name), "utf8");
      return {
        name,
        version: Number(match[1]),
        checksum: createHash("sha256").update(sql).digest("hex"),
        sql
      };
    })
  );

  migrations.sort((left, right) => left.version - right.version);
  for (let index = 1; index < migrations.length; index += 1) {
    if (migrations[index - 1].version === migrations[index].version) {
      throw new Error(
        `Duplicate migration number ${migrations[index].version}.`
      );
    }
  }

  return migrations;
}

async function migrate(): Promise<void> {
  const migrations = await loadMigrations();

  await withPostgresClient(migrationUrl, async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        migration_name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await client.query("SELECT pg_advisory_lock(hashtext($1))", [
      "learn-mcp-step-06-migrations"
    ]);

    try {
      const appliedResult = await client.query<{
        migration_name: string;
        checksum: string;
      }>("SELECT migration_name, checksum FROM schema_migrations");
      const applied = new Map(
        appliedResult.rows.map((row) => [row.migration_name, row.checksum])
      );
      const currentNames = new Set(migrations.map((migration) => migration.name));

      for (const name of applied.keys()) {
        if (!currentNames.has(name)) {
          throw new Error(
            `Applied migration "${name}" is missing from db/migrations.`
          );
        }
      }

      let pendingCount = 0;
      for (const migration of migrations) {
        const existingChecksum = applied.get(migration.name);
        if (existingChecksum !== undefined) {
          if (existingChecksum !== migration.checksum) {
            throw new Error(
              `Applied migration "${migration.name}" has changed. Add a new migration instead.`
            );
          }
          continue;
        }

        await client.query("BEGIN");
        try {
          await client.query(migration.sql);
          await client.query(
            "INSERT INTO schema_migrations (migration_name, checksum) VALUES ($1, $2)",
            [migration.name, migration.checksum]
          );
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }

        pendingCount += 1;
        console.log(`Applied ${migration.name}`);
      }

      console.log(
        pendingCount === 0
          ? "No pending database migrations."
          : `Applied ${pendingCount} database migration(s).`
      );
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [
        "learn-mcp-step-06-migrations"
      ]);
    }
  });
}

await migrate();
