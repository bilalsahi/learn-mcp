import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./postgres.ts";
import type { TenantContext, TenantTier } from "./tenant.ts";

export const tenantTiers = ["shared", "enterprise"] as const;
export const tenantDatabaseBindings = ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"] as const;

export type TenantDatabaseBinding = (typeof tenantDatabaseBindings)[number];

// The router keeps this mapping closed. A tenant row may name a binding, but
// only this allowlisted mapping decides which Worker binding can be opened.
export const databaseBindingByTier: Readonly<
  Record<TenantTier, TenantDatabaseBinding>
> = Object.freeze({
  shared: "HYPERDRIVE",
  enterprise: "HYPERDRIVE_ENTERPRISE"
});

const tenantDatabaseBindingSchema = z.enum(tenantDatabaseBindings);

export const tenantRegistryRowSchema = z
  .object({
    org_id: z.string().min(1).max(256),
    tier: z.enum(tenantTiers),
    database_binding: tenantDatabaseBindingSchema
  })
  .strict()
  .refine(
    (row) => databaseBindingByTier[row.tier] === row.database_binding,
    {
      message: "The tenant tier and database binding do not match.",
      path: ["database_binding"]
    }
  );

export type TenantRegistryRow = z.infer<typeof tenantRegistryRowSchema>;

export type TenantDatabaseBindings = Readonly<{
  HYPERDRIVE?: Readonly<{ connectionString?: string }> | undefined;
  HYPERDRIVE_ENTERPRISE?: Readonly<{ connectionString?: string }> | undefined;
}>;

export type TenantDatabase = Readonly<{
  forTenant<T>(operation: (client: Client) => Promise<T>): Promise<T>;
}>;

/**
 * Reads the company's tier from the D1 control-plane registry. A missing row
 * means the company is on the shared tier. An invalid row (unknown tier,
 * unknown binding or a tier/binding mismatch) throws, so the request fails
 * closed instead of reaching a database the configuration did not intend.
 */
export async function resolveTenantTier(
  authDatabase: Env["AUTH_DB"],
  orgId: string
): Promise<TenantTier> {
  const row = await authDatabase
    .prepare(
      `SELECT org_id, tier, database_binding
       FROM tenants
       WHERE org_id = ?`
    )
    .bind(orgId)
    .first<Record<string, unknown>>();

  if (!row) {
    return "shared";
  }

  const parsed = tenantRegistryRowSchema.safeParse(row);
  if (!parsed.success || parsed.data.org_id !== orgId) {
    throw new Error("The tenant registry entry is invalid.");
  }

  return parsed.data.tier;
}

/**
 * Selects the Worker Hyperdrive binding for a verified tenant. This and
 * `createTenantDatabase` are the only places that read a tier to choose a
 * database; tool and resource handlers receive the resulting TenantDatabase.
 */
export function resolveTenantDatabase(
  env: TenantDatabaseBindings,
  tenant: Pick<TenantContext, "tier">
): { binding: TenantDatabaseBinding; connectionString: string } {
  if (tenant.tier !== "shared" && tenant.tier !== "enterprise") {
    throw new Error("Unknown tenant tier.");
  }

  const binding = databaseBindingByTier[tenant.tier];
  const connectionString = env[binding]?.connectionString;
  if (!connectionString) {
    throw new Error(`The ${binding} Hyperdrive binding is not configured.`);
  }

  return { binding, connectionString };
}

export function createTenantDatabaseForConnection(
  connectionString: string | undefined,
  tenant: TenantContext
): TenantDatabase {
  const requestTenant = Object.freeze({ ...tenant });
  return Object.freeze({
    forTenant: <T>(operation: (client: Client) => Promise<T>): Promise<T> =>
      forTenant(connectionString, requestTenant, operation)
  });
}

export function createTenantDatabase(
  env: TenantDatabaseBindings,
  tenant: TenantContext
): TenantDatabase {
  const { connectionString } = resolveTenantDatabase(env, tenant);
  return createTenantDatabaseForConnection(connectionString, tenant);
}
