import { withPostgresClient } from "../src/postgres.ts";

const connectorRole = "learn_mcp_connector";
const useProduction = process.argv.includes("--production");
const useDedicated = process.argv.includes("--dedicated");
const envVariable = useDedicated
  ? useProduction
    ? "PRODUCTION_DEDICATED_DATABASE_URL"
    : "DEDICATED_DATABASE_URL"
  : useProduction
    ? "PRODUCTION_DATABASE_URL"
    : "DATABASE_URL";
const databaseUrl = process.env[envVariable];

if (!databaseUrl) {
  throw new Error(
    `Set ${envVariable} to the ${
      useDedicated ? "dedicated enterprise database" : "shared database"
    } owner connection before checking roles.`
  );
}

const expectedTenantPredicate = "org_id=current_setting('app.tenant_id',true)";

function normalizePolicyExpression(expression: string | null): string {
  return (expression ?? "")
    .replace(/\s+/g, "")
    .replace(/::text/g, "")
    .replace(/[()]/g, "")
    .toLowerCase();
}

const normalizedExpectedTenantPredicate = normalizePolicyExpression(expectedTenantPredicate);

await withPostgresClient(databaseUrl, async (client) => {
  const roleResult = await client.query<{
    rolbypassrls: boolean;
    rolsuper: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
    can_create_public_objects: boolean;
    can_create_staging_objects: boolean;
  }>(
    `SELECT role.rolbypassrls,
            role.rolsuper,
            role.rolcreatedb,
            role.rolcreaterole,
            has_schema_privilege(role.rolname, 'public', 'CREATE') AS can_create_public_objects,
            has_schema_privilege(role.rolname, 'staging', 'CREATE') AS can_create_staging_objects
     FROM pg_roles AS role
     WHERE role.rolname = $1`,
    [connectorRole]
  );
  const role = roleResult.rows[0];

  if (!role) {
    throw new Error(`Database role "${connectorRole}" does not exist.`);
  }
  if (role.rolbypassrls) {
    throw new Error(`Database role "${connectorRole}" must not have BYPASSRLS.`);
  }
  if (role.rolsuper || role.rolcreatedb || role.rolcreaterole) {
    throw new Error(`Database role "${connectorRole}" has database-administration privileges.`);
  }
  if (
    role.can_create_public_objects ||
    role.can_create_staging_objects
  ) {
    throw new Error(`Database role "${connectorRole}" can perform a forbidden schema operation.`);
  }

  const tableResult = await client.query<{
    qualified_name: string;
    row_security_enabled: boolean;
    row_security_forced: boolean;
    owner_name: string;
    connector_can_truncate: boolean;
    current_role_can_truncate: boolean;
    owner_can_truncate: boolean;
  }>(
    `SELECT namespace.nspname || '.' || relation.relname AS qualified_name,
            relation.relrowsecurity AS row_security_enabled,
            relation.relforcerowsecurity AS row_security_forced,
            pg_get_userbyid(relation.relowner) AS owner_name,
            has_table_privilege($1, relation.oid, 'TRUNCATE') AS connector_can_truncate,
            has_table_privilege(relation.oid, 'TRUNCATE') AS current_role_can_truncate,
            has_table_privilege(pg_get_userbyid(relation.relowner), relation.oid, 'TRUNCATE') AS owner_can_truncate
     FROM pg_class AS relation
     JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
     WHERE namespace.nspname IN ('public', 'staging')
       AND relation.relkind = 'r'
       AND EXISTS (
         SELECT 1
         FROM pg_attribute AS column_info
         WHERE column_info.attrelid = relation.oid
           AND column_info.attname = 'org_id'
           AND column_info.attnum > 0
           AND NOT column_info.attisdropped
       )
     ORDER BY namespace.nspname, relation.relname`,
    [connectorRole]
  );
  const businessTables = tableResult.rows.map((row) => row.qualified_name);
  if (businessTables.length === 0) {
    throw new Error("No business tables with an org_id column were found to check.");
  }

  const unsafeTableReasons = tableResult.rows.flatMap((row) => {
    const reasons: string[] = [];
    if (!row.row_security_enabled) reasons.push("RLS is not enabled");
    if (!row.row_security_forced) reasons.push("RLS is not forced");
    if (row.connector_can_truncate || row.owner_can_truncate || row.current_role_can_truncate) {
      reasons.push("a role can still TRUNCATE");
    }
    return reasons.length > 0 ? [`${row.qualified_name} (${reasons.join(", ")})`] : [];
  });
  if (unsafeTableReasons.length > 0) {
    throw new Error(`Business table protections failed: ${unsafeTableReasons.join("; ")}.`);
  }

  const policyResult = await client.query<{
    qualified_name: string;
    permissive: string;
    roles: string[];
    qual: string | null;
    with_check: string | null;
  }>(
    `SELECT schemaname || '.' || tablename AS qualified_name,
            permissive,
            roles::text[] AS roles,
            qual,
            with_check
     FROM pg_policies
     WHERE schemaname IN ('public', 'staging')`
  );

  for (const tableName of businessTables) {
    const policies = policyResult.rows.filter((row) => row.qualified_name === tableName);
    if (policies.length !== 1) {
      throw new Error(
        `Business table ${tableName} must have exactly one row-level security policy; found ${policies.length}.`
      );
    }
    const policy = policies[0]!;
    if (
      policy.permissive !== "PERMISSIVE" ||
      policy.roles.length !== 1 ||
      policy.roles[0]?.toLowerCase() !== "public" ||
      normalizePolicyExpression(policy.qual) !== normalizedExpectedTenantPredicate ||
      normalizePolicyExpression(policy.with_check) !== normalizedExpectedTenantPredicate
    ) {
      throw new Error(
        `Business table ${tableName} does not have the tenant policy for all roles with matching USING and WITH CHECK.`
      );
    }
  }

  const unsafeObjects = await client.query<{ object_name: string }>(
    `SELECT namespace.nspname || '.' || relation.relname AS object_name
     FROM pg_class AS relation
     JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
     WHERE namespace.nspname IN ('public', 'staging')
       AND (
         (
           relation.relkind = 'm'
           OR (
             relation.relkind = 'v'
             AND NOT COALESCE('security_invoker=true' = ANY(relation.reloptions), false)
           )
         )
         AND has_table_privilege($1, relation.oid, 'SELECT')
       )
     UNION ALL
     SELECT namespace.nspname || '.' || procedure.proname
     FROM pg_proc AS procedure
     JOIN pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
     WHERE namespace.nspname IN ('public', 'staging')
       AND procedure.prosecdef
       AND has_function_privilege($1, procedure.oid, 'EXECUTE')`,
    [connectorRole]
  );
  if (unsafeObjects.rows.length > 0) {
    throw new Error(
      `The connector role can access unsafe database objects: ${unsafeObjects.rows.map((row) => row.object_name).join(", ")}.`
    );
  }

  console.log(
    `Database role "${connectorRole}" passed privilege, RLS policy, TRUNCATE and unsafe-object checks for ${businessTables.length} business tables.`
  );
});
