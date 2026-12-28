import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { Client } from "pg";
import { registerSalesTools } from "../src/sales-tools.ts";
import { forTenant, withPostgresClient } from "../src/postgres.ts";
import type { TenantContext } from "../src/tenant.ts";
import { createTenantDatabaseForConnection } from "../src/tenant-router.ts";

const ownerUrl = process.env.TEST_OWNER_DATABASE_URL;
const connectorUrl = process.env.TEST_DATABASE_URL;
const productionUrl = process.env.PRODUCTION_DATABASE_URL;

if (!ownerUrl || !connectorUrl || !productionUrl) {
  throw new Error(
    "Set TEST_OWNER_DATABASE_URL and TEST_DATABASE_URL for the isolated dev branch, and PRODUCTION_DATABASE_URL for the production branch safety check."
  );
}

function databaseTarget(value: string): string {
  const url = new URL(value);
  return `${url.hostname}${url.pathname}`;
}

if (databaseTarget(ownerUrl) !== databaseTarget(connectorUrl)) {
  throw new Error("The test owner and connector URLs must point to the same test database.");
}
if (databaseTarget(ownerUrl) === databaseTarget(productionUrl)) {
  throw new Error("Tenant isolation tests refuse to write to the production database.");
}

const connectorRole = "learn_mcp_connector";
const orgA = `step07-rls-a-${crypto.randomUUID()}`;
const orgB = `step07-rls-b-${crypto.randomUUID()}`;
const orderDate = new Date().toISOString().slice(0, 10);
const tableNames = [
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
  "public.company_settings",
  "staging.flat_sales",
  "staging.sales_1nf",
  "staging.orders_2nf",
  "staging.products_2nf",
  "staging.order_items_2nf"
];
// describe_schema returns the five sales tables plus company_settings and the
// five staging tables; the isolation matrix also covers every business table.
const describedTableCount = 11;

async function seedMatrixCompany(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    "INSERT INTO public.categories (org_id, category_id, category_name) VALUES ($1, $2, $3)",
    [orgId, "matrix-category", "Matrix category"]
  );
  await client.query(
    `INSERT INTO public.customers
       (org_id, customer_id, customer_name, customer_email, customer_city)
     VALUES ($1, $2, $3, $4, $5)`,
    [orgId, "matrix-customer", "Matrix customer", `${orgId}@example.test`, "Test city"]
  );
  await client.query(
    `INSERT INTO public.products
       (org_id, product_sku, product_name, category_id, catalog_price)
     VALUES ($1, $2, $3, $4, 10.00)`,
    [orgId, "matrix-product", "Matrix product", "matrix-category"]
  );
  await client.query(
    `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
     VALUES ($1, $2, $3::date, $4)`,
    [orgId, "matrix-order", orderDate, "matrix-customer"]
  );
  await client.query(
    `INSERT INTO public.order_items
       (org_id, order_id, product_sku, quantity, unit_price)
     VALUES ($1, $2, $3, 1, 10.00)`,
    [orgId, "matrix-order", "matrix-product"]
  );
  await client.query(
    `INSERT INTO public.company_settings
       (org_id, currency, fiscal_year_start_month, sales_threshold)
     VALUES ($1, 'USD', 1, 10.00)`,
    [orgId]
  );

  const flat = await client.query<{ flat_sales_id: number }>(
    `INSERT INTO staging.flat_sales (
       org_id, order_ref, order_date, customer_ref, customer_name,
       customer_email, customer_city, product_sku, product_name,
       product_category, unit_price, quantity
     )
     VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, 10.00, 1)
     RETURNING flat_sales_id`,
    [
      orgId,
      "matrix-order",
      orderDate,
      "matrix-customer",
      "Matrix customer",
      `${orgId}@example.test`,
      "Test city",
      "matrix-product",
      "Matrix product",
      "Matrix category"
    ]
  );
  const flatSalesId = flat.rows[0]?.flat_sales_id;
  if (flatSalesId === undefined) {
    throw new Error("Test fixture did not receive a flat-sales identity.");
  }
  await client.query(
    `INSERT INTO staging.sales_1nf (
       org_id, source_flat_sales_id, line_position, order_ref, order_date,
       customer_ref, customer_name, customer_email, customer_city,
       product_sku, product_name, product_category, unit_price, quantity
     )
     VALUES ($1, $2, 1, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, 10.00, 1)`,
    [
      orgId,
      flatSalesId,
      "matrix-order",
      orderDate,
      "matrix-customer",
      "Matrix customer",
      `${orgId}@example.test`,
      "Test city",
      "matrix-product",
      "Matrix product",
      "Matrix category"
    ]
  );
  await client.query(
    `INSERT INTO staging.orders_2nf
       (org_id, order_id, order_date, customer_ref, customer_name, customer_email, customer_city)
     VALUES ($1, $2, $3::date, $4, $5, $6, $7)`,
    [
      orgId,
      "matrix-order",
      orderDate,
      "matrix-customer",
      "Matrix customer",
      `${orgId}@example.test`,
      "Test city"
    ]
  );
  await client.query(
    `INSERT INTO staging.products_2nf
       (org_id, product_sku, product_name, category_id, category_name, catalog_price)
     VALUES ($1, $2, $3, $4, $5, 10.00)`,
    [orgId, "matrix-product", "Matrix product", "matrix-category", "Matrix category"]
  );
  await client.query(
    `INSERT INTO staging.order_items_2nf
       (org_id, order_id, product_sku, quantity, unit_price)
     VALUES ($1, $2, $3, 1, 10.00)`,
    [orgId, "matrix-order", "matrix-product"]
  );
}

