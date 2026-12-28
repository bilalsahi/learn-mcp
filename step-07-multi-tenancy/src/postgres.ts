import { Client } from "pg";
import type { TenantContext } from "./tenant.js";

export type TenantScope = Pick<TenantContext, "orgId">;

export async function withPostgresClient<T>(
  connectionString: string | undefined,
  operation: (client: Client) => Promise<T>
): Promise<T> {
  if (!connectionString) {
    throw new Error("The PostgreSQL connection is not configured.");
  }

  const client = new Client({ connectionString });
  // Never log driver error messages here: they can include row values or
  // connection details. The tool handler returns its own sanitized error.
  client.on("error", () => {
    console.error("PostgreSQL client connection error.");
  });

  let connected = false;
  try {
    await client.connect();
    connected = true;
    return await operation(client);
  } finally {
    if (connected) {
      await client.end();
    }
  }
}

export async function forTenant<T>(
  connectionString: string | undefined,
  tenant: TenantScope,
  operation: (client: Client) => Promise<T>
): Promise<T> {
  return withPostgresClient(connectionString, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [
        tenant.orgId
      ]);
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
