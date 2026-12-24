import { describe, expect, it } from "vitest";
import { createCimdTransport } from "../src/cimd-transport.js";

describe("CIMD fetch transport", () => {
  it.each([301, 302, 303, 307, 308])("refuses HTTP %i redirects", async (status) => {
    let calls = 0;
    const transport = createCimdTransport(async (_input, init) => {
      calls += 1;
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status,
        headers: { Location: "https://attacker.example/metadata.json" }
      });
    });

    await expect(transport("https://client.example/metadata.json")).rejects.toThrow(
      `CIMD resources must not redirect (HTTP ${status}).`
    );
    expect(calls).toBe(1);
  });

  it("preserves 304 responses and conditional request headers", async () => {
    const transport = createCimdTransport(async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("If-None-Match")).toBe('"metadata-v1"');
      return new Response(null, { status: 304 });
    });

    const response = await transport("https://client.example/metadata.json", {
      method: "GET",
      headers: { "If-None-Match": '"metadata-v1"' }
    });

    expect(response.status).toBe(304);
  });
});
