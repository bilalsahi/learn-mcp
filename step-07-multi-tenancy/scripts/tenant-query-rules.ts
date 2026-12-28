// Pure static rules shared by the command-line checker and the cross-tenant
// Vitest suite. Keeping them here lets the tests prove planted query-filter
// bugs fail the same check that `npm run check:tenant-queries` runs.

export function assertTenantQueries(source: string): void {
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

  if (/from\s+["']\.\/postgres/.test(source)) {
    throw new Error("Sales tools must not open database connections directly; use the tenant router's TenantDatabase.");
  }

  if (
    /\b(?:tenant|ctx)\.tier\b/.test(source) ||
    /\bHYPERDRIVE(?:_ENTERPRISE)?\b/.test(source) ||
    /\bdatabaseBinding\b/.test(source) ||
    /\bresolveTenantDatabase\b/.test(source)
  ) {
    throw new Error("Sales tools must not know the tenant's tier or database binding.");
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

export function assertCompanySettingsQueryRules(source: string): void {
  if (!/FROM public\.company_settings[\s\S]*?WHERE org_id = \$1/.test(source)) {
    throw new Error("The company settings read query must filter by org_id = $1.");
  }
  if (!/tenantKey\(tenant, "settings"\)/.test(source)) {
    throw new Error("Company settings KV keys must be built with the tenantKey helper.");
  }
  if (/\bwithPostgresClient\b/.test(source) || /from\s+["']\.\/postgres/.test(source)) {
    throw new Error("Company settings must read through the tenant database, not a direct connection.");
  }
}
