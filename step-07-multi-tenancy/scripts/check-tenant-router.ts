import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { registerSalesTools } from "../src/sales-tools.ts";
import { withPostgresClient } from "../src/postgres.ts";
import type { TenantContext } from "../src/tenant.ts";
import { createTenantDatabase } from "../src/tenant-router.ts";

type ToolResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  };
};

const ownerUrl = process.env.TEST_OWNER_DATABASE_URL;
const connectorUrl = process.env.TEST_DATABASE_URL;
const dedicatedOwnerUrl = process.env.TEST_DEDICATED_OWNER_DATABASE_URL;
const dedicatedConnectorUrl = process.env.TEST_DEDICATED_DATABASE_URL;

if (!ownerUrl || !connectorUrl || !dedicatedOwnerUrl || !dedicatedConnectorUrl) {
  throw new Error(
    "Set TEST_OWNER_DATABASE_URL, TEST_DATABASE_URL, TEST_DEDICATED_OWNER_DATABASE_URL and TEST_DEDICATED_DATABASE_URL before checking the tenant router."
  );
}

const connectorRole = "learn_mcp_connector";

function databaseTarget(value: string): string {
  const url = new URL(value);
  return `${url.hostname}${url.pathname}`;
}

if (databaseTarget(ownerUrl) !== databaseTarget(connectorUrl)) {
  throw new Error("The shared test owner and connector URLs must point to the same test database.");
}
if (databaseTarget(dedicatedOwnerUrl) !== databaseTarget(dedicatedConnectorUrl)) {
  throw new Error(
    "The dedicated test owner and connector URLs must point to the same test database."
  );
}
if (databaseTarget(ownerUrl) === databaseTarget(dedicatedOwnerUrl)) {
  throw new Error("The shared and dedicated test databases must be different databases.");
}

for (const productionValue of [
  process.env.PRODUCTION_DATABASE_URL,
  process.env.PRODUCTION_DEDICATED_DATABASE_URL
]) {
  if (
    productionValue &&
    [ownerUrl, dedicatedOwnerUrl].some(
      (testUrl) => databaseTarget(testUrl) === databaseTarget(productionValue)
    )
  ) {
    throw new Error("Tenant router checks refuse to write to a production database.");
  }
}

const sharedOrgId = `step07-router-shared-${crypto.randomUUID()}`;
const enterpriseOrgId = `step07-router-enterprise-${crypto.randomUUID()}`;
const orderDate = new Date().toISOString().slice(0, 10);

async function seedCompany(databaseUrl: string, orgId: string): Promise<void> {
  await withPostgresClient(databaseUrl, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      await client.query(
        `INSERT INTO public.customers
           (org_id, customer_id, customer_name, customer_email, customer_city)
         VALUES ($1, $2, $3, $4, $5)`,
        [orgId, "router-customer", "Router customer", `${orgId}@example.test`, "Test city"]
      );
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
         VALUES ($1, $2, $3::date, $4)`,
        [orgId, "router-order", orderDate, "router-customer"]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

async function cleanupCompany(databaseUrl: string, orgId: string): Promise<void> {
  await withPostgresClient(databaseUrl, async (client) => {
    await client.query("DELETE FROM public.orders WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.customers WHERE org_id = $1", [orgId]);
  });
}

async function orderCountForOrg(databaseUrl: string, orgId: string): Promise<number> {
  return withPostgresClient(databaseUrl, async (client) => {
    const result = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.orders WHERE org_id = $1",
      [orgId]
    );
    return result.rows[0]?.count ?? -1;
  });
}

async function assertConnectorRole(databaseUrl: string, label: string): Promise<void> {
  const currentRole = await withPostgresClient(databaseUrl, async (client) => {
    const result = await client.query<{ current_user: string }>("SELECT current_user");
    return result.rows[0]?.current_user;
  });
  if (currentRole !== connectorRole) {
    throw new Error(`${label} must connect as "${connectorRole}".`);
  }
}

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

function createRouterHandler(
  bindings: Parameters<typeof createTenantDatabase>[0],
  tenant: TenantContext
) {
  const database = createTenantDatabase(bindings, tenant);
  return createMcpHandler(
    () => {
      const server = new McpServer({
        name: "learn-mcp-step-07-router-test",
        version: "0.1.0"
      });
      registerSalesTools(
        server,
        tenant,
        database,
        process.env.BETTER_AUTH_SECRET ?? "tenant-router-check-cursor-secret"
      );
      return server;
    },
    { legacy: "reject" }
  );
}

async function assertOneOrderThroughRouter(
  bindings: Parameters<typeof createTenantDatabase>[0],
  tenant: TenantContext
): Promise<void> {
  const handler = createRouterHandler(bindings, tenant);
  try {
    const response = await callTool(handler, "answer_business_question", {
      question: "order_count",
      startDate: orderDate,
      endDate: orderDate,
      limit: 10
    });
    if (response.result?.isError) {
      throw new Error(`answer_business_question failed for the ${tenant.tier} tenant.`);
    }
    const results = response.result?.structuredContent?.results as
      | Array<{ label?: string; value?: number }>
      | undefined;
    if (results?.length !== 1 || results[0]?.value !== 1) {
      throw new Error(
        `The ${tenant.tier} tenant's tool call did not reach its own database.`
      );
    }
  } finally {
    await handler.close();
  }
}

async function main(): Promise<void> {
  await assertConnectorRole(connectorUrl!, "TEST_DATABASE_URL");
  await assertConnectorRole(dedicatedConnectorUrl!, "TEST_DEDICATED_DATABASE_URL");

  await seedCompany(ownerUrl!, sharedOrgId);
  await seedCompany(dedicatedOwnerUrl!, enterpriseOrgId);

  try {
    const bindings = {
      HYPERDRIVE: { connectionString: connectorUrl },
      HYPERDRIVE_ENTERPRISE: { connectionString: dedicatedConnectorUrl }
    } as const;

    const sharedTenant: TenantContext = Object.freeze({
      orgId: sharedOrgId,
      userId: "router-check-shared-user",
      role: "member",
      tier: "shared"
    });
    const enterpriseTenant: TenantContext = Object.freeze({
      orgId: enterpriseOrgId,
      userId: "router-check-enterprise-user",
      role: "member",
      tier: "enterprise"
    });

    await assertOneOrderThroughRouter(bindings, sharedTenant);
    await assertOneOrderThroughRouter(bindings, enterpriseTenant);

    const sharedForShared = await orderCountForOrg(ownerUrl!, sharedOrgId);
    const sharedForEnterprise = await orderCountForOrg(ownerUrl!, enterpriseOrgId);
    const dedicatedForShared = await orderCountForOrg(dedicatedOwnerUrl!, sharedOrgId);
    const dedicatedForEnterprise = await orderCountForOrg(dedicatedOwnerUrl!, enterpriseOrgId);

    if (
      sharedForShared !== 1 ||
      sharedForEnterprise !== 0 ||
      dedicatedForShared !== 0 ||
      dedicatedForEnterprise !== 1
    ) {
      throw new Error("The tenant router did not write each company only to its own database.");
    }

    console.log(
      "Tenant router check passed: the shared-tier tenant reached the shared test database and the enterprise tenant reached the dedicated test database through the same tool code."
    );
  } finally {
    await cleanupCompany(ownerUrl!, sharedOrgId);
    await cleanupCompany(dedicatedOwnerUrl!, enterpriseOrgId);
  }
}

await main();
