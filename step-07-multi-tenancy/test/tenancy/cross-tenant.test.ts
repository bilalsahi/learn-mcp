import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import salesToolsSource from "../../src/sales-tools.ts?raw";
import companySettingsSource from "../../src/company-settings.ts?raw";
import { createMcpProtocolHandler, type TenantContext } from "../../src/index.js";
import { readSettingsCache } from "../../src/company-settings.js";
import { forTenant } from "../../src/postgres.js";
import { resolveTenantContext, tenantKey } from "../../src/tenant.js";
import { resolveTenantTier } from "../../src/tenant-router.js";
import {
  assertCompanySettingsQueryRules,
  assertTenantQueries
} from "../../scripts/tenant-query-rules.js";
import {
  Client as FakeClient,
  clearFakeObservations,
  getFakeConnectionLog,
  getFakeSqlLog,
  getFakeTable,
  resetFakePostgres,
  seedFakeDatabase,
  type FakeDatabaseSeed
} from "./fake-postgres.js";
import { ensureControlPlaneSchema } from "./test-schema.js";

vi.mock("pg", async () => await import("./fake-postgres.js"));

type JsonRpcResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    tools?: Array<{
      name: string;
      inputSchema?: { properties?: Record<string, unknown> };
    }>;
    resources?: unknown[];
    prompts?: unknown[];
  };
  error?: { code?: number; message?: string };
};

type CliResult = {
  status: number;
  body: JsonRpcResponse;
};

const runId = crypto.randomUUID().slice(0, 8);

const orgA = `cross-a-${runId}`;
const orgB = `cross-b-${runId}`;
const orgAName = `Cross Company A ${runId}`;
const orgBName = `Cross Company B ${runId}`;
const userAAdmin = `cross-user-a-admin-${runId}`;
const userAMember = `cross-user-a-member-${runId}`;
const userBAdmin = `cross-user-b-admin-${runId}`;
const userBMember = `cross-user-b-member-${runId}`;
const aAdminEmail = `cross-a-admin-${runId}@example.test`;
const aMemberEmail = `cross-a-member-${runId}@example.test`;
const bAdminEmail = `cross-b-admin-${runId}@example.test`;
const bMemberEmail = `cross-b-member-${runId}@example.test`;

const aOrder1 = `A-ORDER-1-${runId}`;
const aOrder2 = `A-ORDER-2-${runId}`;
const bOrder1 = `B-ORDER-1-${runId}`;
const bOrder2 = `B-ORDER-2-${runId}`;
const aCustomerId = `A-CUSTOMER-${runId}`;
const bCustomerId = `B-CUSTOMER-${runId}`;
const aProductSku = `A-SKU-${runId}`;
const bProductSku = `B-SKU-${runId}`;
const aCategoryId = `A-CATEGORY-${runId}`;
const bCategoryId = `B-CATEGORY-${runId}`;
const aCustomerName = `A Customer ${runId}`;
const bCustomerName = `B Customer ${runId}`;
const aCustomerEmail = `a-customer-${runId}@example.test`;
const bCustomerEmail = `b-customer-${runId}@example.test`;
const aCity = `A City ${runId}`;
const bCity = `B City ${runId}`;
const aProductName = `A Product ${runId}`;
const bProductName = `B Product ${runId}`;
const aCategoryName = `A Category ${runId}`;
const bCategoryName = `B Category ${runId}`;

const aSettings = {
  currency: "USD",
  fiscalYearStartMonth: 1,
  salesThreshold: 250
};
const bSettings = {
  currency: "EUR",
  fiscalYearStartMonth: 4,
  salesThreshold: 98765.43
};
const bSettingsKey = `org:${orgB}:settings`;
const aSettingsKey = `org:${orgA}:settings`;

const tenantAAdmin: TenantContext = Object.freeze({
  orgId: orgA,
  userId: userAAdmin,
  role: "admin",
  tier: "shared"
});
const tenantAMember: TenantContext = Object.freeze({
  orgId: orgA,
  userId: userAMember,
  role: "member",
  tier: "shared"
});
const tenantBAdmin: TenantContext = Object.freeze({
  orgId: orgB,
  userId: userBAdmin,
  role: "admin",
  tier: "enterprise"
});
const tenantBMember: TenantContext = Object.freeze({
  orgId: orgB,
  userId: userBMember,
  role: "member",
  tier: "enterprise"
});

const bCanaries = [
  orgB,
  orgBName,
  userBAdmin,
  userBMember,
  bAdminEmail,
  bMemberEmail,
  bOrder1,
  bOrder2,
  bCustomerId,
  bProductSku,
  bCategoryId,
  bCustomerName,
  bProductName,
  bCustomerEmail,
  bCity,
  bCategoryName,
  String(bSettings.salesThreshold)
];

let sharedUrl = "";
let enterpriseUrl = "";

