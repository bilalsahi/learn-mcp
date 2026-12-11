Live MCP endpoint: https://learn-mcp-step-01.bashartc14.workers.dev/mcp

<<<<<<< HEAD
# Step 01: Hello World - Minimal Remote MCP Server

> Stockroom's ask: Stockroom needs proof that its customers can reach a server from Claude and ChatGPT before investing in a larger build. A live /mcp URL with two working tools is that proof.
=======
# Step 01 notes

Run these commands from this folder.
>>>>>>> 0e12fa0decc58b7264defc1cd314b9897a7d90f0

## Run locally

```sh
npm install
npm run dev
```

<<<<<<< HEAD
Wrangler starts a local Worker and prints the address. The MCP endpoint is at /mcp (usually http://localhost:8787/mcp). Connect the MCP Inspector to that URL, list the tools, and call greet or get_time to verify.
=======
Wrangler prints the local address. The MCP endpoint is `/mcp` (usually `http://localhost:8787/mcp`).
>>>>>>> 0e12fa0decc58b7264defc1cd314b9897a7d90f0

## Test

```sh
npm test
npm run typecheck
```

<<<<<<< HEAD
- `npm test` runs the Vitest concurrency test in Cloudflare's Workers runtime. It sends 20 concurrent greet calls with different names and verifies each response contains the caller's name. This tests that the server is stateless (each request gets its own McpServer instance).
- `npm run typecheck` runs wrangler types && tsc to refresh type declarations and type-check the source.

## Deploy

=======
The Vitest test runs in Cloudflare's Workers runtime and sends 20 concurrent `greet` calls, checking that each response contains its caller's name. The typecheck script refreshes `worker-configuration.d.ts` with Wrangler, then runs TypeScript without emitting JavaScript.

To explore the server interactively, connect MCP Inspector to `http://localhost:8787/mcp`, list the tools, then call `greet` or `get_time`.

## Deploy

From this folder, install the project dependencies if you have not already:

```sh
npm install
```

Check which Cloudflare account Wrangler will use:

```sh
npx wrangler whoami
```

If Wrangler says you are not logged in, sign in and authorize it in the browser:

```sh
npx wrangler login
```

Then publish the Worker. The `deploy` script in `package.json` runs `wrangler deploy`:

>>>>>>> 0e12fa0decc58b7264defc1cd314b9897a7d90f0
```sh
npm run deploy
```

<<<<<<< HEAD
The deploy script runs wrangler deploy. Wrangler prints the deployed Worker URL. Append /mcp to it - e.g. https://learn-mcp-step-01.bashartc14.workers.dev/mcp - and that is the MCP endpoint clients connect to.

## Important: stateless design

The createMcpHandler is created once at module level when the Worker starts. For every request, the handler calls the createMcpServer factory, which builds a fresh McpServer and registers the tools. This means no request data persists to the next one - any copy of the Worker can answer any request, just like an ordinary web service behind a load balancer. Nothing should be stored in module scope; use Workers KV, D1, Neon, or Durable Objects for persistent state.

## Connect from clients

- Claude: Add the /mcp URL once under Customize -> Connectors in your Claude account. It then works in claude.ai, Claude Desktop, and the mobile apps.
- ChatGPT: Add the /mcp URL as a custom MCP server in ChatGPT Plugins (formerly developer mode).

After deploying, verify both clients can call greet and see the expected response.
=======
Wrangler prints the deployed Worker URL. Add `/mcp` to it to get the MCP endpoint shown at the top of this file.

I learned that Wrangler publishes the Worker and its `/mcp` path is the URL clients connect to.
The hard part was finding the right connection and deployment steps; I got past it by checking the client instructions and following Wrangler's login and deploy prompts.
Next, I will learn how to design more useful MCP tools for Stockroom.
>>>>>>> 0e12fa0decc58b7264defc1cd314b9897a7d90f0
