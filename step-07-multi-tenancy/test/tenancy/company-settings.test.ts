import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createMcpProtocolHandler, type TenantContext } from "../../src/index.js";
import {
  DEFAULT_COMPANY_SETTINGS,
  clearSettingsCache,
  getCompanySettings,
  readSettingsCache,
  updateCompanySettings,
  writeSettingsCache,
  type SettingsKv
} from "../../src/company-settings.js";
import type { TenantDatabase } from "../../src/tenant-router.js";

type JsonRpcResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  };
  error?: { message?: string };
};

const tenant: TenantContext = Object.freeze({
  orgId: "org-settings",
  userId: "user-settings",
  role: "admin",
  tier: "shared"
});

function createFakeKv(initial: Record<string, string> = {}): SettingsKv & {
  store: Map<string, string>;
} {
  const store = new Map(Object.entries(initial));
  return {
    store,
    get: async (key: string) => (store.has(key) ? store.get(key)! : null),
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    }
  };
}

type SettingsRow = {
  org_id: string;
  currency: string;
  fiscal_year_start_month: number | string;
  sales_threshold: number | string;
};

function createFakeDatabase(
  initialRows: SettingsRow[] = []
): TenantDatabase & {
  forTenantCalls: number;
} {
  const rowsByOrg = new Map(initialRows.map((row) => [row.org_id, row]));
  const state = { forTenantCalls: 0 };
  return {
    forTenantCalls: state,
    forTenant: async (fn: (client: {
      query: (sql: string, params: unknown[]) => Promise<{ rows: SettingsRow[] }>;
    }) => Promise<unknown>) => {
      state.forTenantCalls += 1;
      return fn({
        query: async (sql: string, params: unknown[]) => {
          if (sql.startsWith("SELECT")) {
            const row = rowsByOrg.get(params[0] as string);
            return { rows: row ? [row] : [] };
          }
          // The update uses an upsert with parameters
          // [orgId, currency|null, month|null, threshold|null, userId].
          const [orgId, currency, month, threshold] = params as [
            string,
            string | null,
            number | null,
            number | null
          ];
          const existing = rowsByOrg.get(orgId) ?? {
            org_id: orgId,
            currency: "USD",
            fiscal_year_start_month: 1,
            sales_threshold: 0
          };
          const next: SettingsRow = { ...existing };
          if (currency) {
            next.currency = currency;
          }
          if (month !== null) {
            next.fiscal_year_start_month = month;
          }
          if (threshold !== null) {
            next.sales_threshold = threshold;
          }
          rowsByOrg.set(orgId, next);
          return { rows: [next] };
        }
      });
    }
  };
}

async function callTool(
  tenant: TenantContext,
  name: string,
  args: Record<string, unknown>
): Promise<JsonRpcResponse> {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": "tools/call",
    "Mcp-Name": name
  });
  const response = await createMcpProtocolHandler(tenant).fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {}
          }
        }
      })
    })
  );

  expect(response.status, await response.clone().text()).toBe(200);
  const responseText = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  const jsonText = contentType.includes("text/event-stream")
    ? responseText
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"))
        ?.slice("data:".length)
        .trim()
    : responseText;
  expect(jsonText).toBeDefined();
  return JSON.parse(jsonText!) as JsonRpcResponse;
}

describe("company settings service", () => {
  it("returns the default settings and caches them in KV on first read", async () => {
    const database = createFakeDatabase();
    const settingsKv = createFakeKv();
    const settings = await getCompanySettings({
      database,
      settingsKv,
      tenant
    });

    expect(settings).toEqual(DEFAULT_COMPANY_SETTINGS);
    expect(settingsKv.store.has(`org:${tenant.orgId}:settings`)).toBe(true);
    const cached = JSON.parse(settingsKv.store.get(`org:${tenant.orgId}:settings`)!) as unknown;
    expect(cached).toEqual(DEFAULT_COMPANY_SETTINGS);
  });

  it("reads settings from KV before touching the database", async () => {
    const cachedSettings = {
      currency: "EUR",
      fiscalYearStartMonth: 4,
      salesThreshold: 250
    };
    const settingsKv = createFakeKv({
      [`org:${tenant.orgId}:settings`]: JSON.stringify(cachedSettings)
    });
    const database = {
      forTenant: async () => {
        throw new Error("The database must not be called for a cached read.");
      }
    };

    const settings = await getCompanySettings({
      database: database as unknown as TenantDatabase,
      settingsKv,
      tenant
    });

    expect(settings).toEqual(cachedSettings);
  });

  it("updates a partial setting through the database and clears the KV cache", async () => {
    const settingsKv = createFakeKv();
    await writeSettingsCache(settingsKv, tenant, DEFAULT_COMPANY_SETTINGS);
    expect(settingsKv.store.size).toBe(1);

    const database = createFakeDatabase();
    const settings = await updateCompanySettings({
      database,
      settingsKv,
      tenant,
      update: { currency: "GBP" }
    });

    expect(settings.currency).toBe("GBP");
    expect(settings.fiscalYearStartMonth).toBe(1);
    expect(settings.salesThreshold).toBe(0);
    expect(settingsKv.store.size).toBe(0);
  });

  it("readSettingsCache returns undefined for a missing key", async () => {
    const settingsKv = createFakeKv();
    await expect(readSettingsCache(settingsKv, tenant)).resolves.toBeUndefined();
  });

  it("clearSettingsCache deletes the tenant's settings key only", async () => {
    const settingsKv = createFakeKv();
    await writeSettingsCache(settingsKv, tenant, DEFAULT_COMPANY_SETTINGS);
    await clearSettingsCache(settingsKv, tenant);
    await expect(readSettingsCache(settingsKv, tenant)).resolves.toBeUndefined();
  });
});

describe("company settings tool with a KV-cached value", () => {
  it("get_company_settings returns the cached settings without a database read", async () => {
    const orgId = "org-kv-settings";
    const tenant: TenantContext = Object.freeze({
      orgId,
      userId: "user-kv-settings",
      role: "admin",
      tier: "shared"
    });
    const cached = {
      currency: "EUR",
      fiscalYearStartMonth: 4,
      salesThreshold: 250
    };
    await env.SETTINGS_KV.put(
      `org:${orgId}:settings`,
      JSON.stringify(cached)
    );

    const response = await callTool(tenant, "get_company_settings", {});
    expect(response.result?.isError).toBeUndefined();
    expect(response.result?.structuredContent).toEqual(cached);
  });

  it("update_company_settings refuses a member", async () => {
    const tenant: TenantContext = Object.freeze({
      orgId: "org-settings-member",
      userId: "user-settings-member",
      role: "member",
      tier: "shared"
    });
    const response = await callTool(tenant, "update_company_settings", {
      currency: "EUR"
    });

    expect(response.result?.isError).toBe(true);
    expect(
      response.result?.content?.[0]?.text ?? ""
    ).toContain("403 Forbidden");
  });
});
