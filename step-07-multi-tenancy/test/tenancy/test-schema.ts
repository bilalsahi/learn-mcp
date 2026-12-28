import { env } from "cloudflare:workers";
import authSchema from "../../migrations/0001_auth.sql?raw";
import tenantsSchema from "../../migrations/0002_tenants.sql?raw";
import ssoSchema from "../../migrations/0003_sso.sql?raw";

export async function ensureControlPlaneSchema(): Promise<void> {
  const existing = await env.AUTH_DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'member'"
  ).first();
  if (!existing) {
    try {
      await env.AUTH_DB.exec(authSchema);
    } catch (error) {
      const created = await env.AUTH_DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'member'"
      ).first();
      if (!created) {
        throw error;
      }
    }
  }

  await env.AUTH_DB.exec(tenantsSchema);
  await env.AUTH_DB.exec(ssoSchema);
}
