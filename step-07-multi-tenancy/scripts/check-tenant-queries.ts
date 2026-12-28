import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  assertCompanySettingsQueryRules,
  assertTenantQueries
} from "./tenant-query-rules.ts";

const sourcePath = fileURLToPath(new URL("../src/sales-tools.ts", import.meta.url));
const source = await readFile(sourcePath, "utf8");

assertTenantQueries(source);

function expectPlantedBugDetected(
  sourceText: string,
  name: string,
  mutatedSource: string,
  check: (source: string) => void
): void {
  if (mutatedSource === sourceText) {
    throw new Error(`Could not plant the ${name}.`);
  }
  let detected = false;
  try {
    check(mutatedSource);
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
expectPlantedBugDetected(
  source,
  "missing list_orders tenant filter",
  dynamicFilterBug,
  assertTenantQueries
);

const fixedQueryBug = source.replace(
  "WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date",
  "WHERE o.order_date BETWEEN $2::date AND $3::date"
);
expectPlantedBugDetected(
  source,
  "missing business-query org_id filter",
  fixedQueryBug,
  assertTenantQueries
);

const missingForTenantBug = source.replace(
  "const results = await database.forTenant((client) =>",
  "const results = await withPostgresClient(databaseUrl, (client) =>"
);
expectPlantedBugDetected(
  source,
  "tool query outside forTenant",
  missingForTenantBug,
  assertTenantQueries
);

const tierAwareToolBug = source.replace(
  "const { orgId } = tenant;",
  'const { orgId } = tenant; if (tenant.tier === "enterprise") { /* branch */ }'
);
expectPlantedBugDetected(
  source,
  "tier-aware sales tool",
  tierAwareToolBug,
  assertTenantQueries
);

const companySettingsSourcePath = fileURLToPath(
  new URL("../src/company-settings.ts", import.meta.url)
);
const companySettingsSource = await readFile(companySettingsSourcePath, "utf8");

assertCompanySettingsQueryRules(companySettingsSource);

const missingOrgFilterBug = companySettingsSource.replace("WHERE org_id = $1", "WHERE true");
expectPlantedBugDetected(
  companySettingsSource,
  "missing company settings org_id filter",
  missingOrgFilterBug,
  assertCompanySettingsQueryRules
);

console.log(
  "Tenant query check passed and detected the planted missing list_orders filter, missing business-query org_id filter, tool query outside forTenant, tier-aware tool, and missing company settings org_id filter."
);
