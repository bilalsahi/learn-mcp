import { describe, expect, it } from "vitest";
import { createMcpProtocolHandler, type TenantContext } from "../../src/index.js";

type JsonRpcResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    tools?: Array<{
      name: string;
      inputSchema?: {
        properties?: Record<string, unknown>;
        [key: string]: unknown;
      };
    }>;
  };
  error?: { message?: string };
};

const tenant: TenantContext = Object.freeze({
  userId: "tool-inputs-test-user",
  orgId: "tool-inputs-test-company",
  role: "admin",
  tier: "shared"
});

const forbiddenIdentityProperties = new Set([
  "orgId",
  "org_id",
  "organizationId",
  "organization_id",
  "companyId",
  "company_id",
  "tenantId",
  "tenant_id",
  "userId",
  "user_id"
]);

const validArguments: Record<string, Record<string, unknown>> = {
  check_database_connection: {},
  list_company_members: {},
  list_my_companies: {},
  get_company_settings: {},
  update_company_settings: { currency: "USD" },
  invite_member: { email: "invitee@example.test", role: "member" },
  remove_member: { email: "member@example.test" },
  describe_schema: {},
  answer_business_question: {
    question: "order_count",
    startDate: "2025-01-01",
    endDate: "2025-01-31"
  },
  compare_designs: {
    question: "order_count",
    startDate: "2025-01-01",
    endDate: "2025-01-31"
  },
  list_orders: { limit: 1 },
  get_sales_summary: {
    groupBy: "month",
    startDate: "2025-01-01",
    endDate: "2025-01-31"
  },
  create_order: {
    customerId: "customer-1",
    orderDate: "2026-12-22",
    items: [{ productSku: "SKU-1", quantity: 1 }]
  }
};

async function callProtocol(
  method: string,
  params: Record<string, unknown>
): Promise<JsonRpcResponse> {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method
  });
  if (typeof params.name === "string") {
    headers.set("Mcp-Name", params.name);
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

function collectPropertyNames(schema: unknown, found = new Set<string>()): Set<string> {
  if (!schema || typeof schema !== "object") {
    return found;
  }
  const node = schema as Record<string, unknown>;
  if (node.properties && typeof node.properties === "object") {
    for (const [key, value] of Object.entries(node.properties as Record<string, unknown>)) {
      found.add(key);
      collectPropertyNames(value, found);
    }
  }
  if (Array.isArray(node.anyOf)) {
    for (const inner of node.anyOf) {
      collectPropertyNames(inner, found);
    }
  }
  if (node.items) {
    collectPropertyNames(node.items, found);
  }
  return found;
}

describe("tool input tenancy boundary", () => {
  it("never advertises a company or user identity input on any tool", async () => {
    const response = await callProtocol("tools/list", {});
    const tools = response.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(validArguments).sort());

    for (const tool of tools) {
      const propertyNames = collectPropertyNames(tool.inputSchema);
      for (const forbidden of forbiddenIdentityProperties) {
        expect(
          propertyNames.has(forbidden),
          `${tool.name} must not accept a ${forbidden} input`
        ).toBe(false);
      }
    }
  });

  it("refuses any extra org or user identity argument before running a tool", async () => {
    for (const [name, valid] of Object.entries(validArguments)) {
      for (const [extraKey, extraValue] of [
        ["org_id", "other-company"],
        ["user_id", "other-user"],
        ["orgId", "other-company"],
        ["companyId", "other-company"]
      ] as const) {
        const response = await callProtocol("tools/call", {
          name,
          arguments: { ...valid, [extraKey]: extraValue }
        });

        expect(response.result?.isError, `${name} accepted ${extraKey}`).toBe(true);
        expect(response.result?.content?.[0]?.text).toContain("Input validation error");
      }
    }
  });

  it("refuses a tool argument that names another company and returns no data", async () => {
    for (const name of ["answer_business_question", "list_orders", "create_order"]) {
      const response = await callProtocol("tools/call", {
        name,
        arguments: { ...validArguments[name], org_id: "org-other-company" }
      });

      expect(response.result?.isError).toBe(true);
      expect(response.result?.content?.[0]?.text).toContain("Input validation error");
      expect(response.result).not.toHaveProperty("structuredContent");
      expect(response.result?.content?.[0]?.text).not.toContain("org-other-company");
    }
  });
});
