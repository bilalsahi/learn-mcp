import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed tool — do not register in production.
 * 
 * Problems:
 * - Vague name "note" that clients won't search for
 * - No description to guide the model
 * - Loose schema: accepts any string args
 * - Returns raw text only, no structuredContent
 * - No annotations for host safety
 * - Missing-note error dressed as a normal answer
 * 
 * @ts-ignore — schema format intentionally loose for bad-example purposes
 */
export function registerBadGetNoteTool(server: McpServer) {
  // @ts-ignore — schema format intentionally loose for bad-example purposes
  server.registerTool(
    "note",
    {
      // ❌ No description: the model has no prompt to decide when to call this
      // ❌ Vague name: "note" doesn't use user's words like "get", "read", "find"
      // ❌ Loose schema: accepts any string args
      // @ts-ignore — schema format intentionally loose for bad-example purposes
  inputSchema: z.object({
        input: z.string(),
        id: z.string()
      }),
      // ❌ No outputSchema: no structured contract
      // ❌ No annotations: host can't tell this is read-only or destructive
    },
    async ({ input, id }) => {
      const key = `note:${input ?? id ?? "unknown"}`;
      const raw = await env.NOTES.get(key).catch(() => undefined);

      // ❌ Error dressed as success: "Not found" looks like a valid answer
      if (raw === undefined) {
        return {
          content: [{ type: "text", text: "Not found" }],
          // ❌ No isError: model can't tell failure from success
        };
      }

      // ❌ No structuredContent: UI/widgets can't parse this programmatically
      return {
        content: [{ type: "text", text: raw }],
      };
    }
  );
}