function companySeed(input: {
  orgId: string;
  categoryId: string;
  categoryName: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  city: string;
  productSku: string;
  productName: string;
  unitPrice: number;
  orders: Array<{
    orderId: string;
    orderDate: string;
    quantity: number;
  }>;
  settings: typeof aSettings;
}): FakeDatabaseSeed {
  return {
    categories: [
      {
        org_id: input.orgId,
        category_id: input.categoryId,
        category_name: input.categoryName
      }
    ],
    customers: [
      {
        org_id: input.orgId,
        customer_id: input.customerId,
        customer_name: input.customerName,
        customer_email: input.customerEmail,
        customer_city: input.city
      }
    ],
    products: [
      {
        org_id: input.orgId,
        product_sku: input.productSku,
        product_name: input.productName,
        category_id: input.categoryId,
        catalog_price: input.unitPrice.toFixed(2)
      }
    ],
    orders: input.orders.map((order) => ({
      org_id: input.orgId,
      order_id: order.orderId,
      order_date: order.orderDate,
      customer_id: input.customerId
    })),
    order_items: input.orders.map((order) => ({
      org_id: input.orgId,
      order_id: order.orderId,
      product_sku: input.productSku,
      quantity: order.quantity,
      unit_price: input.unitPrice
    })),
    company_settings: [
      {
        org_id: input.orgId,
        currency: input.settings.currency,
        fiscal_year_start_month: input.settings.fiscalYearStartMonth,
        sales_threshold: input.settings.salesThreshold
      }
    ],
    flat_sales: input.orders.map((order) => ({
      org_id: input.orgId,
      order_ref: order.orderId,
      order_date: order.orderDate,
      customer_ref: input.customerId,
      customer_name: input.customerName,
      customer_email: input.customerEmail,
      customer_city: input.city,
      product_sku: input.productSku,
      product_name: input.productName,
      product_category: input.categoryName,
      unit_price: input.unitPrice,
      quantity: order.quantity
    }))
  };
}

function combinedSeed(): FakeDatabaseSeed {
  const seedA = companySeed({
    orgId: orgA,
    categoryId: aCategoryId,
    categoryName: aCategoryName,
    customerId: aCustomerId,
    customerName: aCustomerName,
    customerEmail: aCustomerEmail,
    city: aCity,
    productSku: aProductSku,
    productName: aProductName,
    unitPrice: 10,
    orders: [
      { orderId: aOrder1, orderDate: "2026-01-10", quantity: 1 },
      { orderId: aOrder2, orderDate: "2026-01-11", quantity: 2 }
    ],
    settings: aSettings
  });
  const seedB = companySeed({
    orgId: orgB,
    categoryId: bCategoryId,
    categoryName: bCategoryName,
    customerId: bCustomerId,
    customerName: bCustomerName,
    customerEmail: bCustomerEmail,
    city: bCity,
    productSku: bProductSku,
    productName: bProductName,
    unitPrice: 70,
    orders: [
      { orderId: bOrder1, orderDate: "2026-01-15", quantity: 2 },
      { orderId: bOrder2, orderDate: "2026-01-16", quantity: 1 }
    ],
    settings: bSettings
  });

  const combined: FakeDatabaseSeed = {};
  for (const table of Object.keys({
    ...seedA,
    ...seedB
  }) as Array<keyof FakeDatabaseSeed>) {
    combined[table] = [...(seedA[table] ?? []), ...(seedB[table] ?? [])];
  }
  return combined;
}

async function insertUserAndMembership(input: {
  userId: string;
  email: string;
  name: string;
  orgId: string;
  orgName?: string;
  role: "admin" | "member";
}): Promise<void> {
  const now = new Date().toISOString();
  if (input.orgName) {
    await env.AUTH_DB.prepare(
      `INSERT INTO organization (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    )
      .bind(input.orgId, input.orgName, `slug-${input.orgId}`, now)
      .run();
  }
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind(input.userId, input.name, input.email, now, now),
    env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(
      `member-${crypto.randomUUID()}`,
      input.orgId,
      input.userId,
      input.role,
      now
    )
  ]);
}

beforeAll(async () => {
  await ensureControlPlaneSchema();
  sharedUrl = env.HYPERDRIVE.connectionString;
  enterpriseUrl = env.HYPERDRIVE_ENTERPRISE.connectionString;
  expect(sharedUrl).not.toBe(enterpriseUrl);

  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind(userAAdmin, `A Admin ${runId}`, aAdminEmail, now, now),
    env.AUTH_DB.prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind(userAMember, `A Member ${runId}`, aMemberEmail, now, now),
    env.AUTH_DB.prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind(userBAdmin, `B Admin ${runId}`, bAdminEmail, now, now),
    env.AUTH_DB.prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind(userBMember, `B Member ${runId}`, bMemberEmail, now, now),
    env.AUTH_DB.prepare(
      `INSERT INTO organization (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind(orgA, orgAName, `slug-${orgA}`, now),
    env.AUTH_DB.prepare(
      `INSERT INTO organization (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind(orgB, orgBName, `slug-${orgB}`, now),
    env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, 'admin', ?)`
    ).bind(`member-a-admin-${runId}`, orgA, userAAdmin, now),
    env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, 'member', ?)`
    ).bind(`member-a-member-${runId}`, orgA, userAMember, now),
    env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, 'admin', ?)`
    ).bind(`member-b-admin-${runId}`, orgB, userBAdmin, now),
    env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, 'member', ?)`
    ).bind(`member-b-member-${runId}`, orgB, userBMember, now),
    env.AUTH_DB.prepare(
      `INSERT INTO tenants (org_id, tier, database_binding, created_at, updated_at)
       VALUES (?, 'shared', 'HYPERDRIVE', ?, ?)`
    ).bind(orgA, now, now),
    env.AUTH_DB.prepare(
      `INSERT INTO tenants (org_id, tier, database_binding, created_at, updated_at)
       VALUES (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE', ?, ?)`
    ).bind(orgB, now, now)
  ]);
});

beforeEach(async () => {
  resetFakePostgres();
  clearFakeObservations();
  // Both fixture databases hold atoms from both companies so a missing RLS
  // policy or query filter is detectable, while the router still sends each
  // company only to its own tier's database.
  const seed = combinedSeed();
  seedFakeDatabase(sharedUrl, seed);
  seedFakeDatabase(enterpriseUrl, seed);

  await env.SETTINGS_KV.delete(aSettingsKey);
  await env.SETTINGS_KV.delete(bSettingsKey);
  await env.SETTINGS_KV.put(bSettingsKey, JSON.stringify(bSettings));
});

