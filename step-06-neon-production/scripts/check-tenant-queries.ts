import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

function assertTenantQueries(source: string): void {
  const templates = [...source.matchAll(/`([\s\S]*?)`/g)].map((match) => match[1]);
  const businessQueries = templates.filter(
    (query) =>
      /^\s*(?:SELECT|WITH)\b/i.test(query) &&
      !query.includes("${conditions.join") &&
      /\b(?:FROM|JOIN)\s+(?:public|staging)\./i.test(query)
  );

  if (businessQueries.length === 0) {
    throw new Error("No business-table queries were found to check.");
  }

  for (const [index, query] of businessQueries.entries()) {
    if (!/\borg_id\s*=\s*\$1\b/i.test(query)) {
      throw new Error(`Business query ${index + 1} is missing its tenant parameter filter.`);
    }
  }

  if (!/const conditions = \["o\.org_id = \$1"\]/.test(source)) {
    throw new Error("The paginated order query is missing its mandatory tenant filter.");
  }

  if (/\bwithPostgresClient\b/.test(source)) {
    throw new Error("Sales tools must open tenant transactions through forTenant, not withPostgresClient.");
  }

  const toolSections = source.split("server.registerTool(").slice(1);
  if (toolSections.length === 0) {
    throw new Error("No registered sales tools were found to check.");
  }
  for (const [index, section] of toolSections.entries()) {
    if (!/\bforTenant\s*\(/.test(section)) {
      throw new Error(`Registered tool ${index + 1} does not use forTenant.`);
    }
  }
}

const sourcePath = fileURLToPath(new URL("../src/sales-tools.ts", import.meta.url));
const source = await readFile(sourcePath, "utf8");

assertTenantQueries(source);

function expectPlantedBugDetected(name: string, mutatedSource: string): void {
  if (mutatedSource === source) {
    throw new Error(`Could not plant the ${name}.`);
  }
  let detected = false;
  try {
    assertTenantQueries(mutatedSource);
  } catch {
    detected = true;
  }
  if (!detected) {
    throw new Error(`The query check did not detect the planted ${name}.`);
  }
}

const dynamicFilterBug = source.replace(
  'const conditions = ["o.org_id = $1"]',
  "const conditions: string[] = []"
);
expectPlantedBugDetected("missing list_orders tenant filter", dynamicFilterBug);

const fixedQueryBug = source.replace(
  "WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date",
  "WHERE o.order_date BETWEEN $2::date AND $3::date"
);
expectPlantedBugDetected("missing business-query org_id filter", fixedQueryBug);

const missingForTenantBug = source.replace(
  "const results = await forTenant(databaseUrl, tenant, (client) =>",
  "const results = await withPostgresClient(databaseUrl, (client) =>"
);
expectPlantedBugDetected("tool query outside forTenant", missingForTenantBug);

console.log(
  "Tenant query check passed and detected the planted missing list_orders filter, missing business-query org_id filter, and tool query outside forTenant."
);
