Live MCP server URL: https://learn-mcp-step-07.dasging-dude.workers.dev/mcp

# Step 07: Multi-tenancy

## What I built

Step 07 turns the sales-data server into a multi-tenant server for Stockroom. The company a call may touch comes only from the verified token the user gets when they connect; no tool accepts a company or user ID as input, and there is no `switch_company` tool. To work in another company, the user reconnects and picks that company.

- **Isolation model** (decision record in [TENANCY.md](TENANCY.md)): shared schema with forced row-level security for most companies (shared tier), and a dedicated Neon database behind its own Hyperdrive config for an enterprise tier. Schema per tenant was considered and not chosen.
- **One tenant context per request**: `src/tenant.ts` resolves `{ orgId, userId, role, tier }` once per request from the verified token, then re-checks membership and the current role against the auth database on every `/mcp` call. A removed member or demoted admin loses access on the next call even while their token is still valid.
- **Tenant router**: `src/tenant-router.ts` reads the company's tier from the D1 `tenants` registry and returns a database handle whose `forTenant` sets `set_config('app.tenant_id', $1, true)` per transaction on the right database (`HYPERDRIVE` for shared, `HYPERDRIVE_ENTERPRISE` for enterprise). Tool code never sees which tier it is using.
- **Tenant-scoped helpers**: `tenantKey(ctx, ...parts)` builds KV keys such as `org:<orgId>:settings`; `tenantObjectName(ctx)` names Durable Objects; `TenantEnvelope` (`{ orgId, userId, requestId }`) is the shape later background work will carry.
- **Company settings and members**: `get_company_settings` and admin-only `update_company_settings` store settings in Neon under forced RLS and cache them in Workers KV under `org:<orgId>:settings`, clearing the cache on update. `list_my_companies`, `invite_member`, `remove_member` and `list_company_members` cover companies and membership. Invitations create a pending row and are accepted on a signed-in page by a user whose verified email matches; the server sends no email. Members get clear 403-style errors on admin tools.
- **Pagination cursors**: `list_orders` cursors are versioned HMAC-SHA256-signed tokens bound to the company, user, `orderDate` and `orderId`, so a cursor from another company or user is refused.
- **Optional per-company SSO**: Better Auth's SSO plugin links one company's OIDC provider to its organization and provisions staff as `member`; it never provisions an admin.
- **Cross-tenant suite**: `test/tenancy/cross-tenant.test.ts` creates one shared-tier and one dedicated-tier company and tries to cross the line from A to B through every surface: all 13 tools, guessed IDs and filters, resources/prompts (none registered, so 404 "Method not found"), KV keys, RLS with the `WHERE` clause removed, a company the user does not belong to, access after removal and demotion, cursor replay, and planted bugs that prove the checks can fail.

## How to run it

From `step-07-multi-tenancy/`:

```bash
npm install
npm run dev                 # local Worker (cf dev), http://localhost:5173
npm test                    # Vitest, including the cross-tenant suite
npm run typecheck           # cf workers types && tsc
npm run check:tenant-queries # static tenant-filter checks with planted bugs
npm run deploy              # cf deploy (the learner runs this, never committing secrets)
```

Local secrets go in a git-ignored `.dev.vars` (see `.dev.vars.example` for the required names). Deployed secrets are set with `cf workers secrets update <NAME>`; `.dev.vars`, `.env`, `hyperdrive.json` and `hyperdrive.enterprise.json` are git-ignored and no connection string or secret is committed.

## Verification results

- `npm test`: **14 test files, 89 tests pass**, including `test/tenancy/cross-tenant.test.ts` (17 tests) and the tool-input suite that proves no advertised tool schema has a company or user identity property and extra `orgId`/`org_id`/`userId` arguments are refused.
- `npm run typecheck`: passes.
- `npm run check:tenant-queries`: detects all planted bugs (missing `list_orders` filter, missing business-query `org_id` filter, query outside `forTenant`, tier-aware tool, missing company-settings filter).
- DATABASE checks (from earlier prompts): `npm run test:db`, `npm run test:db:matrix`, `npm run test:db:router`, and the connector-role checks pass for shared and dedicated databases with 11 protected business tables.
- Deployed Worker: `https://learn-mcp-step-07.dasging-dude.workers.dev/mcp` is live and requires authentication (unauthenticated requests return 401).
- Cross-tenant test results and the isolation-model comparison are recorded in [TENANCY.md](TENANCY.md) sections 3, 4 and 8.

## Reflection

**What I learned:** the company a request may touch must come only from the verified token, and the database must enforce the same line with forced row-level security set per transaction, so a forgotten filter or a leaked cache key cannot cross companies. A single tenant router hides the shared-versus-dedicated tier from every tool.

**What was hard and how I got past it:** understanding why a query with no `org_id` filter can still pass when RLS is on, and how to prove the tests can actually fail. I got past it by adding a cross-tenant suite that plants known bugs (missing filter, query outside `forTenant`, tier-aware tool) and confirms the checks reject each one.

**What I will learn next on my own:** read how Better Auth's organization plugin checks membership and roles, and how pgvector and row-level security work together, before starting Step 08 on semantic search.
