import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("MCP authentication boundary", () => {
  it("returns a protected-resource challenge when the token is missing", async () => {
    const response = await exports.default.fetch(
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
          id: "missing-token",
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

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe(
      'Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp"'
    );
    expect(response.headers.get("Access-Control-Expose-Headers")).toContain("WWW-Authenticate");
  }, 60000);
});