async function cleanupMatrixCompany(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query("DELETE FROM staging.order_items_2nf WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM staging.sales_1nf WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM staging.orders_2nf WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM staging.products_2nf WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM public.order_items WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM public.orders WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM public.products WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM public.customers WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM public.categories WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM public.company_settings WHERE org_id = $1", [orgId]);
}

type ToolResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  };
};

async function callTool(
  handler: ReturnType<typeof createMcpHandler>,
  name: string,
  args: Record<string, unknown>
): Promise<ToolResponse> {
  const response = await handler.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": name
      },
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

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`MCP tool request returned HTTP ${response.status}.`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  const jsonText = contentType.includes("text/event-stream")
    ? responseText
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"))
        ?.slice("data:".length)
        .trim()
    : responseText;
  if (!jsonText) {
    throw new Error(`MCP tool "${name}" returned no JSON-RPC result.`);
  }
  return JSON.parse(jsonText) as ToolResponse;
}

function assertActiveCompanyMatrixRows(
  rows: Array<{ org_id: string; order_id: string }>,
  context: string
): void {
  if (
    rows.length !== 1 ||
    rows[0]?.org_id !== orgA ||
    rows[0]?.order_id !== "matrix-order"
  ) {
    throw new Error(`The matrix failed: ${context} did not return only the active company's order.`);
  }
}

async function expectCrossTenantWriteDenied(): Promise<void> {
  let writeError: unknown;
  try {
    await withPostgresClient(connectorUrl, async (client) => {
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
        await client.query(
          `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
           VALUES ($1, $2, $3::date, $4)`,
          [orgB, `forbidden-${crypto.randomUUID()}`, orderDate, "foreign-only-customer"]
        );
      } finally {
        await client.query("ROLLBACK");
      }
    });
  } catch (error) {
    writeError = error;
  }

  if (writeError === undefined) {
    throw new Error("The connector inserted an order for another company.");
  }
  if (
    typeof writeError !== "object" ||
    writeError === null ||
    !("code" in writeError) ||
    writeError.code !== "42501"
  ) {
    throw new Error("The cross-company write failed for a reason other than the RLS policy.");
  }
}

async function proveMatrixCatchesToolQueryOutsideForTenant(): Promise<void> {
  const brokenToolRows = await withPostgresClient(connectorUrl, (client) =>
    client.query<{ org_id: string; order_id: string }>(
      `SELECT org_id, order_id
       FROM public.orders
       WHERE org_id = $1 AND order_id = 'matrix-order'`,
      [orgA]
    )
  );

  let matrixCaughtBug = false;
  try {
    assertActiveCompanyMatrixRows(
      brokenToolRows.rows,
      "a tool query run outside forTenant"
    );
  } catch {
    matrixCaughtBug = true;
  }
  if (!matrixCaughtBug) {
    throw new Error("The matrix did not detect a tool query run outside forTenant.");
  }
}

