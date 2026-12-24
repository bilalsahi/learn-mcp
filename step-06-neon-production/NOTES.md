Live MCP server URL: https://learn-mcp-step-06.dasging-dude.workers.dev/mcp

# Step 06: Production data tools on Neon

## Which check catches which planted bug

1. **A policy whose `WITH CHECK` is `true`** → caught by the data matrix
   (`npm run test:db:matrix`). The matrix temporarily changes the
   `tenant_isolation` policy on `public.orders` to `WITH CHECK (true)`, then
   tries to insert an order for company B while the transaction is set to
   company A. The insert succeeds, so the matrix fails with "The connector
   inserted an order for another company." The script restores the real policy
   in a `finally` block.

2. **A query outside `forTenant`** → caught by the data matrix. The matrix
   simulates a tool query that has the right `WHERE org_id = $1` filter but runs
   without `set_config('app.tenant_id', $1, true)`. Because the policy fails
   closed (`current_setting(..., true)` returns null), the query returns no
   rows, so the matrix's check that company A sees its own order fails.

3. **A tool query with no `org_id` in its `WHERE` clause** → **not** caught by
   the data matrix. Row-level security adds the tenant filter itself, so the
   query still returns only company A's rows and the matrix passes. It is caught
   by the query check (`npm run check:tenant-queries`), which fails when any
   business query template is missing its `org_id = $1` filter, when the
   `list_orders` condition list loses `o.org_id = $1`, or when a tool does not
   use `forTenant`. The script self-tests by planting each of those bugs in a
   copy of the source and confirming the check rejects it.

The role check (`npm run db:check-role`, and `db:check-role:production` for the
production branch) is separate: it checks that the connector role has no
`BYPASSRLS`, that every business table has RLS enabled and forced with one
policy for all roles using the same `USING` and `WITH CHECK`, that neither the
connector nor the table owner can `TRUNCATE`, and that the connector cannot
reach a `SECURITY DEFINER` function, a non-`security_invoker` view or a
materialized view.

The owner scripts that read or write business rows (`seed-company.ts` and the
matrix seed/cleanup) call `set_config('app.tenant_id', $1, true)` in their
transaction too, because forced RLS applies to the table owner as well.

## Reflection

**What I learned:** the company must be set per transaction with `set_config('app.tenant_id', $1, true)` and every business table needs forced row-level security for all roles with matching `USING` and `WITH CHECK`, so a missing setting or filter fails closed in the database instead of relying on tool code.
**What was hard and how I got past it:** understanding why the data matrix still passed when a query had no `org_id` filter, because row-level security hid the other company's rows anyway. I got past it by adding `check-tenant-queries.ts`, which inspects every query and tool for the tenant filter and `forTenant`, and proves it catches the planted bug.
**What I will learn next on my own:** read how PostgreSQL applies row-level security to views, `security_invoker` and `SECURITY DEFINER` functions in the PostgreSQL row security docs, then revisit lesson 19.10 before starting Step 07 on multi-tenancy.
