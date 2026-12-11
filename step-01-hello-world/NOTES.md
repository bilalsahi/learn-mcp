Live MCP endpoint: https://learn-mcp-step-01.bashartc14.workers.dev/mcp

# Step 01: Hello World – Minimal Remote MCP Server

> 🏬 **Stockroom's ask:** Stockroom needs proof that its customers can reach a server from Claude and ChatGPT before investing in a larger build. A live `/mcp` URL with two working tools is that proof.

## Run locally

```sh
npm install
npm run dev
```

Wrangler starts a local Worker and prints the address. The MCP endpoint is at `/mcp` (usually `http://localhost:8787/mcp`). Connect the [MCP Inspector](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector) to that URL, list the tools, and call `greet` or `get_time` to verify.

## Test

```sh
npm test
npm run typecheck
```

- `npm test` runs the Vitest concurrency test in Cloudflare's Workers runtime. It sends 20 concurrent `greet` calls with different names and verifies each response contains the caller's name. This tests that the server is stateless (each request gets its own `McpServer` instance).
- `npm run typecheck` runs `wrangler types && tsc` to refresh type declarations and type-check the source.

## Deploy

```sh
npm run deploy
```

The `deploy` script runs `wrangler deploy`. Wrangler prints the deployed Worker URL. Append `/mcp` to it — e.g. `https://learn-mcp-step-01.bashartc14.workers.dev/mcp` — and that is the MCP endpoint clients connect to.

## Important: stateless design

The `createMcpHandler` is created **once at module level** when the Worker starts. For every request, the handler calls the `createMcpServer` factory, which builds a **fresh** `McpServer` and registers the tools. This means no request data persists to the next one — any copy of the Worker can answer any request, just like an ordinary web service behind a load balancer. Nothing should be stored in module scope; use Workers KV, D1, Neon, or Durable Objects for persistent state.

## Connect from clients

- **Claude:** Add the `/mcp` URL once under **Customize → Connectors** in your Claude account. It then works in claude.ai, Claude Desktop, and the mobile apps.
- **ChatGPT:** Add the `/mcp` URL as a custom MCP server in ChatGPT Plugins (formerly developer mode).

After deploying, verify both clients can call `greet` and see the expected response.