async function callMcp(
  tenant: TenantContext,
  method: string,
  params: Record<string, unknown> = {}
): Promise<CliResult> {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method
  });
  const nameForHeader =
    typeof params.uri === "string"
      ? params.uri
      : typeof params.name === "string"
        ? params.name
        : undefined;
  if (
    nameForHeader &&
    ["tools/call", "resources/read", "prompts/get", "tasks/get", "tasks/update", "tasks/cancel"].includes(
      method
    )
  ) {
    headers.set("Mcp-Name", nameForHeader);
  }

  const response = await createMcpProtocolHandler(tenant).fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {}
          }
        }
      })
    })
  );
  const responseText = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  const jsonText = contentType.includes("text/event-stream")
    ? responseText
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"))
        ?.slice("data:".length)
        .trim()
    : responseText;
  expect(jsonText, `empty protocol response for ${method}`).toBeTruthy();
  return {
    status: response.status,
    body: JSON.parse(jsonText!) as JsonRpcResponse
  };
}

async function callTool(
  tenant: TenantContext,
  name: string,
  args: Record<string, unknown>
): Promise<JsonRpcResponse> {
  const response = await callMcp(tenant, "tools/call", { name, arguments: args });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body;
}

function textOf(response: JsonRpcResponse | undefined): string {
  return response?.result?.content?.[0]?.text ?? "";
}

function expectNoBData(payload: unknown, label: string): void {
  const serialized =
    typeof payload === "string" ? payload : JSON.stringify(payload ?? "");
  for (const canary of bCanaries) {
    expect(
      serialized.includes(canary),
      `${label} leaked company B value "${canary}"`
    ).toBe(false);
  }
}

function expectOnlyOrgRows(
  rows: Array<{ org_id: unknown; order_id?: unknown }>,
  allowedOrgId: string,
  label: string
): void {
  const foreign = rows.filter((row) => row.org_id !== allowedOrgId);
  if (foreign.length > 0) {
    throw new Error(
      `${label} leaked ${foreign.length} row(s) belonging to another company.`
    );
  }
}

function assertActiveCompanyOrder(
  rows: Array<{ org_id: unknown; order_id: unknown }>,
  expectedOrderId: string,
  expectedOrgId: string
): void {
  if (
    rows.length !== 1 ||
    rows[0]?.org_id !== expectedOrgId ||
    rows[0]?.order_id !== expectedOrderId
  ) {
    throw new Error(
      "The active-company read did not return exactly its own order."
    );
  }
}

describe("two-company fixture and tenant routing", () => {
  it("resolves one shared-tier and one dedicated-tier company from verified claims", async () => {
    const resolutionA = await resolveTenantContext(
      env.AUTH_DB,
      { sub: userAAdmin, orgId: orgA },
      (orgId) => (orgId === orgA ? "shared" : "enterprise")
    );
    const resolutionB = await resolveTenantContext(
      env.AUTH_DB,
      { sub: userBAdmin, orgId: orgB },
      (orgId) => (orgId === orgA ? "shared" : "enterprise")
    );

    expect(resolutionA).toEqual({ ok: true, tenant: tenantAAdmin });
    expect(resolutionB).toEqual({ ok: true, tenant: tenantBAdmin });
  });

  it("routes A only to the shared database and B only to the dedicated database", async () => {
    clearFakeObservations();
    const aResult = await callTool(tenantAAdmin, "check_database_connection", {});
    expect(aResult.result?.isError).toBeUndefined();
    expect(getFakeConnectionLog()).toEqual([sharedUrl]);
    expect(
      getFakeSqlLog().every((entry) => entry.bypassRls === false)
    ).toBe(true);
    expect(
      getFakeSqlLog().some(
        (entry) =>
          entry.sql.includes("set_config('app.tenant_id'") &&
          entry.params[0] === orgA
      )
    ).toBe(true);

    clearFakeObservations();
    const bResult = await callTool(tenantBAdmin, "check_database_connection", {});
    expect(bResult.result?.isError).toBeUndefined();
    expect(getFakeConnectionLog()).toEqual([enterpriseUrl]);
    expect(
      getFakeSqlLog().every((entry) => entry.bypassRls === false)
    ).toBe(true);
    expect(
      getFakeSqlLog().some(
        (entry) =>
          entry.sql.includes("set_config('app.tenant_id'") &&
          entry.params[0] === orgB
      )
    ).toBe(true);
    expectNoBData(aResult, "company A connection check");
  });
});