async function showRlsCanHideAMissingQueryFilter(): Promise<void> {
  const missingFilter = await forTenant(
    connectorUrl,
    { orgId: orgA },
    (client) =>
      client.query<{ org_id: string; order_id: string }>(
        `SELECT org_id, order_id
         FROM public.orders
         WHERE order_id = $1`,
        ["matrix-order"]
      )
  );
  const explicitFilter = await forTenant(
    connectorUrl,
    { orgId: orgA },
    (client) =>
      client.query<{ org_id: string; order_id: string }>(
        `SELECT org_id, order_id
         FROM public.orders
         WHERE org_id = $1 AND order_id = $2`,
        [orgA, "matrix-order"]
      )
  );

  // Both queries satisfy the matrix check because RLS adds the tenant filter.
  // The query check, not the matrix, has to catch a missing WHERE org_id.
  assertActiveCompanyMatrixRows(
    missingFilter.rows,
    "a query missing its org_id filter"
  );
  assertActiveCompanyMatrixRows(
    explicitFilter.rows,
    "a query with its org_id filter"
  );
  if (JSON.stringify(missingFilter.rows) !== JSON.stringify(explicitFilter.rows)) {
    throw new Error("The test did not demonstrate how RLS can hide a missing query filter.");
  }
}

async function proveMatrixCatchesBadWithCheck(): Promise<void> {
  await withPostgresClient(ownerUrl, async (client) => {
    const result = await client.query<{
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = 'orders'
         AND policyname = 'tenant_isolation'`
    );
    const normalize = (expression: string | null) =>
      (expression ?? "")
        .replace(/\s+/g, "")
        .replace(/::text/g, "")
        .replace(/[()]/g, "")
        .toLowerCase();
    const expected = normalize("org_id=current_setting('app.tenant_id',true)");
    if (
      result.rows.length !== 1 ||
      normalize(result.rows[0]?.qual ?? null) !== expected ||
      normalize(result.rows[0]?.with_check ?? null) !== expected
    ) {
      throw new Error("The test branch does not have the expected orders tenant policy.");
    }

    await client.query(
      `ALTER POLICY tenant_isolation ON public.orders
       USING (org_id = current_setting('app.tenant_id', true))
       WITH CHECK (true)`
    );
  });

  let caughtMessage: string | undefined;
  try {
    await expectCrossTenantWriteDenied();
  } catch (error) {
    caughtMessage = error instanceof Error ? error.message : String(error);
  } finally {
    await withPostgresClient(ownerUrl, (client) =>
      client.query(
        `ALTER POLICY tenant_isolation ON public.orders
         USING (org_id = current_setting('app.tenant_id', true))
         WITH CHECK (org_id = current_setting('app.tenant_id', true))`
      )
    );
  }

  if (caughtMessage !== "The connector inserted an order for another company.") {
    throw new Error("The data matrix did not detect the planted permissive WITH CHECK policy.");
  }
}

async function main(): Promise<void> {
  await withPostgresClient(ownerUrl, async (client) => {
    const discoveredTables = await client.query<{ qualified_name: string }>(
      `SELECT namespace.nspname || '.' || relation.relname AS qualified_name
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
       ORDER BY namespace.nspname, relation.relname`
    );
    const uncoveredTables = discoveredTables.rows
      .map((row) => row.qualified_name)
      .filter((tableName) => !tableNames.includes(tableName));
    if (uncoveredTables.length > 0) {
      throw new Error(
        `The data matrix does not cover every business table: ${uncoveredTables.join(", ")}.`
      );
    }

    await client.query("BEGIN");
    try {
      await seedMatrixCompany(client, orgA);
      await seedMatrixCompany(client, orgB);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgB]);
      await client.query(
        `INSERT INTO public.customers
           (org_id, customer_id, customer_name, customer_email, customer_city)
         VALUES ($1, $2, $3, $4, $5)`,
        [orgB, "foreign-only-customer", "Foreign-only customer", "foreign-only@example.test", "Test city"]
      );
      await client.query(
        `INSERT INTO public.products
           (org_id, product_sku, product_name, category_id, catalog_price)
         VALUES ($1, $2, $3, $4, 15.00)`,
        [orgB, "foreign-only-sku", "Foreign-only product", "matrix-category"]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });

  try {
    await withPostgresClient(connectorUrl, async (client) => {
      const currentRole = await client.query<{ current_user: string }>(
        "SELECT current_user"
      );
      if (currentRole.rows[0]?.current_user !== connectorRole) {
        throw new Error(`TEST_DATABASE_URL must connect as "${connectorRole}".`);
      }

      for (const table of tableNames) {
        const missingContext = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM ${table}`
        );
        if (Number(missingContext.rows[0]?.count) !== 0) {
          throw new Error(`RLS did not fail closed without tenant context on ${table}.`);
        }
      }

      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
        for (const table of tableNames) {
          const result = await client.query<{ org_id: string }>(
            `SELECT org_id FROM ${table} WHERE org_id = ANY($1::text[])`,
            [[orgA, orgB]]
          );
          if (result.rows.length === 0 || result.rows.some((row) => row.org_id !== orgA)) {
            throw new Error(`The cross-tenant matrix found an isolation failure in ${table}.`);
          }
        }

        const unfiltered = await client.query<{ org_id: string }>(
          "SELECT org_id FROM public.orders"
        );
        if (unfiltered.rows.length === 0 || unfiltered.rows.some((row) => row.org_id !== orgA)) {
          throw new Error("RLS did not contain an unfiltered query to the active company.");
        }
      } finally {
        await client.query("ROLLBACK");
      }
    });

    await expectCrossTenantWriteDenied();
    await proveMatrixCatchesToolQueryOutsideForTenant();
    await showRlsCanHideAMissingQueryFilter();
    await proveMatrixCatchesBadWithCheck();

    const matrixTenant: TenantContext = Object.freeze({
      orgId: orgA,
      userId: "matrix-user-a",
      role: "member",
      tier: "shared"
    });
    const handler = createMcpHandler(
      () => {
        const server = new McpServer({
          name: "learn-mcp-step-07-isolation-test",
          version: "0.1.0"
        });
        registerSalesTools(
          server,
          matrixTenant,
          createTenantDatabaseForConnection(connectorUrl, matrixTenant),
          process.env.BETTER_AUTH_SECRET ?? "tenant-isolation-check-cursor-secret"
        );
        return server;
      },
      { legacy: "reject" }
    );

    try {
      const dates = { startDate: orderDate, endDate: orderDate };
      const schema = await callTool(handler, "describe_schema", {});
      if (schema.result?.isError) throw new Error("describe_schema failed its matrix check.");
      const schemaContent = schema.result?.structuredContent as
        | { tables?: unknown[] }
        | undefined;
      if (schemaContent?.tables?.length !== describedTableCount) {
        throw new Error("describe_schema did not return all eleven expected tables.");
      }

      const answer = await callTool(handler, "answer_business_question", {
        question: "monthly_revenue",
        ...dates
      });
      if (answer.result?.isError) throw new Error("answer_business_question failed its matrix check.");
      const answerContent = answer.result?.structuredContent as
        | { results?: Array<{ value: number }> }
        | undefined;
      if (
        answerContent?.results?.length !== 1 ||
        answerContent.results[0]?.value !== 10
      ) {
        throw new Error("answer_business_question returned another company's sales in its result.");
      }

      const comparison = await callTool(handler, "compare_designs", {
        question: "monthly_revenue",
        ...dates
      });
      if (comparison.result?.isError) throw new Error("compare_designs failed its matrix check.");
      const comparisonContent = comparison.result?.structuredContent as
        | {
            anomalies?: {
              flatRows?: number;
              normalizedOrderItems?: number;
            };
          }
        | undefined;
      if (
        comparisonContent?.anomalies?.flatRows !== 1 ||
        comparisonContent.anomalies.normalizedOrderItems !== 1
      ) {
        throw new Error("compare_designs included another company's rows in its result.");
      }

      const summary = await callTool(handler, "get_sales_summary", {
        groupBy: "product",
        ...dates
      });
      if (summary.result?.isError) throw new Error("get_sales_summary failed its matrix check.");
      const summaryContent = summary.result?.structuredContent as
        | { results?: Array<{ revenue: number; orderCount: number }> }
        | undefined;
      if (
        summaryContent?.results?.length !== 1 ||
        summaryContent.results[0]?.revenue !== 10 ||
        summaryContent.results[0]?.orderCount !== 1
      ) {
        throw new Error("get_sales_summary included another company's rows in its result.");
      }

      const created = await callTool(handler, "create_order", {
        customerId: "matrix-customer",
        orderDate,
        items: [{ productSku: "matrix-product", quantity: 2 }]
      });
      if (created.result?.isError) throw new Error("create_order failed for the active company.");

      const listPage = await callTool(handler, "list_orders", { limit: 1 });
      const page = listPage.result?.structuredContent as
        | { orders?: Array<{ orderId: string }>; nextCursor?: string | null }
        | undefined;
      if (
        listPage.result?.isError ||
        page?.orders?.length !== 1 ||
        !page.nextCursor
      ) {
        throw new Error("list_orders did not return a bounded first page and cursor.");
      }
      const nextPage = await callTool(handler, "list_orders", {
        limit: 1,
        cursor: page.nextCursor
      });
      const nextPageContent = nextPage.result?.structuredContent as
        | { orders?: Array<{ orderId: string }>; nextCursor?: string | null }
        | undefined;
      if (
        nextPage.result?.isError ||
        nextPageContent?.orders?.length !== 1 ||
        nextPageContent.orders[0]?.orderId === page.orders[0]?.orderId
      ) {
        throw new Error("list_orders did not advance to a distinct next page.");
      }

      const foreignCustomer = await callTool(handler, "create_order", {
        customerId: "foreign-only-customer",
        orderDate,
        items: [{ productSku: "matrix-product", quantity: 1 }]
      });
      const foreignProduct = await callTool(handler, "create_order", {
        customerId: "matrix-customer",
        orderDate,
        items: [{ productSku: "foreign-only-sku", quantity: 1 }]
      });
      const missingCustomer = await callTool(handler, "create_order", {
        customerId: "missing-customer",
        orderDate,
        items: [{ productSku: "matrix-product", quantity: 1 }]
      });
      const missingProduct = await callTool(handler, "create_order", {
        customerId: "matrix-customer",
        orderDate,
        items: [{ productSku: "missing-sku", quantity: 1 }]
      });
      const notFoundResponses = [
        foreignCustomer,
        foreignProduct,
        missingCustomer,
        missingProduct
      ];
      const notFoundMessages = notFoundResponses.map(
        (response) => response.result?.content?.[0]?.text
      );
      if (
        notFoundResponses.some((response) => !response.result?.isError) ||
        notFoundMessages.some((message) => !message) ||
        new Set(notFoundMessages).size !== 1
      ) {
        throw new Error(
          "create_order accepted a foreign reference or gave different 'not found' messages."
        );
      }

      const foreignList = await callTool(handler, "list_orders", {
        customerId: "foreign-only-customer"
      });
      const missingList = await callTool(handler, "list_orders", {
        customerId: "missing-customer"
      });
      const foreignListContent = foreignList.result?.structuredContent as
        | { orders?: unknown[]; nextCursor?: string | null }
        | undefined;
      const missingListContent = missingList.result?.structuredContent as
        | { orders?: unknown[]; nextCursor?: string | null }
        | undefined;
      if (
        foreignList.result?.isError ||
        missingList.result?.isError ||
        foreignListContent?.orders?.length !== 0 ||
        missingListContent?.orders?.length !== 0 ||
        JSON.stringify(foreignList.result?.structuredContent) !==
          JSON.stringify(missingList.result?.structuredContent)
      ) {
        throw new Error(
          "list_orders returned different results for a foreign and a missing customer."
        );
      }
    } finally {
      await handler.close();
    }

    console.log(
      "Tenant isolation matrix passed for all business tables and sales tools; it caught the planted query outside forTenant and the planted permissive WITH CHECK. A missing org_id filter still passes the matrix, so the static query check covers it."
    );
  } finally {
    await withPostgresClient(ownerUrl, async (client) => {
      await client.query("BEGIN");
      try {
        await cleanupMatrixCompany(client, orgA);
        await cleanupMatrixCompany(client, orgB);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    });
  }
}

await main();
