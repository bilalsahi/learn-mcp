import { applyMigrations } from "./migrate-database.ts";
import {
  tenantDatabaseBindings,
  type TenantDatabaseBinding
} from "../src/tenant-router.ts";

const useProduction = process.argv.includes("--production");
const useTest = process.argv.includes("--test");

if (useProduction && useTest) {
  throw new Error("Choose either --production or --test, not both.");
}

const envVariableByBinding: Record<TenantDatabaseBinding, string> = useTest
  ? {
      HYPERDRIVE: "TEST_OWNER_DATABASE_URL",
      HYPERDRIVE_ENTERPRISE: "TEST_DEDICATED_OWNER_DATABASE_URL"
    }
  : useProduction
    ? {
        HYPERDRIVE: "PRODUCTION_DATABASE_URL",
        HYPERDRIVE_ENTERPRISE: "PRODUCTION_DEDICATED_DATABASE_URL"
      }
    : {
        HYPERDRIVE: "DATABASE_URL",
        HYPERDRIVE_ENTERPRISE: "DEDICATED_DATABASE_URL"
      };

const targets: Array<{
  binding: TenantDatabaseBinding;
  envVariable: string;
  url: string;
}> = [];

for (const binding of tenantDatabaseBindings) {
  const envVariable = envVariableByBinding[binding];
  const url = process.env[envVariable];
  if (!url) {
    throw new Error(
      `Set ${envVariable} before migrating every tenant database (binding ${binding}).`
    );
  }
  targets.push({ binding, envVariable, url });
}

function databaseTarget(value: string): string {
  const url = new URL(value);
  return `${url.hostname}${url.pathname}`;
}

const seenTargets = new Map<string, string>();
for (const target of targets) {
  const key = databaseTarget(target.url);
  const previous = seenTargets.get(key);
  if (previous) {
    throw new Error(
      `Bindings ${previous} and ${target.binding} point to the same database. Give every tenant database its own connection.`
    );
  }
  seenTargets.set(key, target.binding);
}

for (const target of targets) {
  await applyMigrations(target.url, target.binding);
}

console.log(
  `Applied the same numbered migrations across ${targets.length} tenant database bindings: ${targets
    .map((target) => target.binding)
    .join(", ")}.`
);
