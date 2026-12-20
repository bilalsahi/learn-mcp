https://learn-mcp-step-04.dasging-dude.workers.dev/mcp

# Step 04 notes — draft

## What this step builds

This step adds OAuth sign-in to Stockroom Notes with Better Auth and D1. The `/mcp` handler verifies the access token and checks the user's current company membership and role. Notes remain in Workers KV and are scoped by company and user.

## How to run

Run these commands from `step-04-auth/`:

```text
npm install
npm run dev
npm test
npm run typecheck
```

Use `.dev.vars.example` to configure local values. Do not commit `.dev.vars`.

## Evidence to finish

- The current `claude.png` shows the connected tools and a `get_note` attempt without a note ID. Replace it with a screenshot showing a successful note operation.
- The current `chatgpt.png` shows the company-member tool, not a note operation. Replace it with a screenshot showing a successful note operation.
- Project defence: not recorded yet. Add the public video link after recording your spoken walkthrough.

## Reflection — draft; rewrite in your own words before submission

- What I learned: MCP OAuth discovery and the initial 401 challenge lead a client to sign-in. The server must also verify the token and current company membership before serving private notes.
- What was hard and how I got past it: The hard part was diagnosing requests that failed before sign-in. Testing showed `offline_access` was advertised but not allowed for new clients; after adding it, an authorization request redirected to `/sign-in`.
- What I will learn next on my own: I will learn how relational schemas, SQL, and normalization support Stockroom's move from KV notes to Neon business data.
