import { describe, expect, it } from "vitest";
import { createMcpProtocolHandler, type TenantContext } from "../src/index.js";

type JsonRpcResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    tools?: Array<{
      name: string;
      inputSchema?: { properties?: Record<string, { enum?: string[] }> };
      annotations?: { readOnlyHint?: boolean };
    }>;
  };
  error?: { message?: string };
};

const tenant: TenantContext = {
  userId: "sales-tool-test-user",
  orgId: "sales-tool-test-company",
  role: "member"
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
      ["describe_schema", "answer_business_question", "compare_designs"].includes(tool.name)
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
      "describe_schema"
    ]);

    for (const tool of salesTools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.inputSchema?.properties ?? {}).not.toHaveProperty("orgId");
      expect(tool.inputSchema?.properties ?? {}).not.toHaveProperty("sql");
    }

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
});
