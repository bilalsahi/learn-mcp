-- Per-company business settings live in Neon under the same forced row-level
-- security as every other business table. The tool handlers cache a copy in
-- Workers KV under org:<orgId>:settings and clear that key after an update.
CREATE TABLE public.company_settings (
  org_id text NOT NULL PRIMARY KEY,
  currency text NOT NULL DEFAULT 'USD'
    CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer NOT NULL DEFAULT 1
    CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold numeric(12, 2) NOT NULL DEFAULT 0
    CHECK (sales_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.company_settings
  TO learn_mcp_connector;

DO $$
DECLARE
  owner_name text;
BEGIN
  SELECT pg_get_userbyid(relation.relowner)
  INTO owner_name
  FROM pg_class AS relation
  WHERE relation.oid = 'public.company_settings'::regclass;

  EXECUTE format(
    'REVOKE TRUNCATE ON public.company_settings FROM PUBLIC, learn_mcp_connector, %I',
    owner_name
  );
END
$$;