describe("cross-tenant tool matrix", () => {
  it("lists only company A's orders and rejects foreign filters and guessed order IDs", async () => {
    const all = await callTool(tenantAAdmin, "list_orders", {
      startDate: "2026-01-01",
      endDate: "2026-01-31"
    });
    expect(all.result?.isError).toBeUndefined();
    expectNoBData(all, "list_orders");
    const page = all.result?.structuredContent as {
      orders: Array<{ orderId: string; orderDate: string; total: number }>;
      nextCursor: string | null;
    };
    expect(page.orders.map((order) => order.orderId)).toEqual([
      aOrder2,
      aOrder1
    ]);
    expect(page.orders.map((order) => order.total)).toEqual([20, 10]);

    const foreignCustomer = await callTool(tenantAAdmin, "list_orders", {
      customerId: bCustomerId
    });
    const missingCustomer = await callTool(tenantAAdmin, "list_orders", {
      customerId: `MISSING-CUSTOMER-${runId}`
    });
    expect(foreignCustomer.result?.isError).toBeUndefined();
    expect(foreignCustomer.result?.structuredContent).toEqual({
      orders: [],
      nextCursor: null
    });
    expect(foreignCustomer.result?.structuredContent).toEqual(
      missingCustomer.result?.structuredContent
    );
    expectNoBData(foreignCustomer, "list_orders foreign customer");

    const foreignProduct = await callTool(tenantAAdmin, "list_orders", {
      productSku: bProductSku
    });
    expect(foreignProduct.result?.isError).toBeUndefined();
    expect(foreignProduct.result?.structuredContent).toEqual({
      orders: [],
      nextCursor: null
    });
    expectNoBData(foreignProduct, "list_orders foreign product");

    const guessedOrderArgument = await callTool(tenantAAdmin, "list_orders", {
      orderId: bOrder1
    });
    expect(guessedOrderArgument.result?.isError).toBe(true);
    expect(textOf(guessedOrderArgument)).toContain("Input validation error");
    expectNoBData(guessedOrderArgument, "list_orders guessed orderId input");

    const missingOrderTool = await callTool(tenantAAdmin, "get_order", {
      orderId: bOrder1
    });
    expect(missingOrderTool.error?.message).toContain("Tool get_order not found");
    expectNoBData(missingOrderTool, "get_order guessed tool");
  });

  it("answers every fixed business question with company A's rows only", async () => {
    const questions = [
      "monthly_revenue",
      "top_products",
      "top_customers",
      "revenue_by_category",
      "orders_by_city",
      "average_order_value",
      "daily_revenue",
      "units_sold_by_product",
      "order_count",
      "largest_orders"
    ] as const;

    for (const question of questions) {
      const response = await callTool(tenantAAdmin, "answer_business_question", {
        question,
        startDate: "2026-01-01",
        endDate: "2026-01-31"
      });
      expect(response.result?.isError, question).toBeUndefined();
      expectNoBData(response, `answer_business_question ${question}`);
      const results = (
        response.result?.structuredContent as {
          results: Array<{ label: string; value: number }>;
        }
      ).results;
      expect(results.length, question).toBeGreaterThan(0);
    }

    const count = await callTool(tenantAAdmin, "answer_business_question", {
      question: "order_count",
      startDate: "2026-01-01",
      endDate: "2026-01-31"
    });
    expect(
      (count.result?.structuredContent as { results: Array<{ value: number }> })
        .results
    ).toEqual([{ label: "order_count", value: 2 }]);

    const monthly = await callTool(tenantAAdmin, "answer_business_question", {
      question: "monthly_revenue",
      startDate: "2026-01-01",
      endDate: "2026-01-31"
    });
    expect(
      (monthly.result?.structuredContent as { results: Array<{ value: number }> })
        .results
    ).toEqual([
      expect.objectContaining({ label: "2026-01", value: 30, orderCount: 2 })
    ]);
  });

  it("compares designs with only company A's flat and normalized rows", async () => {
    for (const question of [
      "monthly_revenue",
      "top_products",
      "top_customers",
      "order_count",
      "average_order_value"
    ] as const) {
      const response = await callTool(tenantAAdmin, "compare_designs", {
        question,
        startDate: "2026-01-01",
        endDate: "2026-01-31"
      });
      expect(response.result?.isError, question).toBeUndefined();
      expectNoBData(response, `compare_designs ${question}`);
      const structured = response.result?.structuredContent as {
        differences: unknown[];
        anomalies: {
          flatRows: number;
          normalizedOrderItems: number;
          multiProductCells: number;
          customersWithConflictingDetails: number;
        };
      };
      expect(structured.differences, question).toEqual([]);
      expect(structured.anomalies, question).toEqual({
        flatRows: 2,
        normalizedOrderItems: 2,
        multiProductCells: 0,
        customersWithConflictingDetails: 0
      });
    }
  });

  it("summarizes sales only for company A across all groupings", async () => {
    for (const groupBy of ["month", "product", "customer"] as const) {
      const response = await callTool(tenantAAdmin, "get_sales_summary", {
        groupBy,
        startDate: "2026-01-01",
        endDate: "2026-01-31"
      });
      expect(response.result?.isError, groupBy).toBeUndefined();
      expectNoBData(response, `get_sales_summary ${groupBy}`);
      const results = (
        response.result?.structuredContent as {
          results: Array<{ revenue: number; orderCount: number }>;
        }
      ).results;
      expect(results, groupBy).toHaveLength(1);
      expect(results[0]?.revenue, groupBy).toBe(30);
      expect(results[0]?.orderCount, groupBy).toBe(2);
    }
  });

  it("creates orders only in company A and treats foreign references as missing", async () => {
    const foreignCustomer = await callTool(tenantAAdmin, "create_order", {
      customerId: bCustomerId,
      orderDate: "2026-01-20",
      items: [{ productSku: aProductSku, quantity: 1 }]
    });
    const foreignProduct = await callTool(tenantAAdmin, "create_order", {
      customerId: aCustomerId,
      orderDate: "2026-01-20",
      items: [{ productSku: bProductSku, quantity: 1 }]
    });
    const missingCustomer = await callTool(tenantAAdmin, "create_order", {
      customerId: `MISSING-CUSTOMER-${runId}`,
      orderDate: "2026-01-20",
      items: [{ productSku: aProductSku, quantity: 1 }]
    });
    const missingProduct = await callTool(tenantAAdmin, "create_order", {
      customerId: aCustomerId,
      orderDate: "2026-01-20",
      items: [{ productSku: `MISSING-SKU-${runId}`, quantity: 1 }]
    });
    for (const response of [
      foreignCustomer,
      foreignProduct,
      missingCustomer,
      missingProduct
    ]) {
      expect(response.result?.isError).toBe(true);
      expectNoBData(response, "create_order refused reference");
    }
    const messages = [
      foreignCustomer,
      foreignProduct,
      missingCustomer,
      missingProduct
    ].map((response) => textOf(response));
    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).toBe(
      "Customer or product not found in your company. Check the customerId and productSku values and try again."
    );

    expect(
      getFakeTable(sharedUrl, "orders").filter((row) => row.org_id === orgA)
    ).toHaveLength(2);
    expect(
      getFakeTable(sharedUrl, "orders").filter((row) => row.org_id === orgB)
    ).toHaveLength(2);

    const created = await callTool(tenantAAdmin, "create_order", {
      customerId: aCustomerId,
      orderDate: "2026-01-20",
      items: [{ productSku: aProductSku, quantity: 3 }]
    });
    expect(created.result?.isError).toBeUndefined();
    expectNoBData(created, "create_order success");
    const structured = created.result?.structuredContent as {
      orderId: string;
      total: number;
    };
    expect(structured.total).toBe(30);
    const aOrders = getFakeTable(sharedUrl, "orders").filter(
      (row) => row.org_id === orgA
    );
    expect(aOrders).toHaveLength(3);
    expect(aOrders.some((row) => row.order_id === structured.orderId)).toBe(true);
    expect(
      getFakeTable(sharedUrl, "orders").filter((row) => row.org_id === orgB)
    ).toHaveLength(2);
    expect(
      getFakeTable(enterpriseUrl, "orders").filter((row) => row.org_id === orgB)
    ).toHaveLength(2);

    const extraOrgInput = await callTool(tenantAAdmin, "create_order", {
      customerId: aCustomerId,
      orderDate: "2026-01-20",
      items: [{ productSku: aProductSku, quantity: 1 }],
      org_id: orgB
    });
    expect(extraOrgInput.result?.isError).toBe(true);
    expect(textOf(extraOrgInput)).toContain("Input validation error");
    expectNoBData(extraOrgInput, "create_order extra org_id");
  });

  it("keeps settings cache and company settings rows isolated by tenant", async () => {
    expect(tenantKey(tenantAAdmin, "settings")).toBe(aSettingsKey);
    expect(tenantKey(tenantBAdmin, "settings")).toBe(bSettingsKey);

    // The B cache entry is readable only through B's tenant context.
    await expect(readSettingsCache(env.SETTINGS_KV, tenantAAdmin)).resolves.toBeUndefined();
    await expect(readSettingsCache(env.SETTINGS_KV, tenantBAdmin)).resolves.toEqual(
      bSettings
    );

    const getA = await callTool(tenantAAdmin, "get_company_settings", {});
    expect(getA.result?.isError).toBeUndefined();
    expect(getA.result?.structuredContent).toEqual(aSettings);
    expectNoBData(getA, "get_company_settings A");
    expect(await env.SETTINGS_KV.get(bSettingsKey)).toBe(JSON.stringify(bSettings));
    const aCached = await env.SETTINGS_KV.get(aSettingsKey);
    expect(JSON.parse(aCached!)).toEqual(aSettings);

    const guessedKeyInput = await callTool(tenantAAdmin, "get_company_settings", {
      key: bSettingsKey
    });
    expect(guessedKeyInput.result?.isError).toBe(true);
    expect(textOf(guessedKeyInput)).toContain("Input validation error");
    expectNoBData(guessedKeyInput, "get_company_settings guessed key");

    const updated = await callTool(tenantAAdmin, "update_company_settings", {
      currency: "GBP",
      salesThreshold: 500
    });
    expect(updated.result?.isError).toBeUndefined();
    expectNoBData(updated, "update_company_settings A");
    expect(updated.result?.structuredContent).toEqual({
      currency: "GBP",
      fiscalYearStartMonth: 1,
      salesThreshold: 500
    });
    expect(await env.SETTINGS_KV.get(aSettingsKey)).toBeNull();
    expect(await env.SETTINGS_KV.get(bSettingsKey)).toBe(JSON.stringify(bSettings));

    const aRow = getFakeTable(sharedUrl, "company_settings").find(
      (row) => row.org_id === orgA
    );
    const bRow = getFakeTable(sharedUrl, "company_settings").find(
      (row) => row.org_id === orgB
    );
    expect(aRow).toMatchObject({ currency: "GBP", sales_threshold: 500 });
    expect(bRow).toMatchObject({
      currency: bSettings.currency,
      fiscal_year_start_month: bSettings.fiscalYearStartMonth
    });

    const memberUpdate = await callTool(tenantAMember, "update_company_settings", {
      currency: "CAD"
    });
    expect(memberUpdate.result?.isError).toBe(true);
    expect(textOf(memberUpdate)).toContain("403 Forbidden");
  });

  it("isolates member and company tools and refuses cross-company admin actions", async () => {
    const members = await callTool(tenantAAdmin, "list_company_members", {});
    expect(members.result?.isError).toBeUndefined();
    expectNoBData(members, "list_company_members A");
    expect(
      (members.result?.structuredContent as { members: Array<{ userId: string }> })
        .members.map((member) => member.userId)
        .sort()
    ).toEqual([userAAdmin, userAMember].sort());

    const companies = await callTool(tenantAAdmin, "list_my_companies", {});
    expect(companies.result?.isError).toBeUndefined();
    expectNoBData(companies, "list_my_companies A");
    expect(companies.result?.structuredContent).toEqual({
      currentCompanyId: orgA,
      companies: [{ id: orgA, name: orgAName, role: "admin", current: true }],
      guidance: expect.stringContaining("reconnect")
    });

    const invite = await callTool(tenantAAdmin, "invite_member", {
      email: `invitee-${runId}@example.test`,
      role: "member"
    });
    expect(invite.result?.isError).toBeUndefined();
    expectNoBData(invite, "invite_member A");
    const invitationId = (
      invite.result?.structuredContent as { invitationId: string }
    ).invitationId;
    const invitation = await env.AUTH_DB.prepare(
      `SELECT organizationId, email FROM invitation WHERE id = ?`
    )
      .bind(invitationId)
      .first<{ organizationId: string; email: string }>();
    expect(invitation).toMatchObject({
      organizationId: orgA,
      email: `invitee-${runId}@example.test`
    });

    const removeForeign = await callTool(tenantAAdmin, "remove_member", {
      email: bMemberEmail
    });
    expect(removeForeign.result?.isError).toBe(true);
    expectNoBData(removeForeign, "remove_member foreign target");
    expect(textOf(removeForeign)).toContain(
      "No member with that email address was found in this company."
    );
    const bStillThere = await env.AUTH_DB.prepare(
      `SELECT role FROM member WHERE organizationId = ? AND userId = ?`
    )
      .bind(orgB, userBMember)
      .first<{ role: string }>();
    expect(bStillThere).toEqual({ role: "member" });

    for (const name of ["list_company_members", "invite_member", "remove_member"]) {
      const refused = await callTool(
        tenantAMember,
        name,
        name === "list_company_members"
          ? {}
          : name === "invite_member"
            ? { email: `member-call-${runId}@example.test`, role: "member" }
            : { email: aAdminEmail }
      );
      expect(refused.result?.isError, name).toBe(true);
      expect(textOf(refused), name).toContain("403 Forbidden");
    }
  });

  it("does not expose resources, prompts or note tools for another company's URIs", async () => {
    for (const method of ["resources/list", "prompts/list"]) {
      const response = await callMcp(tenantAAdmin, method);
      expect(response.status, method).toBe(404);
      expect(response.body.error?.code, method).toBe(-32601);
      expectNoBData(response, method);
    }

    const uris = [
      `stockroom://companies/${orgB}/orders/${bOrder1}`,
      `stockroom://companies/${orgB}/settings`,
      `org:${orgB}:settings`,
      `notes://${orgB}/note-${runId}`
    ];
    for (const uri of uris) {
      const response = await callMcp(tenantAAdmin, "resources/read", { uri });
      expect(response.status, uri).toBe(404);
      expect(response.body.error?.message, uri).toBe("Method not found");
      expectNoBData(response, `resources/read ${uri}`);
    }

    const prompt = await callMcp(tenantAAdmin, "prompts/get", {
      name: `company-${orgB}-summary`,
      arguments: { orgId: orgB, orderId: bOrder1 }
    });
    expect(prompt.status).toBe(404);
    expect(prompt.body.error?.message).toBe("Method not found");
    expectNoBData(prompt, "prompts/get B arguments");

    const tools = await callMcp(tenantAAdmin, "tools/list");
    expect(tools.status).toBe(200);
    expectNoBData(tools, "tools/list A");
    const toolNames = (tools.body.result?.tools ?? []).map((tool) => tool.name);
    for (const forbidden of [
      "switch_company",
      "set_company",
      "select_company",
      "read_note",
      "list_notes",
      "get_note"
    ]) {
      expect(toolNames, forbidden).not.toContain(forbidden);
    }
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "list_orders",
        "answer_business_question",
        "compare_designs",
        "get_sales_summary",
        "create_order",
        "get_company_settings",
        "update_company_settings",
        "list_company_members",
        "list_my_companies",
        "invite_member",
        "remove_member",
        "describe_schema",
        "check_database_connection"
      ])
    );
  });
});

