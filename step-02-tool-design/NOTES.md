https://learn-mcp-step-02.dasging-dude.workers.dev/mcp
Done when: the four notes tools work from my live step-02 URL, Claude picks the right one for palin-language requests, and step-02-done is pushed.

## How to run, test and deploy

### Running locally

```bash
npm run dev
```

Starts the Worker locally with `cf dev`. Changes to `src/index.ts` are auto-reloaded via the Cloudflare Vite plugin.

### Testing locally

```bash
npm test
```

Runs Vitest tests against the local Worker. 4 tests confirm storing, listing, reading and deleting notes across requests.

### Deploying

```bash
npm run deploy
```

Builds and deploys the Worker to Cloudflare. The deployed URL is printed at the end (e.g. `https://learn-mcp-step-02.NEW_NAME.workers.dev`).

### KV namespace setup

Before first deploy, create the KV namespace and add the ID to `cloudflare.config.ts`:

```bash
cf kv namespaces create learn-mcp-step-02-notes
```

This returns a namespace ID (e.g. `a18468817d1344e4b82df90fcd7689bc`). Replace the placeholder in `cloudflare.config.ts`:

```typescript
NOTES: bindings.kv({ id: "a18468817d1344e4b82df90fcd7689bc" });
```

### Five test prompts and expected tool selection

| Prompt                                                                         | Expected Tool                                                               |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `"List your notes"`                                                            | `list_notes` — matches "list" + "notes" in name + description opening       |
| `"Create a note: 'Called Ali at Karachi Foods, wants a price list on Friday'"` | `create_note` — matches "create a note" action                              |
| `"Get note with ID note_12345"`                                                | `get_note` — matches "get" + explicit ID reference                          |
| `"Delete the note about the support ticket"`                                   | `delete_note` — matches "delete" action (host will prompt for confirmation) |
| `"Show me my sales notes"`                                                     | `list_notes` — matches "sales" category in description enum                 |

### Comparison

See the design comparison: [TOOL_DESIGN-COMPARISON.md](../step-02-tool-design/TOOL_DESIGN-COMPARISON.md)

### Changes I made to Claude proposals

- **KV namespace named** `learn-mcp-step-02-notes`: Created via `cf kv namespaces create learn-mcp-step-02-notes`, ID bound as `NOTES` in `cloudflare.config.ts`.

- **Followed bootcamp rules over the skills' outdated examples**: The skills in `.claude/skills/` show SDK v1 (`@modelcontextprotocol/sdk`), bare-schema tool definitions, and Python examples. This step uses Cloudflare's `createMcpHandler` with MCP SDK v2 (`@modelcontextprotocol/server` at `2.4.0`), Zod 4 schemas for every tool input/output, and TypeScript strict mode — not Python, not bare schemas, not SDK v1. The step configuration follows the bootcamp's Agent Factory Stack (Cloudflare Workers, MCP streamable-HTTP, Better Auth, Neon Postgres, pgvector, Durable Objects, Queues, Workflows) rather than the skill examples' deprecated patterns.

- **compatibility_date set to the UTC date**: `compatibilityDate: "2026-12-12"` in `cloudflare.config.ts` matches the current step's deployment date in UTC, as required by AGENTS.md for all steps.

## What I built

Replaced the demo tools with a four-tool notes toolset backed by Workers KV, stored as `NOTES`:

- `list_notes` — returns short previews and IDs (read-only, `readOnlyHint: true`)
- `get_note` — returns one note's full text by ID (read-only, `readOnlyHint: true`)
- `create_note` — saves a note from the user's words and returns its ID (destructiveHint: false)
- `delete_note` — permanently deletes a note by ID (destructiveHint: true)

The tools use tight Zod input schemas, structured output with short text summaries, and annotations for read-only and destructive behaviour. Missing notes and storage failures return recoverable `isError` results instead of throwing.

The step was moved from Wrangler to the `cf` CLI with the Cloudflare Vite plugin. The notes are stored in the KV namespace `learn-mcp-step-02-notes`, bound as `NOTES` in `cloudflare.config.ts`.

## Checks

- `npm run typecheck` passes.
- `npm test` passes (4 tests).
- Remote `tools/list` shows only the four good notes tools.
- A create/delete round trip worked against the deployed Worker.

Practice: (add your answers to the fifteen practice questions here)

## Reflection

I learned how tool names, descriptions, schemas and annotations change the model's ability to pick and call the right notes tool, and why state has to live in KV instead of the Worker's memory. The hard part was moving the step from Wrangler to the `cf` CLI and Vite plugin, including fixing a broken TypeScript 7 install; I got past it by reinstalling the TypeScript packages and re-running the typecheck and tests. Next I will practise these tools in Claude and ChatGPT, then learn how resources and prompts work in step 3.
