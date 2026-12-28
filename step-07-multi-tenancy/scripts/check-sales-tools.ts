import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { registerSalesTools } from "../src/sales-tools.ts";
import type { TenantContext } from "../src/tenant.ts";
import { createTenantDatabaseForConnection } from "../src/tenant-router.ts";

type JsonRpcResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    tools?: Array<{ name: string }>;
  };
  error?: { message?: string };
};

type DescribedTable = {
  schema: string;
  name: string;
  keys: Array<{
    type: string;
    columns: string[];
    references?: { table: string; columns: string[] };
  }>;
};

const databaseUrl = process.env.TEST_DATABASE_URL;
const orgId = process.env.TEST_ORG_ID ?? "demo-stockroom";

if (!databaseUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL to an isolated PostgreSQL test database with the Step 07 migrations and demo data applied."
  );
}
if (process.env.DATABASE_URL) {
  const testTarget = new URL(databaseUrl);
  const applicationTarget = new URL(process.env.DATABASE_URL);
  if (
    testTarget.hostname === applicationTarget.hostname &&
    testTarget.pathname === applicationTarget.pathname
  ) {
    throw new Error("TEST_DATABASE_URL must point to a database separate from DATABASE_URL.");
  }
}

const tenant: TenantContext = Object.freeze({
  orgId,
  userId: "sales-tools-check-user",
  role: "member",
  tier: "shared"
});

const handler = createMcpHandler(
  () => {
    const server = new McpServer({
      name: "learn-mcp-step-07-db-test",
      version: "0.1.0"
    });
    registerSalesTools(
      server,
      tenant,
      createTenantDatabaseForConnection(databaseUrl, tenant),
      process.env.BETTER_AUTH_SECRET ?? "sales-tools-check-cursor-secret"
    );
    return server;
  },
  { legacy: "reject" }
);

async function callTool(name: string, args?: Record<string, unknown>): Promise<JsonRpcResponse> {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": args ? "tools/call" : "tools/list"
  });
  if (args) headers.set("Mcp-Name", name);

  const method = args ? "tools/call" : "tools/list";
  const params = args ? { name, arguments: args } : {};
  const response = await handler.fetch(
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
  if (!response.ok) {
    throw new Error(`MCP ${method} request failed with HTTP ${response.status}: ${responseText}`);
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
    throw new Error(`MCP ${method} response did not contain a JSON-RPC result.`);
  }
  return JSON.parse(jsonText) as JsonRpcResponse;
}

async function main(): Promise<void> {
  try {
    const listed = await callTool("sales");
    const names = listed.result?.tools?.map((tool) => tool.name) ?? [];
    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      if (!names.includes(name)) {
        throw new Error(`The database test server did not register ${name}.`);
      }
    }

    const schema = await callTool("describe_schema", {});
    const tableResult = schema.result?.structuredContent?.tables;
    if (!Array.isArray(tableResult) || tableResult.length !== 11) {
      throw new Error(
        "describe_schema did not return all six public and five staging tables."
      );
    }
    const tables = tableResult as DescribedTable[];
    const orderItems = tables.find(
      (table) => table.schema === "public" && table.name === "order_items"
    );
    const hasTenantScopedOrderKey = orderItems?.keys.some(
      (key) =>
        key.type === "FOREIGN KEY" &&
        key.columns.join(",") === "org_id,order_id" &&
        key.references?.table === "public.orders" &&
        key.references.columns.join(",") === "org_id,order_id"
    );
    if (!hasTenantScopedOrderKey) {
      throw new Error("describe_schema did not report the tenant-scoped order foreign key.");
    }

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
    ];
    for (const question of questions) {
      const result = await callTool("answer_business_question", {
        question,
        startDate: "2025-01-01",
        endDate: "2025-12-31",
        limit: 10
      });
      if (result.result?.isError) {
        throw new Error(
          `${question} failed: ${result.result.content?.[0]?.text ?? "unknown error"}`
        );
      }
    }

    const comparison = await callTool("compare_designs", {
      question: "monthly_revenue",
      startDate: "2025-01-01",
      endDate: "2025-12-31",
      limit: 10
    });
    if (comparison.result?.isError) {
      throw new Error(
        `compare_designs failed: ${comparison.result.content?.[0]?.text ?? "unknown error"}`
      );
    }
    const anomalies = comparison.result?.structuredContent?.anomalies as
      | Record<string, unknown>
      | undefined;
    if (
      !anomalies ||
      !["flatRows", "normalizedOrderItems", "multiProductCells", "customersWithConflictingDetails"]
        .every((key) => Number.isInteger(anomalies[key]))
    ) {
      throw new Error("compare_designs did not return all numeric anomaly counts.");
    }

    console.log(
      `Database-backed MCP checks passed for ${orgId}: schema, ${questions.length} fixed queries, and flat-versus-normalized comparison.`
    );
  } finally {
    await handler.close();
  }
}

await main();