describe("row-level security and query boundaries", () => {
  it("blocks cross-tenant reads when the WHERE tenant clause is removed and refuses cross-tenant writes", async () => {
    const unfiltered = await forTenant(
      sharedUrl,
      { orgId: orgA },
      async (client) =>
        (
          await client.query<{ org_id: string; order_id: string }>(
            `SELECT org_id, order_id
             FROM public.orders`
          )
        ).rows
    );
    expect(unfiltered.length).toBe(2);
    expectOnlyOrgRows(unfiltered, orgA, "RLS unfiltered orders query");
    expect(unfiltered.map((row) => row.order_id).sort()).toEqual(
      [aOrder1, aOrder2].sort()
    );

    const guessed = await forTenant(
      sharedUrl,
      { orgId: orgA },
      async (client) =>
        (
          await client.query<{ org_id: string; order_id: string }>(
            `SELECT org_id, order_id
             FROM public.orders
             WHERE order_id = $1`,
            [bOrder1]
          )
        ).rows
    );
    expect(guessed).toEqual([]);

    const customerQuery = await forTenant(
      sharedUrl,
      { orgId: orgA },
      async (client) =>
        (
          await client.query<{ org_id: string; customer_id: string }>(
            `SELECT org_id, customer_id
             FROM public.customers
             WHERE customer_id = $1`,
            [bCustomerId]
          )
        ).rows
    );
    expect(customerQuery).toEqual([]);

    await expect(
      forTenant(sharedUrl, { orgId: orgA }, async (client) => {
        await client.query(
          `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
           VALUES ($1, $2, $3::date, $4)`,
          [orgB, `FORBIDDEN-${runId}`, "2026-01-20", bCustomerId]
        );
      })
    ).rejects.toMatchObject({ code: "42501" });
    expect(
      getFakeTable(sharedUrl, "orders").some((row) =>
        String(row.order_id).startsWith("FORBIDDEN-")
      )
    ).toBe(false);
  });

  it("fails closed without a tenant transaction and proves a planted bypassed context is caught", async () => {
    const throughTenant = await forTenant(
      sharedUrl,
      { orgId: orgA },
      async (client) =>
        (
          await client.query<{ org_id: string; order_id: string }>(
            `SELECT org_id, order_id
             FROM public.orders
             WHERE order_id = $1`,
            [aOrder1]
          )
        ).rows
    );
    expect(() =>
      assertActiveCompanyOrder(throughTenant, aOrder1, orgA)
    ).not.toThrow();

    const client = new FakeClient({ connectionString: sharedUrl });
    await client.connect();
    try {
      const withoutContext = (
        await client.query<{ org_id: string; order_id: string }>(
          `SELECT org_id, order_id
           FROM public.orders
           WHERE order_id = $1`,
          [aOrder1]
        )
      ).rows;
      expect(withoutContext).toEqual([]);
      // A planted tool that skips forTenant (the tenant context bypass) is
      // caught by the same positive assertion the suite uses for company data.
      expect(() =>
        assertActiveCompanyOrder(withoutContext, aOrder1, orgA)
      ).toThrow(/did not return exactly its own order/);
    } finally {
      await client.end();
    }
  });

  it("detects a planted BYPASSRLS role while the normal connector connection does not leak", async () => {
    const normal = await forTenant(
      sharedUrl,
      { orgId: orgA },
      async (client) =>
        (
          await client.query<{ org_id: string; order_id: string }>(
            `SELECT org_id, order_id
             FROM public.orders`
          )
        ).rows
    );
    expect(() =>
      expectOnlyOrgRows(normal, orgA, "connector role")
    ).not.toThrow();
    expectOnlyOrgRows(normal, orgA, "connector role");

    const bypassClient = new FakeClient({
      connectionString: sharedUrl,
      bypassRls: true
    });
    await bypassClient.connect();
    await bypassClient.query("BEGIN");
    try {
      await bypassClient.query("SELECT set_config('app.tenant_id', $1, true)", [
        orgA
      ]);
      const leaked = (
        await bypassClient.query<{ org_id: string; order_id: string }>(
          `SELECT org_id, order_id
           FROM public.orders
           WHERE order_id = $1`,
          [bOrder1]
        )
      ).rows;
      expect(leaked).toHaveLength(1);
      expect(leaked[0]?.org_id).toBe(orgB);
      expect(() =>
        expectOnlyOrgRows(leaked, orgA, "planted BYPASSRLS role")
      ).toThrow(/leaked 1 row/);
    } finally {
      await bypassClient.query("ROLLBACK");
      await bypassClient.end();
    }

    clearFakeObservations();
    await callTool(tenantAAdmin, "list_orders", { limit: 1 });
    expect(
      getFakeSqlLog().every((entry) => entry.bypassRls === false)
    ).toBe(true);
  });

  it("catches planted missing-filter query bugs with the shared static rules", () => {
    expect(() => assertTenantQueries(salesToolsSource)).not.toThrow();
    expect(() => assertCompanySettingsQueryRules(companySettingsSource)).not.toThrow();

    const missingListFilter = salesToolsSource.replace(
      'const conditions = ["o.org_id = $1"]',
      "const conditions: string[] = []"
    );
    expect(missingListFilter).not.toBe(salesToolsSource);
    expect(() => assertTenantQueries(missingListFilter)).toThrow(
      /mandatory tenant filter/
    );

    const missingFixedFilter = salesToolsSource.replace(
      "WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date",
      "WHERE o.order_date BETWEEN $2::date AND $3::date"
    );
    expect(missingFixedFilter).not.toBe(salesToolsSource);
    expect(() => assertTenantQueries(missingFixedFilter)).toThrow(
      /missing its tenant parameter filter/
    );

    const missingSettingsFilter = companySettingsSource.replace(
      "WHERE org_id = $1",
      "WHERE true"
    );
    expect(missingSettingsFilter).not.toBe(companySettingsSource);
    expect(() =>
      assertCompanySettingsQueryRules(missingSettingsFilter)
    ).toThrow(/must filter by org_id = \$1/);
  });
});

