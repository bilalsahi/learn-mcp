import { applyMigrations } from "./migrate-database.ts";

const useProduction = process.argv.includes("--production");
const migrationUrl = useProduction
  ? process.env.PRODUCTION_DATABASE_URL
  : process.env.DATABASE_URL;

if (!migrationUrl) {
  throw new Error(
    useProduction
      ? "Set PRODUCTION_DATABASE_URL to the production branch owner connection before running production migrations."
      : "Set DATABASE_URL to the development branch owner connection before running migrations."
  );
}

await applyMigrations(migrationUrl, "shared");
