import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import indexSource from "../../src/index.ts?raw";
import salesToolsSource from "../../src/sales-tools.ts?raw";
import { createMcpProtocolHandler } from "../../src/index.js";
import type { TenantContext } from "../../src/tenant.js";
import {
  createTenantDatabase,
  resolveTenantDatabase,
  resolveTenantTier,
  tenantDatabaseBindings,
  tenantRegistryRowSchema
} from "../../src/tenant-router.js";
import { ensureControlPlaneSchema } from "./test-schema.js";

beforeAll(async () => {
  await ensureControlPlaneSchema();
});

const sharedEnv = {
  HYPERDRIVE: { connectionString: "postgres://shared.example/shared" },
  HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise.example/dedicated" }
};

const sharedTenant: TenantContext = Object.freeze({
  orgId: "router-org-shared",
  userId: "router-user-shared",
  role: "member",
  tier: "shared"
});

const enterpriseTenant: TenantContext = Object.freeze({
  orgId: "router-org-enterprise",
  userId: "router-user-enterprise",
  role: "member",
  tier: "enterprise"
});

describe("tenant registry", () => {
  it("accepts only the allowed tier and matching database binding pairs", () => {
    expect(
      tenantRegistryRowSchema.safeParse({
        org_id: "org-1",
        tier: "shared",
        database_binding: "HYPERDRIVE"
      }).success
    ).toBe(true);
    expect(
      tenantRegistryRowSchema.safeParse({
        org_id: "org-1",
        tier: "enterprise",
        database_binding: "HYPERDRIVE_ENTERPRISE"
      }).success
    ).toBe(true);

    for (const row of [
      { org_id: "org-1", tier: "shared", database_binding: "HYPERDRIVE_ENTERPRISE" },
      { org_id: "org-1", tier: "enterprise", database_binding: "HYPERDRIVE" },
      { org_id: "org-1", tier: "enterprise", database_binding: "HYPERDRIVE_OTHER" },
      { org_id: "org-1", tier: "gold", database_binding: "HYPERDRIVE" },
      {
        org_id: "org-1",
        tier: "shared",
        database_binding: "HYPERDRIVE",
        is_admin: true
      }
    ]) {
      expect(tenantRegistryRowSchema.safeParse(row).success, JSON.stringify(row)).toBe(false);
    }
  });

  it("rejects an invalid registry row instead of routing to a database", async () => {
    const fakeAuthDatabase = {
      prepare: () => ({
        bind: () => ({
          first: async () => ({
            org_id: "org-invalid",
            tier: "enterprise",
            database_binding: "HYPERDRIVE"
          })
        })
      })
    } as unknown as Env["AUTH_DB"];

    await expect(resolveTenantTier(fakeAuthDatabase, "org-invalid")).rejects.toThrow(
      /invalid/i
    );
  });

  it("reads an enterprise row from D1 and defaults unknown companies to shared", async () => {
    expect(await resolveTenantTier(env.AUTH_DB, "unregistered-router-org")).toBe("shared");

    const now = new Date().toISOString();
    const orgId = `router-enterprise-${crypto.randomUUID()}`;
    await env.AUTH_DB.prepare(
      `INSERT INTO tenants (org_id, tier, database_binding, created_at, updated_at)
       VALUES (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE', ?, ?)`
    )
      .bind(orgId, now, now)
      .run();

    expect(await resolveTenantTier(env.AUTH_DB, orgId)).toBe("enterprise");
  });
});

describe("tenant database router", () => {
  it("allows only the shared and dedicated enterprise bindings", () => {
    expect([...tenantDatabaseBindings]).toEqual(["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]);
  });

  it("returns the shared Hyperdrive connection for a shared-tier company", () => {
    expect(resolveTenantDatabase(sharedEnv, sharedTenant)).toEqual({
      binding: "HYPERDRIVE",
      connectionString: "postgres://shared.example/shared"
    });
  });

  it("returns the dedicated Hyperdrive connection for an enterprise company", () => {
    expect(resolveTenantDatabase(sharedEnv, enterpriseTenant)).toEqual({
      binding: "HYPERDRIVE_ENTERPRISE",
      connectionString: "postgres://enterprise.example/dedicated"
    });
  });

  it("fails closed when the required binding is missing or the tier is invalid", () => {
    expect(() =>
      resolveTenantDatabase(
        { HYPERDRIVE: sharedEnv.HYPERDRIVE },
        enterpriseTenant
      )
    ).toThrow(/HYPERDRIVE_ENTERPRISE/);
    expect(() =>
      resolveTenantDatabase(sharedEnv, {
        ...sharedTenant,
        tier: "unknown"
      } as unknown as TenantContext)
    ).toThrow(/Unknown tenant tier/);
  });

  it("gives tools a frozen tenant database handle rather than bindings or a tier", () => {
    const database = createTenantDatabase(sharedEnv, enterpriseTenant);
    expect(Object.isFrozen(database)).toBe(true);
    expect(Object.keys(database)).toEqual(["forTenant"]);
    expect("tier" in database).toBe(false);
    expect("binding" in database).toBe(false);
    expect("connectionString" in database).toBe(false);
  });

  it("keeps tier and database binding checks out of tool code", () => {
    expect(salesToolsSource).not.toMatch(/\b(?:tenant|ctx)\.tier\b/);
    expect(salesToolsSource).not.toMatch(/\bHYPERDRIVE(?:_ENTERPRISE)?\b/);
    expect(salesToolsSource).not.toMatch(/\bresolveTenantDatabase\b/);
    expect(salesToolsSource).not.toMatch(/\bdatabaseBinding\b/);
    expect(salesToolsSource).not.toMatch(/from\s+["']\.\/postgres/);

    // The tools registered in index.ts also receive only the router handle.
    const serverSource = indexSource.slice(
      indexSource.indexOf("function createMcpServer"),
      indexSource.indexOf("export function createMcpProtocolHandler")
    );
    expect(serverSource).not.toMatch(/\btenant\.tier\b/);
    expect(serverSource).not.toMatch(/\bHYPERDRIVE(?:_ENTERPRISE)?\b/);
  });

  it("advertises the same tools for a shared and an enterprise tenant", async () => {
    async function listToolNames(tenant: TenantContext): Promise<string[]> {
      const response = await createMcpProtocolHandler(tenant).fetch(
        new Request("https://example.com/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/list"
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: crypto.randomUUID(),
            method: "tools/list",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {}
              }
            }
          })
        })
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const text = await response.text();
      const contentType = response.headers.get("content-type") ?? "";
      const jsonText = contentType.includes("text/event-stream")
        ? text
            .split(/\r?\n/)
            .find((line) => line.startsWith("data:"))
            ?.slice("data:".length)
            .trim()
        : text;
      const parsed = JSON.parse(jsonText!) as {
        result?: { tools?: Array<{ name: string }> };
      };
      return (parsed.result?.tools ?? []).map((tool) => tool.name).sort();
    }

    expect(await listToolNames(sharedTenant)).toEqual(await listToolNames(enterpriseTenant));
  });
});
