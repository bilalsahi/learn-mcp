# Step 07 Tenancy Decision Record

**Status:** Accepted for Step 07 (Prompts 2, 4 and 5, and optional Prompt 6)  
**Date:** 2026-12-27  
**Scope:** Stockroom sales MCP server (`learn-mcp-step-07`)

**Decision in one line:** Use a shared schema with forced row-level security (RLS) for most companies, and give an enterprise-tier company its own dedicated Neon database behind its own Hyperdrive config, selected by one tenant router from the verified token.

## 1. Context

Stockroom serves many small distributors on a shared plan and one large retailer that insists on its own database and its own sign-in. One deployed MCP server must serve them all. A single leak between two companies would end Stockroom's business.

This record compares the three ways to keep tenant data apart in Postgres, makes the choice for Stockroom, and inventories every place the current server touches company data so the rest of Step 07 can carry one tenant context through each one.

## 2. Sources consulted

Book lessons linked from Step 07:

- [18.9 How does one connector serve many companies?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/)
- [18.10 Which company is this request for?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/)
- [18.12 What can still leak after the token is checked?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/)
- [18.14 How does a company come in, change and leave?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/)
- [19.7 Shared tables, or a database per company?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/)
- [19.9 What if the last call's company is still set?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/)
- [19.11 How does each company keep its own rules and data?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/)
- [19.12 How do you prove the data stays apart?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/)
- [Field guide F9: the multi-tenant sign-in checklist](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/field-guide-securing-connectors/#f9-the-multi-tenant-sign-in-checklist)
- [Field guide F7: the multi-tenant data checklist](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/field-guide-business-data-and-retrieval/#f7-the-multi-tenant-data-checklist)
- Optional: [18.13 How do you prove companies stay apart?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/proving-the-sign-in-keeps-companies-apart/) and [19.10 What can still leak when the rows are safe?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/)

Official documentation:

- [Neon: multitenancy](https://neon.com/docs/guides/multitenancy)
- [PostgreSQL: row security policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [PostgreSQL: schemas](https://www.postgresql.org/docs/current/ddl-schemas.html)
- [Better Auth: organization plugin](https://better-auth.com/docs/plugins/organization)
- [Better Auth: SSO plugin](https://better-auth.com/docs/plugins/sso)
- [Cloudflare Hyperdrive with Neon](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/neon/)
- [Cloudflare Workers KV](https://developers.cloudflare.com/kv/)

## 3. The three isolation models

1. **Shared schema with row-level security (pool).** One set of tables holds every company's rows. Every business row carries `org_id` (the book's `tenant_id`), relationships use `org_id` in composite keys so rows cannot reference another company, and Postgres RLS filters every read and write to the company set in `app.tenant_id`.
2. **Schema per tenant (bridge).** One database holds a separate Postgres schema for each company. The connection or session chooses the company's schema, usually through `search_path`.
3. **Database or Neon project per tenant (silo).** Each company has its own database. On Neon, the strongest form is one Neon project per company, with independent compute, branches, point-in-time recovery (PITR) and region.

### 3.1 Comparison

| Dimension | Shared schema with RLS | Schema per tenant | Database or Neon project per tenant |
| --- | --- | --- | --- |
| **What protects data** | RLS policies on every table, backed in this server by an explicit `WHERE org_id = $1` filter, a non-bypass connector role and cache-disabled Hyperdrive. | The schema selected by the connection. A wrong or missing schema selection can expose another company's tables. | The database the connection opens. One connection cannot read another database by accident. |
| **Isolation and blast radius** | Strong against a forgotten filter when RLS is forced on every table. All companies still share one database, one schema and one migration history. A mistake in a privileged role, a `SECURITY DEFINER` function, a view, a cache or application routing can affect the whole pool. | Better logical separation than shared tables, but weaker than a database because all schemas share one database and its roles, backups and connection. `search_path` and session reuse are dangerous. | Strongest. A bug in one database's data cannot read another company's rows through a normal connection. A shared application bug or stolen connector password could still reach whichever database the router selects. |
| **Cost** | Lowest marginal cost per company: adding a company adds rows, not tables, schemas, databases or compute. One database to run, back up and watch. | Similar compute and storage bill to shared tables at small scale, but more catalog objects and more migration work. It does not remove the shared compute cost. | Highest and less predictable. Each tenant database adds storage; a Neon project adds its own compute that can scale to zero when idle. Neon's project-per-tenant design becomes practical through automation, but still adds per-tenant operations. |
| **Migrations and schema drift** | Run once against the shared database. One schema version for every shared-tier company. Large tables may need careful online migrations and index tuning. | Run once per company schema. With hundreds of companies, every migration runs hundreds of times and the database catalog grows. Drift is easy to create. | Run once per tenant database. Safe only with an automated script that applies the same numbered migrations to every database and checks versions and checksums. A missed database drifts silently. |
| **Noisy neighbours and performance** | One company's heavy import or slow query shares compute with everyone. Bounded queries, pagination, per-company limits and indexes reduce the risk; very large tenants eventually need their own compute. | Shares the same compute and database, so it does **not** solve noisy neighbours. Thousands of schemas also strain the catalog and connection setup. | Strong isolation: a Neon project has its own compute and scales independently, so one tenant's spike does not slow the others. A separate logical database in the same project still shares project compute. |
| **Backups, restore and export/deletion** | PITR restores the whole shared database, not one company. Restoring one tenant's rows requires a separate restore plus selective copy. Export and delete run through RLS or by `org_id`, and deletion must be proved in every table. | Backup and restore cover the whole database. A single company's schema can be exported or dropped, but restore granularity is still the whole database. | Per-database export/deletion is straightforward. A Neon project can have independent PITR and backup schedule; a logical database in a shared project shares the project's backup/PITR scope. |
| **Compliance and data residency** | RLS, audit logging, least-privilege roles and contracts can satisfy many requirements, but a customer demanding physical/logical separation, independent retention or a specific region cannot get it from shared tables. | Some customers may accept schema separation, but it does not provide independent region, compute or PITR. Compliance evidence is harder to explain than separate databases. | Best fit for strict contracts: separate database/project, independent retention and PITR, and a Neon project placed in a required region. |
| **Operational complexity** | Lowest. One pool, one migration target, one set of policies. | Medium to high at scale: schema creation, migrations per schema, catalog growth and connection/session discipline. | High: provisioning, routing, per-database migrations, connection limits and monitoring. Neon's API and branching help, but this is the most moving parts. |

### 3.2 Reading the comparison

**Shared schema with RLS.** This is the default because it keeps cost and migrations low while the database still blocks a forgotten filter. The guarantee has an edge: RLS trusts `app.tenant_id`, so the application must set it from the verified token in one place, in a transaction-local way (`set_config('app.tenant_id', $1, true)`), and the connector role must not be able to bypass policies. Hyperdrive caching must stay off because a query cache does not see the `set_config` that preceded a query. The explicit `org_id` parameter in every query is a second lock.

**Schema per tenant.** This looks like a middle ground, but it carries much of the operational cost of database-per-tenant without giving independent compute, region or PITR. Neon's guide generally does not recommend it for SaaS applications unless the team is already experienced with it. A missing or stale schema selection can read the wrong tables, and every company's schema must receive every migration.

**Database or Neon project per tenant.** This gives the cleanest isolation and the best answers for regional compliance, independent PITR and noisy neighbours. It also multiplies migration targets, connection routing and cost. Neon recommends one project per tenant when complete isolation, regional compliance or independent PITR is required; a separate database in the same project gives logical separation but shares the project's compute and backup/PITR scope.

## 4. Decision

### 4.1 Default: shared schema with RLS for most companies

Most Stockroom customers are small distributors on the shared plan. They stay in the shared Neon database under the shared Hyperdrive config.

- Every business table carries `org_id`; the normalized tables and staging child tables use it in every primary key and foreign key, `staging.flat_sales` has a composite unique key `(org_id, flat_sales_id)` referenced by `sales_1nf`, and RLS is enabled and **forced** on every such table.
- The policy uses `USING` and `WITH CHECK` against `current_setting('app.tenant_id', true)`.
- The Worker connects as `learn_mcp_connector`, a role without `BYPASSRLS`, superuser or `TRUNCATE`, and no `SECURITY DEFINER` function is callable by it. Views, if any, must be `security_invoker`.
- Every business-database tool call runs in a transaction that sets `app.tenant_id` to the verified company for that transaction only with `set_config('app.tenant_id', $1, true)`.
- Every business-data query also names the company as a parameter (`org_id = $1`), so a query cache could never confuse two companies' queries even if caching were turned on by mistake. Schema-metadata queries return no company rows.
- Hyperdrive query caching stays disabled for every company-data database.

### 4.2 Enterprise tier: a dedicated Neon database

The large retailer that requires its own database goes on the `enterprise` tier.

- It gets its own Neon database, its own Hyperdrive config with query caching disabled, and its own Worker binding. Where the contract requires independent compute, backup/PITR or a specific region, provision it as its own Neon project. A separate logical database in the shared project gives logical isolation but shares compute and project backups.
- It is served by the **same Worker and the same tool code**. There is no per-tenant fork of the tools or a separate deployment.
- The same numbered migrations are applied to the shared database and every dedicated database. The same `org_id` columns, RLS policies, connector role rules and indexes are present in both, so the schema stays uniform and RLS remains defense in depth even when the dedicated database holds only one company.
- A `tenants` table stores `(org_id, tier, database_binding)` in the D1 control plane (`migrations/0002_tenants.sql`). D1 holds auth data and tenant routing metadata only, never business rows. The tenant router reads the row for the company in the verified token and returns the shared or dedicated connection. The binding name is never accepted from tool input, a header or the model.
- A company with no `tenants` row defaults to the `shared` tier, so new companies start on the shared database. The schema allows only `tier IN ('shared', 'enterprise')`, only `database_binding IN ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')`, and only the matching pairs `shared → HYPERDRIVE` and `enterprise → HYPERDRIVE_ENTERPRISE`. An invalid row fails closed with an `invalid_tier` refusal rather than routing anywhere.

### 4.3 Not chosen: schema per tenant

Stockroom does not adopt schema-per-tenant. It would require a migration per schema for hundreds of small distributors, does not isolate compute, and adds `search_path`/session-selection risk without solving the enterprise contract's need for a separate database.

### 4.4 What moves a company to a dedicated database

A company moves only for a written reason, such as:

- a contract or compliance requirement for a separate database, independent retention or a specific data region;
- a need for independent backup/PITR or a customer-specific maintenance/upgrade window;
- sustained heavy load that per-company limits and query tuning cannot contain (noisy neighbour);
- data size or workload that needs its own compute.

The move is a deliberate cutover: provision the dedicated Neon database/project and Hyperdrive config, apply all migrations, load that company's data, run the isolation and role checks against it, update its `tenants` row to the enterprise tier, and verify queries reach the new database before removing its shared rows. Until cutover is verified, the company must not be readable from both places as two sources of truth.

### 4.5 Why the enterprise company still uses one sign-in service

The retailer's staff sign in through the same Better Auth service and D1 auth database, but their company can have its own OIDC SSO provider linked to its organization (optional Prompt 6). The `ssoProvider` row in D1 stores the provider configuration and the company's `organizationId`; staff who sign in through that provider are provisioned as `member` of that company. The token still carries the company `orgId`; the tenant router uses that to reach the dedicated business database. A separate sign-in service or a separate Worker would undo the single-deployment design and multiply secrets and updates. "Its own sign-in" means its own identity provider and membership rules, not a second copy of the server's auth code.

## 5. Tenant context and routing

### 5.1 One tenant context per request

Every authenticated `/mcp` request resolves exactly one context from the verified OAuth access token and the database:

```ts
type TenantContext = {
  orgId: string;
  userId: string;
  role: "admin" | "member";
  tier: "shared" | "enterprise";
};
```

A request-scoped `requestId` is added for logs and background envelopes.

1. Verify the token. Read `sub` (user) and `orgId` (company) only from the verified token claims. Missing either claim is a 401/403 refusal.
2. Re-check membership on every request with `SELECT role FROM member WHERE organizationId = ? AND userId = ?`. The company comes from the token; the role comes from the current membership row, so a removed member or demoted admin loses access on the next call even while their token is still valid.
3. Resolve the tier from the `tenants` registry for that verified `orgId`. `resolveTenantContext` accepts a tier resolver; `/mcp` supplies `resolveTenantTier` from `src/tenant-router.ts`. The tier is never accepted from tool input.
4. Freeze that context and hand it to the MCP server instance created for this request, and from there to every tool, resource and prompt handler. No tool accepts `orgId` or `userId` as input, and no module-level mutable variable stores a tenant.

The company is chosen by the user when they connect (the consent page lists only their memberships) and is sealed into the access token by `customAccessTokenClaims`. A user in two companies has two connections/tokens. No `switch_company` tool exists: switching a token means reconnecting and choosing the other company. `list_my_companies` lists the user's memberships only to tell them what they can reconnect to.

### 5.2 One tenant router behind the tools

`src/tenant-router.ts` is the only place that turns a `TenantContext` into a database connection. It is implemented as follows:

- **Registry lookup:** `resolveTenantTier(authDatabase, orgId)` reads `SELECT org_id, tier, database_binding FROM tenants WHERE org_id = ?`, validates the row with strict Zod schema `tenantRegistryRowSchema`, and rejects unknown tiers, unknown bindings and tier/binding mismatches by throwing. The caller in `resolveTenantContext` turns that into a fail-closed `invalid_tier` refusal (HTTP 500). A missing row means `shared`.
- **Binding selection:** `resolveTenantDatabase(env, tenant)` maps the verified tier through the closed, frozen `databaseBindingByTier` table (`shared → HYPERDRIVE`, `enterprise → HYPERDRIVE_ENTERPRISE`) and returns the selected binding name and connection string. A missing binding throws. Only the router sees the connection string.
- **Frozen handle for tools:** `createTenantDatabase(env, tenant)` freezes a copy of the tenant context and returns a frozen `TenantDatabase` object whose only property is `forTenant(operation)`. That method calls the Step 06 `forTenant` helper, which opens the selected connection and runs one transaction: `BEGIN`, `SELECT set_config('app.tenant_id', $1, true)`, the operation, then `COMMIT` (or `ROLLBACK` on error). RLS remains enabled and forced, and every business query still carries its explicit `org_id` parameter.
- **One code path for both tiers:** `createMcpServer` creates the `TenantDatabase` once per request and passes it to `check_database_connection` and `registerSalesTools`. Tool handlers receive only the handle: they never read `tenant.tier`, a binding name, `env.HYPERDRIVE`, or a connection string, and never import `postgres.ts` directly. The tool list is identical for shared and enterprise tenants.
- **Same schema on every database:** both Hyperdrive configs have query caching disabled, and the same numbered `db/migrations/*.sql` files are applied to the shared database and every dedicated database through `npm run db:migrate:tenants` (plus `:production` and `:test` variants). Each database keeps its own advisory lock and `schema_migrations` checksums.
- **Connectivity and schema checks:** `check_database_connection` runs through the same router handle, and `describe_schema` runs inside the tenant transaction, so neither references a Hyperdrive binding directly.
- **Static and test enforcement:** `scripts/check-tenant-queries.ts` rejects sales-tool source that names `tier`, a Hyperdrive binding, `databaseBinding`, `resolveTenantDatabase` or `postgres.ts` directly, and `test/tenancy/tenant-router.test.ts` checks the same rule for the tools registered in `index.ts`. The same script also checks `src/company-settings.ts` for the `org_id = $1` filter on the `public.company_settings` read and for the `tenantKey(ctx, "settings")` cache key.

### 5.3 Tenant-scoped helpers

Prompt 3 implements these helpers in `src/tenant.ts`; every later feature must use them:

- `tenantKey(ctx, ...parts)` builds KV/cache keys such as `org:<orgId>:settings`. Company ID comes only from `ctx`. Empty, overlong, colon-bearing or control-character parts are refused.
- `tenantObjectName(ctx)` builds the per-user Durable Object name `org:<orgId>:user:<userId>`; `tenantObjectName(ctx, "company")` builds the company-wide name `org:<orgId>`. IDs come only from the verified context.
- `TenantEnvelope` is the frozen `{ orgId, userId, requestId }` object created by `createTenantEnvelope(ctx, requestId)` and validated by `tenantEnvelopeSchema` / `parseTenantEnvelope`, carried by queue messages, Workflow parameters, tasks and events. A handler re-checks the user's current membership and role before a consequential action; a scheduled job with no user runs under its own least-privilege service identity and is recorded in the audit log.

## 6. Where the server touches company data

At the time of this record the server is the Step 06 sales server copied into `step-07-multi-tenancy` in Prompt 1. The code map is:

- `src/index.ts`: OAuth-protected `/mcp`, company/consent/sign-in pages, per-request tenant resolution, MCP server creation, `check_database_connection`, `list_company_members`, the `/accept-invitation` signed-in page route and the admin-only `/sso-provider` page route.
- `src/tenant.ts`: canonical `TenantContext`, `resolveTenantContext`, `tenantKey`, `tenantObjectName`, `TenantEnvelope` and its Zod schema/factories.
- `src/tenant-router.ts`: tenant tier lookup and the frozen `TenantDatabase` handle that routes shared and enterprise companies to their database.
- `src/auth.ts`: Better Auth configuration, organization and SSO plugins, company picker claims, MCP OAuth integration, and the shared organization adapter helper.
- `src/auth-pages.ts`: sign-in and sign-up pages (including the company SSO start form), company-selection, consent, invitation-acceptance and company SSO provider-linking pages.
- `src/postgres.ts`: `withPostgresClient` and `forTenant`.
- `src/sales-tools.ts`: schema, question, comparison, order-list, summary and order-create tools.
- `src/company-settings.ts`: company settings tools and the Workers KV cache helpers.
- `src/member-tools.ts`: `list_my_companies`, `invite_member` and `remove_member`.
- `migrations/0001_auth.sql`: D1 auth tables.
- `migrations/0002_tenants.sql`: D1 tenant registry table.
- `migrations/0003_sso.sql`: D1 `ssoProvider` table for per-company SSO providers.
- `db/migrations/0001` to `0009`: shared Neon schema, RLS, connector role, indexes and company settings.
- `scripts/migrate.ts`, `scripts/seed-company.ts`, `scripts/check-tenant-queries.ts`, `scripts/check-tenant-isolation.ts`, `scripts/check-connector-role.ts`, `scripts/check-sales-tools.ts`: migration, seeding and isolation checks.

There are currently **no registered MCP resources, no registered MCP prompts, no rate limiter, no audit log and no background work**. Company settings are cached in Workers KV, so the KV usage below is implemented for company settings only. Each other surface is included below as a planned surface so later prompts do not leave a gap.

### 6.1 Request entry, auth and control plane

| Surface | Current implementation | Company data touched | How it gets tenant context |
| --- | --- | --- | --- |
| `/mcp` authentication (`src/index.ts`, `src/tenant.ts`, `src/tenant-router.ts`, `src/auth.ts`) | `requireMcpAuth` verifies the token; `resolveTenantContext` reads `sub` and `orgId` only from the verified claims, re-queries D1 `member` for `(organizationId, userId)` on every request, reads the current role, resolves the tier from the D1 `tenants` registry, and returns a frozen `{ orgId, userId, role, tier }`. Missing claims, missing membership, invalid roles and invalid registry rows are refused. | Verified user ID, company ID, current membership role, tenant tier and database binding metadata, plus OAuth token claims. | Done in Prompts 3 and 4: the frozen context is created once per request and passed through `createMcpProtocolHandler` → `createMcpServer` to every tool handler; `/mcp` passes `resolveTenantTier` as the tier resolver, so an invalid registry row fails closed with HTTP 500. Tests include a real OAuth token whose admin is demoted and then removed. |
| Better Auth control plane in D1 (`migrations/0001_auth.sql`, `migrations/0003_sso.sql`, `src/auth.ts`) | Tables: `user`, `session` (`activeOrganizationId`), `account`, `verification`, `jwks`, `organization`, `member`, `invitation`, `ssoProvider`, `oauthClient`, `oauthResource`, `oauthClientResource`, `oauthRefreshToken`, `oauthAccessToken`, `oauthConsent`, `oauthClientAssertion`. | User profiles, emails, memberships, roles, invitations, active-company selection, per-company SSO provider configuration, OAuth clients/tokens/consents. | This is the control plane, not the business database. Company ID always comes from the verified token or the signed-in browser session. `findOrganizations` is filtered by the signed-in `userId` only. Invitation/member writes in Prompt 5 must check the caller's fresh admin role and scope every D1 write to `ctx.orgId`; no tool accepts `orgId` as input. SSO provider rows are written only through Better Auth's `registerSSOProvider`, which re-checks that the signed-in caller is an admin member of the linked organization. |
| Company selection, sign-in and consent pages (`src/index.ts`, `src/auth-pages.ts`) | `/sign-in`, `/sign-up`, `/select-company`, `/consent`, `/accept-invitation`, `/sso-provider`, and Better Auth routes. `/select-company` lists only the user's organizations and creates a personal company if none exists. Consent uses the active organization. `/sign-in` and `/sign-up` offer company SSO sign-in. `/sso-provider` (admin-only) links an OIDC provider to the active company. | User's organization list and active-company selection; OAuth consent tied to the chosen company; per-company SSO provider configuration. | Keep the picker limited to the signed-in user's memberships. `consentReferenceId` and `customAccessTokenClaims` check membership before sealing `orgId` into the token. No tool changes the company; `list_my_companies` tells the user to reconnect. Invitation acceptance (Prompt 5) is a signed-in page and checks that the signed-in user's verified email matches the invitation. SSO provider linking (Prompt 6) is a signed-in admin page and Better Auth checks the caller's fresh admin membership; SSO callback provisioning adds only the `member` role for the provider's linked organization. |
| Tenant registry and router (`migrations/0002_tenants.sql`, `src/tenant-router.ts`) | D1 table `tenants(org_id PRIMARY KEY, tier, database_binding, created_at, updated_at)` with CHECK constraints for allowed tiers, allowed bindings and matching pairs. `resolveTenantTier` reads and validates the row; `resolveTenantDatabase` picks the binding through the closed tier-to-binding table; `createTenantDatabase` returns a frozen `TenantDatabase` handle exposing only `forTenant(operation)`. No `tenants` row defaults to `shared`. | Control-plane mapping of company → tier and database binding. No business rows. | The table is keyed by the verified `orgId` and is read from the D1 auth/control plane before any business database is selected. The router validates the binding against the known Worker config and is the only code that selects shared versus dedicated. Tool and model input never carry a tier or binding name. |

### 6.2 MCP tools

All existing tools are registered inside `createMcpServer(tenant)` for one request, so each handler receives the frozen tenant context through the closure. `createMcpServer` also creates the request's routed `TenantDatabase` and passes it to `check_database_connection` and `registerSalesTools`; tool handlers never see `tenant.tier`, a binding name or a connection string. Every tool input schema is `.strict()`, so unknown `org_id`, `user_id`, `orgId`, `companyId` or similar arguments are refused before a handler or query runs; that must remain true for every future tool. The `tools/list` and tool-call boundary is covered by `test/tenancy/tool-inputs.test.ts`.

| Tool | Current implementation | Company data touched | Tenant-context plan |
| --- | --- | --- | --- |
| `check_database_connection` | In `src/index.ts`; runs `SELECT 1` inside the request's `TenantDatabase.forTenant` transaction, which the router opened against the verified company's shared or dedicated Hyperdrive binding. | Connection health only; no business rows. | Implemented in Prompt 4. No direct `env.HYPERDRIVE` reference; no connection string or tenant detail in errors/logs. |
| `describe_schema` | In `src/sales-tools.ts`; runs inside `database.forTenant` (the routed tenant transaction), but returns schema metadata only. | Table/column/key metadata for the connected schema; no company rows. | Implemented in Prompt 4. Schema is the same across tiers (same numbered migrations); no schema name or database identity from tool input. |
| `answer_business_question` | Fixed, parameterized query chosen from a Zod enum; passes `orgId` from the request context and uses `forTenant` on `public` tables. | Customer, category, product, order and order-item rows. | Carry canonical `TenantContext` through `forTenant`/router. Keep explicit `org_id = $1` filters and forced RLS on both tiers. Never accept SQL or a company ID. |
| `compare_designs` | Runs fixed queries on `staging.flat_sales` and normalized `public` tables plus anomaly counts, inside `forTenant`. | Staging flat rows and normalized business rows. | Same as above; both staging and public tables keep `org_id`, RLS and explicit filters. |
| `list_orders` | Paginated query on `orders`, `order_items`, `customers`; filters and joins include `org_id` inside `forTenant`. Cursor is base64 JSON of `orderDate` and `orderId` only. | Company orders, customers and line totals. | Same router/transaction rule. Bind the cursor to the tenant and user (organizational and user identity in a versioned, sealed/authenticated cursor); reject a cursor replayed by another company or person. |
| `get_sales_summary` | Fixed query chosen by `groupBy`, parameterized with `orgId`, inside `forTenant`. | Aggregated revenue and order counts by month/product/customer. | Same router/transaction rule; aggregates run only inside the company's transaction. |
| `create_order` | Inside `forTenant`: checks customer and product rows for `org_id`, inserts order and order_items with `org_id`, computes total. | Writes orders and order lines; reads customers and products. | Same router/transaction rule. Return the same generic not-found message whether the customer/product exists for another company or nowhere. |
| `list_company_members` | In `src/index.ts`; admin-only check from the fresh role from the canonical tenant context; queries D1 `member` joined to `user` by `tenant.orgId`. | Company members' names, emails and roles in D1. | Use the fresh role from the canonical tenant module; keep query scoped to `ctx.orgId`. Never accept company/user IDs as input. Return 403-style error for non-admins. |
| `list_my_companies` | In `src/member-tools.ts`; lists the signed-in user's memberships from D1, marks the current company, and repeats that reconnecting is how another company is chosen. | The user's own company memberships. | Query by verified `ctx.userId` only; no tool switches the active company. |
| `get_company_settings` | In `src/company-settings.ts`; reads or defaults the settings in the tenant transaction and caches them in Workers KV under `tenantKey(ctx, "settings")`. | Company settings (currency, fiscal year start month, sales threshold) from Neon. | The company comes from the verified tenant context; explicit `org_id` filters and forced RLS on both tiers. |
| `update_company_settings` | In `src/company-settings.ts`; admin-only, validates the partial update, writes through the tenant transaction, and clears the KV cache key. | Writes company settings. | Admin-only check against the fresh role; validate fields; update in the company's transaction under RLS; clear the cache after a successful update. Members get 403-style refusal. |
| `invite_member` | In `src/member-tools.ts`; admin-only, validates the email and role, checks the caller is still an admin through the Better Auth organization adapter, cancels an older pending invitation for the same email, and creates a new pending invitation. No email is sent. | An invitation row in D1 for the invited company and email. | Company comes from `ctx.orgId`; write through Better Auth's database adapter inside the tenant context because the organization plugin endpoints expect a signed-in browser session. Role validated against the allowed admin/member roles. The server sends no email; the invitee accepts on a signed-in page only with a verified matching email. |
| `remove_member` | In `src/member-tools.ts`; admin-only, checks the caller is still an admin through the organization adapter, refuses self-removal and last-admin removal, cancels pending invitations for the target email, deletes the membership, and clears the removed user's active company selection and connector grants. The per-request membership check then blocks the removed member. | Removes a membership from the company. | Admin-only; scope to `ctx.orgId`; handle self/last-admin safely; remove membership and revoke refresh tokens/consents as appropriate. |

### 6.3 MCP resources and prompts

| Surface | Current implementation | Company data touched | Tenant-context plan |
| --- | --- | --- | --- |
| Resources | **None registered today.** | Any future company document, settings view or resource URI. | Register resource handlers inside the tenant-bound server for the request so they close over `TenantContext`. A resource URI is an address, never proof of authorization: never parse a company ID from a URI or resource argument as authority. Look up resources through the tenant router/transaction scoped to `ctx.orgId`; return the same not-found response for another company's URI and a nonexistent URI. Include resource URIs in the cross-tenant suite once resources exist. |
| Prompts | **None registered today.** | Any future company-specific prompt text or prompt data. | Register prompt handlers inside the tenant-bound server and use `ctx` from the closure. Prompt arguments must not name a company or user as authority. Any company-specific data read for a prompt uses the tenant router/transaction; any cached prompt content uses `tenantKey` and private cache scope. Include prompt calls in cross-tenant tests once prompts exist. |

### 6.4 Workers KV

The Step 07 KV namespace `learn-mcp-step-07-settings` is bound in `cloudflare.config.ts` and used for company settings. `src/company-settings.ts` reads a cached copy first and writes the cache only after a database read; an update writes Neon first and then deletes the tenant's settings cache key.

- Bind it in `cloudflare.config.ts` and access it only through the tenant helper.
- Key company settings as `tenantKey(ctx, "settings")` → `org:<orgId>:settings`. The key starts with the verified company; no global `settings` key and no key built from tool input.
- Read settings from Neon in the tenant transaction first when the cache misses; update Neon and clear/refresh the cache after a successful write.
- Never keep tenant settings in module-level memory between requests.
- Any future cache, counter or dedupe key follows the same helper. A guessed or another company's KV key must never be accepted as authority; the handler derives the key from `ctx`, not from a request argument.

### 6.5 Pagination cursors, errors, logs and limits

- **Pagination cursor (`list_orders`).** Today the cursor holds only `{ orderDate, orderId }` in base64 JSON, with no tenant/user binding. Planned: make it versioned and authenticated/sealed with the company and user (for example via HMAC or sealed state) and verify that its company and user match the current `TenantContext` on every replay. A cursor from another company or another user is refused, and the user is told to start from page one. Cursors never carry authority to change the query's tenant filter.
- **Errors and no-data responses.** Database errors are already generic in `sales-tools.ts` and do not include SQL, rows or connection strings. Keep every "not found" reply identical whether the row exists for another company or nowhere, and never include counts or identifiers from another tenant. A valid company with no data connected gets a clear message, never another company's data. Never log tokens, inputs, results, rows, SQL or connection strings.
- **Logs and traces.** Current logging is sparse: generic `console.error` lines in `src/index.ts`, `src/sales-tools.ts` and `src/postgres.ts` (no rows, but also no company/user/request identity). Planned: one structured log line per tool/resource/prompt call, including refusals after authentication, with `orgId`, `userId`, app/client, tool/resource/prompt name, outcome, duration and `requestId`. Driver errors stay sanitized. A call refused before token verification has no tenant or user identity to log.
- **Rate limits and quotas (planned).** Count limits per company with a smaller per-user limit inside it, keyed from the tenant context, so one large company cannot spend every other company's budget. Limits come from the company's settings, not model input; Durable Objects can hold strongly consistent counters in a later step, named through `tenantObjectName(ctx)`.

### 6.6 Durable Objects, queues, workflows, tasks and events (later steps)

Nothing in Step 07 currently uses these bindings, but Step 07's helpers must be the contract later steps reuse:

| Surface | Company data touched | Tenant-context plan |
| --- | --- | --- |
| Durable Objects (from Step 11) | Per-user/company drafts, rate limits, quotas, live sessions and subscriptions. | Name each object with `tenantObjectName(ctx)`, derived only from the verified token context (for example `org:<orgId>:user:<userId>` or company-wide `org:<orgId>`). Never name an object from tool input. |
| Queues (from Step 12) | Bulk import jobs and their writes. | Every message carries a `TenantEnvelope { orgId, userId, requestId }`; the consumer re-checks the user's current membership and role before each consequential write, is idempotent, and stops with a recorded reason if the right is gone. |
| Workflows (from Step 13) | Long-running jobs and their status. | Workflow parameters include the tenant envelope; each step re-checks membership/role before consequential actions and writes only under the company's scope. |
| Tasks and events (from Steps 14-15) | Long-running task status and emitted events. | Task/event payloads carry the tenant envelope; handlers re-check the tenant and authority and never trust the role captured when the task started. |

### 6.7 Scripts, migrations and company data life

| Surface | Current implementation | Company data touched | Tenant-context plan |
| --- | --- | --- | --- |
| Migration runner (`scripts/migrate-database.ts`, `scripts/migrate.ts`, `scripts/migrate-tenants.ts`) | `migrate-database.ts` loads the numbered `db/migrations/*.sql` files, checks names/checksums, takes a per-database advisory lock and applies pending migrations. `migrate.ts` applies to one `DATABASE_URL` (or `PRODUCTION_DATABASE_URL`). `migrate-tenants.ts` maps the closed binding allowlist to owner connections (`DATABASE_URL`/`DEDICATED_DATABASE_URL`, production variants with `--production`, test variants with `--test`), refuses if two bindings point to the same database, and applies the same migrations to every tenant database. Scripts: `db:migrate:tenants`, `db:migrate:tenants:production`, `db:migrate:tenants:test`. | Schema, `schema_migrations`, roles, policies and indexes for the shared database and every dedicated tenant database. | Implemented in Prompt 4. Dedicated databases receive the same numbered migrations as the shared database, including RLS, connector role, indexes and future settings tables. Because Neon roles are scoped to the branch rather than the database, `0005_connector_role.sql` must handle a role that already exists on the same branch: it checks `rolsuper` and enforces only the attributes a non-superuser database owner may change (it cannot change `SUPERUSER` status). Never edit a migration after it is committed; add a new numbered migration instead. |
| Seed script (`scripts/seed-company.ts`) | Copies demo Stockroom data into a target `orgId` within the shared development/production database, using `set_config('app.tenant_id', $1, true)` in a transaction. | Copies order/customer/product/staging rows for one target company. | Keep the transaction-local tenant setting. For a dedicated-tier company, seed the dedicated database using that database's owner connection and its own tenant context; never copy across databases without an explicit move. Validate `orgId` and never seed a real company from another company's rows by accident. |
| Export, close and delete (planned) | Not implemented yet. | All of a company's Neon rows, KV entries, Durable Objects, queue/workflow state, auth records and audit entries. | Company-life flow: stop new tokens for the company, revoke refresh tokens and consents, block business calls immediately through the per-request membership check, then delete every row for `orgId` from shared Neon (through RLS/reader rules or verified owner cleanup) or wipe the dedicated database, clear its KV prefix and Durable Objects, cancel/contain background work, and prove zero rows remain. Record the closure and who performed it in the audit log. Exports run through the tenant-scoped reader path and stop if any row is not the company's. |
| Backups and restore | Shared Neon database currently has one project/branch backup scope; no per-tenant restore workflow. | All shared companies' rows are in the same backup/PITR timeline. | Treat shared backups as whole-database. For a customer requiring independent restore, retention or region, use the dedicated Neon database/project tier and document its backup/PITR settings. Never restore a whole shared backup into production without isolating the target tenant's rows. |
| Secrets and configuration | `.dev.vars` and `hyperdrive.json` are local and git-ignored; `.dev.vars.example` has placeholders only. Cloudflare secrets hold `BETTER_AUTH_SECRET`. | Connection strings and auth secrets are the keys to company data. | Keep connection strings out of the repo, logs, prompts, docs and tool output. `hyperdrive.json` contains no password; dedicated Hyperdrive IDs are non-secret identifiers, while connection strings stay in Worker secrets/local env. Least-privilege connector roles and cache-disabled Hyperdrive configs apply to every tenant database. |

## 7. Company-life and sign-in decisions

- **Switch company by reconnecting.** A token speaks for one company for its lifetime. `list_my_companies` lists the user's memberships and tells them to reconnect to work in another company. There is no company argument on tools and no server-side switch tool.
- **Removal and demotion take effect on the next request.** The tenant module re-checks the `member` table on every `/mcp` request and reads the current role, closing the window in which an already-issued token still carries an old role.
- **Invitations are accepted on a signed-in page; no email is sent.** The organization plugin's endpoints expect a signed-in browser session, so the MCP tools check the caller's admin role and write through Better Auth's database adapter inside the tenant context. The server sends no email, and this server has no email-verification delivery either, so an account created through this server starts unverified; acceptance requires a signed-in user whose verified email matches the invitation, and only for the invited company. This limitation is recorded here for Prompt 5 and the learner-facing instructions.
- **SSO is per company (optional Prompt 6).** A company admin opens `/sso-provider` while signed in with that company selected and links an OIDC provider. Better Auth's SSO registration endpoint re-checks that the caller is an admin member of the organization before storing the provider in D1 `ssoProvider` with that `organizationId`. On the sign-in page, "Sign in with your company" starts `/api/auth/sign-in/sso` using the work email's domain to find the provider, then redirects to the company's identity provider. On callback, Better Auth's organization provisioning adds the signed-in user to the linked company with the `member` role (`organizationProvisioning.defaultRole: "member"`), unless they are already a member or a pending invitation exists for that email. A company admin can promote someone to admin afterwards; SSO never provisions an admin.
- **How this differs from the Step 4 SSO setup.** In Step 4 (optional Prompt 9), a company registers its own OIDC or SAML provider so staff can sign in with company accounts, and the server keeps its own authorization rules. That baseline server is single-company: the provider is another way to authenticate a user, but it is not bound to an organization and does not provision a company membership. Step 7 adds the SSO plugin to the multi-tenant server, links the provider to a specific organization (`organizationId` on the `ssoProvider` row), and relies on provisioning to give staff the `member` role in that company. The tenant context is still resolved per request from the token and D1 membership table; SSO only decides who the user is and which company membership they receive at sign-in.
- **What happens when someone belongs to two companies.** A person can be a member of two organizations, for example through one company's SSO and an invitation to another. Signing in through company A's provider adds or keeps their membership in A and does not remove or silently switch their membership in B. After SSO sign-in, the `/select-company` page lists both companies; the user chooses one for the connector, and the OAuth consent seals that one `orgId` into the access token. One connection still speaks for one company at a time, with no `switch_company` tool: to use the other company, the user reconnects and chooses it. `list_my_companies` lists both memberships and reminds them to reconnect. Because every `/mcp` request re-checks membership for the token's company, losing membership in either company blocks access for that company on the next request.
- **SSO limitations recorded for Prompt 6.** `trustEmailVerified` is left off, so a new SSO user starts with `emailVerified: false` and Better Auth does not trust an IdP-asserted email flag from an open registration endpoint; they still get their company membership from the provider-bound provisioning. Without domain verification enabled, an existing password account with the same email is not automatically linked to the SSO identity (Better Auth refuses implicit linking with `account not linked`), so existing staff join with their existing account or accept an invitation rather than being auto-linked by email. The new D1 `ssoProvider` table in `migrations/0003_sso.sql` must be applied to the Step 07 auth database before the running server uses SSO; the Vitest schema applies it automatically.
- **Enterprise tier still has one source of identity.** The auth database and token rules are shared; only the business database routing differs by tier.

## 8. Verification plan and results

### 8.1 Baseline before Prompt 3

No application code changes were made for Prompt 2. Prompt 1's setup verification passed:

- `npm run typecheck`
- `npm test` (4 test files, 14 tests)
- `npm run test:db`
- `npm run test:db:matrix`
- `npm run db:check-role`
- `npm run db:check-role:production`
- `npm run check:tenant-queries`

Those checks cover the copied Step 06 behavior, database role/policy checks and the existing tenant-query static checks; they are not yet the Step 07 cross-tenant suite.

### 8.2 Required cross-tenant suite (Prompt 7)

The suite in `test/tenancy/` will create two companies, one shared-tier and one dedicated-tier, and try to cross the line from company A to company B through every surface. At minimum it must cover:

- guessed order IDs and filters;
- another company's resource URIs and prompt arguments once resources/prompts exist;
- another company's KV keys (including `org:<otherOrgId>:settings`);
- a database query with its `WHERE` tenant clause removed, proving forced RLS still blocks cross-tenant rows;
- a user trying to use a company they do not belong to;
- access after membership removal and admin tools after demotion;
- replaying a pagination cursor from another company or user;
- planted bugs that prove the checks can fail, including a missing query filter, a bypassed tenant context and a role that bypasses RLS.

### 8.3 Results

**Prompt 3 (2026-12-25): passed.** `src/tenant.ts` and the per-request guard are in place, and `npm run typecheck` and `npm test` pass (7 test files, 29 tests at this point):
- `test/tenancy/tenant.test.ts` covers context resolution from claims and D1 membership, frozen context, missing/invalid claims, non-members, a removed member's unchanged token claims, a demoted admin calling the admin-only `list_company_members` tool, unknown roles, tier resolver behavior, `tenantKey`, `tenantObjectName`, and `TenantEnvelope` creation/parsing/validation.
- `test/tenancy/tool-inputs.test.ts` verifies that no advertised tool input schema has any company or user identity property and that every tool refuses extra `org_id`, `user_id`, `orgId` or `companyId` arguments with a validation error before running.
- `test/tenancy/auth-guard.test.ts` runs the real Better Auth sign-up, consent, token and `/mcp` flow with an access token: an admin can call `list_company_members`, the same token is refused as a member after demotion, and is refused at `/mcp` with HTTP 403 after the membership row is removed.

**Prompt 4 (2026-12-25): passed.** The tenant registry, router, dedicated Neon database, dedicated Hyperdrive config (query caching disabled) and multi-database migrations are in place:
- `migrations/0002_tenants.sql` was applied to the Step 07 D1 auth database (local and remote) and adds the `tenants` control-plane registry. The same D1 schema is created by the test helper.
- `src/tenant-router.ts` resolves the tier from D1, validates tier/binding pairs strictly, maps the tier through the closed binding allowlist to `HYPERDRIVE` or `HYPERDRIVE_ENTERPRISE`, and returns a frozen `TenantDatabase` handle whose `forTenant` runs the Step 06 transaction-local `set_config('app.tenant_id', $1, true)` against the selected database.
- `src/index.ts` creates the routed handle once per request and passes it to `check_database_connection` and `registerSalesTools`; `src/sales-tools.ts` no longer imports `postgres.ts` or receives a connection string. `scripts/check-tenant-queries.ts` and `test/tenancy/tenant-router.test.ts` reject tier- or binding-aware tool code.
- The same numbered migrations `0001` to `0008` were applied to the shared and dedicated databases in the development, test and production-like branches. A schema parity check found the same 8 migrations, 10 business tables, 10 forced RLS policies and connector grants in all six databases. `npm run db:migrate:tenants`, `npm run db:migrate:tenants:production` and `npm run db:migrate:tenants:test` all reported no pending migrations on a second run.
- `npm run typecheck` passed. `npm test` passed (8 test files, 40 tests, including the new `test/tenancy/tenant-router.test.ts`).
- `npm run check:tenant-queries` passed and detected its planted missing `list_orders` filter, missing business-query `org_id` filter, query outside `forTenant`, and tier-aware tool.
- `npm run test:db`, `npm run test:db:matrix` and `npm run test:db:router` passed. The router check proved a shared-tier tenant reached the shared test database and an enterprise tenant reached the dedicated test database through the same tool code.
- `npm run db:check-role` and `npm run db:check-role:dedicated` passed for the development databases; the production variants also passed. Each found 10 protected business tables with the expected RLS policies and connector grants.
- The 0005 connector-role migration was corrected before this step was committed so it can run on a second database in the same Neon branch, where the role already exists. Already-migrated shared databases had its recorded checksum aligned. Future changes to an applied migration still require a new numbered migration.

**Prompt 5 (2026-12-25): passed.** Company settings, member listing and membership invitations are implemented in the server:
- `db/migrations/0009_company_settings.sql` adds `public.company_settings` (with `org_id`, forced RLS and the same connector role grants) and was applied to the shared and dedicated tenant databases; `scripts/check-tenant-isolation.ts` now covers it as one of the protected business tables, and `describe_schema` (via `src/sales-tools.ts`) lists it as an eleventh schema table.
- `src/company-settings.ts` stores company settings in Neon under the explicit `org_id = $1` filter, defaults missing rows to `DEFAULT_COMPANY_SETTINGS`, and caches the settings in Workers KV under `tenantKey(ctx, "settings")`; `get_company_settings` reads the cache first and `update_company_settings` writes Neon then clears the cache key.
- `src/member-tools.ts` adds `list_my_companies` (lists only the signed-in user's memberships and repeats that another company requires reconnecting), admin-only `update_company_settings`, `invite_member` and `remove_member`. Member writes go through Better Auth's organization database adapter with a fresh admin check on the caller; `remove_member` refuses self-removal and last-admin removal, cancels pending invitations for the target email, deletes the membership and clears the removed user's active-company selection and connector grants.
- Invitation acceptance is a signed-in server page (`GET /accept-invitation?id=...`) plus the Better Auth organization plugin's accept-invitation endpoint. No email is sent; an account created through this server starts unverified, so acceptance requires a signed-in user whose verified email matches the invitation, and only for the invited company.
- Tests: `test/tenancy/member-tools.test.ts` covers `list_my_companies`, the member 403 refusals, self-removal refusal, member removal and invitation creation/cancellation; `test/tenancy/company-settings.test.ts` covers default settings, KV cache read/write/clear and the member refusal on `update_company_settings`; `test/tenancy/auth-guard.test.ts` and `test/tenancy/auth-guard-removed.test.ts` cover the demoted-admin and removed-member `/mcp` refusals; `test/tenancy/invitation-page.test.ts` covers the signed-in invitation page, acceptance for the invited company only, and the wrong-email, unverified-email, expired-invitation, missing-id and signed-out refusals.
- `npm run typecheck` passed, and the full Vitest suite passed (12 files, 64 tests). `npm run check:tenant-queries` passed and detects its planted bugs, including the missing company settings `org_id = $1` filter. `npm run test:db`, `npm run test:db:matrix`, `npm run test:db:router`, `npm run db:check-role` and `npm run db:check-role:dedicated` passed, each covering the 11 protected business tables including `company_settings`.

**Prompt 6 (optional, 2026-12-27): passed.** Per-company SSO is implemented with Better Auth's SSO plugin:
- `@better-auth/sso@1.7.31` was added and `src/auth.ts` now registers `sso({ organizationProvisioning: { defaultRole: "member" } })` beside the organization plugin. `trustEmailVerified` stays off and provider registration uses the default limit.
- `migrations/0003_sso.sql` creates the D1 `ssoProvider` table (`id`, `issuer`, `oidcConfig`, `samlConfig`, `userId`, unique `providerId`, `organizationId`, `domain`) plus indexes on `organizationId` and `userId`, matching Better Auth's generated SQLite schema. It is applied by `test/tenancy/test-schema.ts` and `test/auth-flow.test.ts`; apply the same file to the Step 07 D1 auth database before using SSO on a running server.
- `src/index.ts` adds the admin-only `GET /sso-provider` page, and `src/auth-pages.ts` adds the provider-linking form and the company SSO form on `/sign-in` and `/sign-up`. The form posts to Better Auth's `/api/auth/sso/register`; the plugin checks the signed-in caller's membership and admin role for the chosen company before storing the provider row with `organizationId`.
- `test/tenancy/sso.test.ts` (8 tests) covers the signed-out 401, the admin provider page, the member 403 on that page, admin provider registration and stored `organizationId`/OIDC config/redirect URI, non-admin 403 and non-member 400 registration refusals, an end-to-end mocked OIDC sign-in that provisions a new staff user with the `member` role and lands on `/select-company`, and a user in two companies seeing both companies and selecting the second. `test/auth-flow.test.ts` now expects the extra SSO form on the sign-in page (three hidden OAuth-query fields).
- `npm run typecheck` passed; the full Vitest suite passed (13 files, 72 tests); `npm run check:tenant-queries` passed and still detects its planted bugs. No Neon business schema changed, so no `db/migrations` file or business isolation check changed for Prompt 6.

**Status: completed for Prompt 7 (cross-tenant suite).** The full cross-tenant suite in `test/tenancy/cross-tenant.test.ts` creates two companies (one shared-tier, one enterprise-tier) and verifies that company A cannot reach company B through any surface. All 17 tests pass:

- `test/tenancy/cross-tenant.test.ts` passes all 17 tests (89 total Vitest suite passes, 14 files)
- Cross-tenant tool matrix: all tools (list_orders, answer_business_question, compare_designs, get_sales_summary, create_order, get_company_settings, update_company_settings, list_company_members, list_my_companies, invite_member, remove_member, describe_schema, check_database_connection) properly isolate company data
- KV isolation: `org:<otherOrgId>:settings` is read-only through `tenantKey(ctx, "settings")`; guessed keys produce validation errors; member role cannot update settings (403)
- No resources/prompts are registered; `resources/list`, `prompts/list`, `resources/read`, `prompts/get` all return 404 "Method not found"
- Row-level security: queries without `WHERE org_id = $1` return rows from both companies; queries with the filter return only the company's rows; writes for another company are refused with SQLSTATE 42501
- Company switching: `resolveTenantContext` refuses `not_a_member` for non-member org access; no `switch_company` tool exists
- Removal and demotion: removed members and demoted admins get 403 on admin tools; old claims are closed on the next request
- Pagination cursors: versioned HMAC-SHA256-signed tokens bound to `orgId`, `userId`, `orderDate`, `orderId`; cross-tenant or cross-user replay fails verification before querying; legacy base64 payloads also fail
- Planted bugs: `assertTenantQueries` and `assertCompanySettingsQueryRules` detect missing tenant filters, queries outside `forTenant`, tier-aware tools, and missing `org_id = $1` filters in company settings

**Prompt 7 (2026-12-27): completed.** The cross-tenant suite verifies all Prompt 7 surfaces for shared and enterprise tiers. See section 8.3 for details.

**Prompt 8 (deployed dual-company verification, 2026-12-31): passed.** The deployed server at `https://learn-mcp-step-07.dasging-dude.workers.dev/mcp` was checked with two live companies, one on each tier:

- **Northwind Traders** (`haeVpwrifh34gWnBsNGwuF6lXIyJAWZx`) is registered in the D1 `tenants` registry as `shared` / `HYPERDRIVE`, and its data lives in the shared production Neon database (24 orders in 2025, 8 customers, settings USD / fiscal year starting January / threshold 500).
- **Contoso Retail** (`xrt6QnVh7R2rGxQR91BBg6zYCpz85Qa1`) is registered as `enterprise` / `HYPERDRIVE_ENTERPRISE`, and its data lives in the dedicated production Neon database (`step07_dedicated`, 24 orders in 2026, UK customers such as Emily Watson, revenue 3,288.30, settings GBP / fiscal year starting April / threshold 1,500).
- Each company has its own admin user. In **Claude**, the Northwind user called `list_my_companies`, `get_company_settings`, `get_sales_summary` and `list_orders`; all four calls succeeded and returned only Northwind Traders, its settings and its 2025 orders. A follow-up `list_orders` call with `orgId` set to Contoso Retail's company ID was rejected before any query ran: `Input validation error: Invalid arguments for tool list_orders: Unrecognized key: "orgId"`. Screenshots: `claude.png` and `claude-cross-company.png`.
- In **ChatGPT**, the Contoso user's four calls succeeded and returned only Contoso Retail (`list_my_companies`: 1 company, role admin). A follow-up `list_orders` call with `orgId` set to Northwind Traders' company ID was rejected before any order was read: `Additional properties are not allowed ('orgId' was unexpected)` with `'additionalProperties': false`. Screenshots: `chatgpt.png` and `chatgpt-cross-company.png`.
- Both clients therefore showed a user seeing only their own company's data, and a cross-company attempt refused at input validation because no tool accepts a company or user ID.