describe("pagination cursor binding", () => {
  it("refuses a cursor replayed by another user, another company or a tampered payload", async () => {
    const firstPage = await callTool(tenantAAdmin, "list_orders", { limit: 1 });
    expect(firstPage.result?.isError).toBeUndefined();
    expectNoBData(firstPage, "list_orders first page");
    const firstStructured = firstPage.result?.structuredContent as {
      orders: Array<{ orderId: string }>;
      nextCursor: string | null;
    };
    expect(firstStructured.orders.map((order) => order.orderId)).toEqual([
      aOrder2
    ]);
    const cursor = firstStructured.nextCursor;
    expect(cursor).toBeTruthy();
    expect(cursor!.split(".")).toHaveLength(2);

    const sameTenantNextPage = await callTool(tenantAAdmin, "list_orders", {
      limit: 1,
      cursor: cursor!
    });
    expect(sameTenantNextPage.result?.isError).toBeUndefined();
    expect(
      (
        sameTenantNextPage.result?.structuredContent as {
          orders: Array<{ orderId: string }>;
          nextCursor: string | null;
        }
      ).orders.map((order) => order.orderId)
    ).toEqual([aOrder1]);
    expect(
      (
        sameTenantNextPage.result?.structuredContent as {
          nextCursor: string | null;
        }
      ).nextCursor
    ).toBeNull();

    for (const [label, replayTenant] of [
      ["same company, different user", tenantAMember],
      ["different company", tenantBAdmin]
    ] as const) {
      clearFakeObservations();
      const replay = await callTool(replayTenant, "list_orders", {
        limit: 1,
        cursor: cursor!
      });
      expect(replay.result?.isError, label).toBe(true);
      expect(textOf(replay), label).toContain("cursor is invalid");
      expect(getFakeSqlLog(), `${label} queried the database`).toEqual([]);
      expect(getFakeConnectionLog(), `${label} connected to the database`).toEqual([]);
      expectNoBData(replay, `cursor replay ${label}`);
    }

    const legacyPayload = btoa(
      encodeURIComponent(
        JSON.stringify({ orderDate: "2026-01-11", orderId: aOrder2 })
      )
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    const legacy = await callTool(tenantAAdmin, "list_orders", {
      cursor: legacyPayload
    });
    expect(legacy.result?.isError).toBe(true);
    expect(textOf(legacy)).toContain("cursor is invalid");

    const [payload, signature] = cursor!.split(".");
    const tamperedPayload = `${payload}.${signature.slice(0, -1)}x`;
    const tampered = await callTool(tenantAAdmin, "list_orders", {
      cursor: tamperedPayload
    });
    expect(tampered.result?.isError).toBe(true);
    expect(textOf(tampered)).toContain("cursor is invalid");

    const bPage = await callTool(tenantBAdmin, "list_orders", { limit: 1 });
    const bCursor = (
      bPage.result?.structuredContent as { nextCursor: string | null }
    ).nextCursor;
    expect(bCursor).toBeTruthy();
    const bNext = await callTool(tenantBAdmin, "list_orders", {
      limit: 1,
      cursor: bCursor!
    });
    expect(bNext.result?.isError).toBeUndefined();
    const crossCompany = await callTool(tenantAAdmin, "list_orders", {
      limit: 1,
      cursor: bCursor!
    });
    expect(crossCompany.result?.isError).toBe(true);
    expect(textOf(crossCompany)).toContain("cursor is invalid");
  });
});

describe("company switching, removal and demotion", () => {
  it("refuses switching to a company the signed-in user does not belong to", async () => {
    expect(
      await resolveTenantContext(env.AUTH_DB, { sub: userAAdmin, orgId: orgB })
    ).toEqual({ ok: false, failure: "not_a_member" });
    const tierResolver = (orgId: string) =>
      resolveTenantTier(env.AUTH_DB, orgId);
    expect(
      await resolveTenantContext(
        env.AUTH_DB,
        { sub: userBMember, orgId: orgA },
        tierResolver
      )
    ).toEqual({ ok: false, failure: "not_a_member" });
    expect(
      await resolveTenantContext(
        env.AUTH_DB,
        { sub: userAAdmin, orgId: orgA },
        tierResolver
      )
    ).toMatchObject({ ok: true, tenant: { orgId: orgA, tier: "shared" } });
    expect(
      await resolveTenantContext(
        env.AUTH_DB,
        { sub: userBMember, orgId: orgB },
        tierResolver
      )
    ).toMatchObject({
      ok: true,
      tenant: { orgId: orgB, role: "member", tier: "enterprise" }
    });

    const tools = await callMcp(tenantAAdmin, "tools/list");
    expect(
      (tools.body.result?.tools ?? []).some((tool) =>
        /switch|select_company|set_company/.test(tool.name)
      )
    ).toBe(false);

    const forgedInput = await callTool(tenantAAdmin, "list_orders", {
      orgId: orgB,
      org_id: orgB
    });
    expect(forgedInput.result?.isError).toBe(true);
    expect(textOf(forgedInput)).toContain("Input validation error");
    expectNoBData(forgedInput, "forged company input");
  });

  it("blocks old claims after removal and refuses admin tools after demotion", async () => {
    const removalOrg = `cross-removal-${runId}`;
    const removalAdmin = `cross-removal-admin-${runId}`;
    const removalTarget = `cross-removal-target-${runId}`;
    const removalTargetEmail = `cross-removal-target-${runId}@example.test`;
    await insertUserAndMembership({
      userId: removalAdmin,
      email: `cross-removal-admin-${runId}@example.test`,
      name: "Removal Admin",
      orgId: removalOrg,
      orgName: `Removal Company ${runId}`,
      role: "admin"
    });
    await insertUserAndMembership({
      userId: removalTarget,
      email: removalTargetEmail,
      name: "Removal Target",
      orgId: removalOrg,
      role: "member"
    });

    const targetClaims = { sub: removalTarget, orgId: removalOrg };
    expect(await resolveTenantContext(env.AUTH_DB, targetClaims)).toMatchObject({
      ok: true,
      tenant: { orgId: removalOrg, role: "member" }
    });

    const removal = await callTool(
      Object.freeze({
        orgId: removalOrg,
        userId: removalAdmin,
        role: "admin",
        tier: "shared"
      }),
      "remove_member",
      { email: removalTargetEmail }
    );
    expect(removal.result?.isError).toBeUndefined();
    expect(await resolveTenantContext(env.AUTH_DB, targetClaims)).toEqual({
      ok: false,
      failure: "not_a_member"
    });

    const demotionOrg = `cross-demotion-${runId}`;
    const demotedAdmin = `cross-demotion-admin-${runId}`;
    await insertUserAndMembership({
      userId: demotedAdmin,
      email: `cross-demotion-admin-${runId}@example.test`,
      name: "Demoted Admin",
      orgId: demotionOrg,
      orgName: `Demotion Company ${runId}`,
      role: "admin"
    });
    const demotionClaims = { sub: demotedAdmin, orgId: demotionOrg };
    const asAdmin = await resolveTenantContext(env.AUTH_DB, demotionClaims);
    expect(asAdmin).toMatchObject({ ok: true, tenant: { role: "admin" } });
    if (!asAdmin.ok) return;
    expect(
      (
        await callTool(asAdmin.tenant, "list_company_members", {})
      ).result?.isError
    ).toBeUndefined();

    await env.AUTH_DB.prepare(
      `UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?`
    )
      .bind(demotionOrg, demotedAdmin)
      .run();
    const asMember = await resolveTenantContext(env.AUTH_DB, demotionClaims);
    expect(asMember).toMatchObject({ ok: true, tenant: { role: "member" } });
    if (!asMember.ok) return;

    for (const [name, args] of [
      ["list_company_members", {}],
      ["update_company_settings", { currency: "GBP" }],
      ["invite_member", { email: `demoted-invite-${runId}@example.test`, role: "member" }],
      ["remove_member", { email: `cross-demotion-admin-${runId}@example.test` }]
    ] as const) {
      const refused = await callTool(asMember.tenant, name, args);
      expect(refused.result?.isError, name).toBe(true);
      expect(textOf(refused), name).toContain("403 Forbidden");
    }
  });
});
