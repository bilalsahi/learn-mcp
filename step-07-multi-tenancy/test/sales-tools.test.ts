import { describe, expect, it } from "vitest";
import { createMcpProtocolHandler, type TenantContext } from "../src/index.js";

type JsonRpcResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    tools?: Array<{
      name: string;
      inputSchema?: { properties?: Record<string, { enum?: string[] }> };
      annotations?: {
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
      };
    }>;
  };
  error?: { message?: string };
};

const tenant: TenantContext = {
  userId: "sales-tool-test-user",
  orgId: "sales-tool-test-company",
  role: "member",
  tier: "shared"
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

describe("sales tools", () => {
  it("advertises only the named, read-only company-scoped query inputs", async () => {
    const response = await callProtocol("tools/list", {});
    const tools = response.result?.tools ?? [];
    const toolNames = new Set(tools.map((tool) => tool.name));
    const salesTools = tools.filter((tool) =>
      [
        "describe_schema",
        "answer_business_question",
        "compare_designs",
        "list_orders",
        "get_sales_summary",
        "create_order"
      ].includes(tool.name)
    );

    expect([
      "list_notes",
      "get_note",
      "create_note",
      "delete_note"
    ].some((name) => toolNames.has(name))).toBe(false);
    expect(salesTools.map((tool) => tool.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "get_sales_summary",
      "list_orders"
    ]);

    for (const tool of salesTools.filter((tool) => tool.name !== "create_order")) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.inputSchema?.properties ?? {}).not.toHaveProperty("orgId");
      expect(tool.inputSchema?.properties ?? {}).not.toHaveProperty("sql");
    }
    const createOrder = salesTools.find((tool) => tool.name === "create_order");
    expect(createOrder?.annotations?.readOnlyHint).toBe(false);
    expect(createOrder?.annotations?.destructiveHint).toBe(false);
    expect(createOrder?.annotations?.idempotentHint).toBe(false);
    expect(createOrder?.annotations?.openWorldHint).toBe(false);
    expect(createOrder?.inputSchema?.properties ?? {}).not.toHaveProperty("orgId");
    expect(createOrder?.inputSchema?.properties ?? {}).not.toHaveProperty("userId");

    const listOrders = salesTools.find((tool) => tool.name === "list_orders");
    expect(listOrders?.inputSchema?.properties ?? {}).toMatchObject({
      startDate: expect.any(Object),
      endDate: expect.any(Object),
      customerId: expect.any(Object),
      productSku: expect.any(Object),
      cursor: expect.any(Object),
      limit: expect.any(Object)
    });

    const salesSummary = salesTools.find((tool) => tool.name === "get_sales_summary");
    expect(salesSummary?.inputSchema?.properties?.groupBy?.enum).toEqual([
      "month",
      "product",
      "customer"
    ]);

    const questionEnum = salesTools.find(
      (tool) => tool.name === "answer_business_question"
    )?.inputSchema?.properties?.question?.enum;
    expect(questionEnum).toEqual([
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
    ]);
  });

  it("rejects SQL text instead of treating it as a business question", async () => {
    const response = await callProtocol("tools/call", {
      name: "answer_business_question",
      arguments: {
        question: "SELECT * FROM public.orders",
        startDate: "2025-01-01",
        endDate: "2025-12-31"
      }
    });

    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("Input validation error");
  });

  it("rejects duplicate product lines before attempting a database write", async () => {
    const response = await callProtocol("tools/call", {
      name: "create_order",
      arguments: {
        customerId: "customer-1",
        orderDate: "2026-12-22",
        items: [
          { productSku: "SKU-1", quantity: 1 },
          { productSku: "SKU-1", quantity: 2 }
        ]
      }
    });

    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("Input validation error");
  });

  it("rejects unknown fields and invalid quantities on create_order before querying the database", async () => {
    const cases: Record<string, unknown>[] = [
      {
        customerId: "customer-1",
        orderDate: "2026-12-22",
        items: [{ productSku: "SKU-1", quantity: 1 }],
        orgId: "other-company"
      },
      {
        customerId: "customer-1",
        orderDate: "2026-12-22",
        items: [{ productSku: "SKU-1", quantity: 0 }]
      },
      {
        customerId: "customer-1",
        orderDate: "2026-12-22",
        items: [{ productSku: "SKU-1", quantity: 1.5 }]
      },
      {
        customerId: "customer-1",
        orderDate: "2026-12-22",
        items: []
      },
      {
        customerId: "customer-1",
        orderDate: "2026-12-22",
        items: [{ productSku: "SKU-1", quantity: 1, unitPrice: 0.01 }]
      }
    ];

    for (const args of cases) {
      const response = await callProtocol("tools/call", {
        name: "create_order",
        arguments: args
      });

      expect(response.result?.isError).toBe(true);
      expect(response.result?.content?.[0]?.text).toContain("Input validation error");
    }
  });

  it("rejects an invalid list_orders cursor before querying the database", async () => {
    const response = await callProtocol("tools/call", {
      name: "list_orders",
      arguments: { cursor: "not-a-valid-cursor" }
    });

    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("cursor is invalid");
  });

  it("rejects list_orders and get_sales_summary date ranges that end before they start", async () => {
    for (const [name, args] of [
      ["list_orders", { startDate: "2025-12-31", endDate: "2025-01-01" }],
      ["get_sales_summary", { groupBy: "month", startDate: "2025-12-31", endDate: "2025-01-01" }]
    ] as const) {
      const response = await callProtocol("tools/call", {
        name,
        arguments: { ...args }
      });

      expect(response.result?.isError).toBe(true);
      expect(response.result?.content?.[0]?.text).toContain("startDate must be on or before endDate");
    }
  });
});
