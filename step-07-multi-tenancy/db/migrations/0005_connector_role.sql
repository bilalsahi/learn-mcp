DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = 'learn_mcp_connector'
  ) THEN
    CREATE ROLE learn_mcp_connector
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  ELSE
    -- PostgreSQL lets only a superuser change SUPERUSER status, even to
    -- NOSUPERUSER, and Neon's neondb_owner is not a superuser. Refuse to
    -- continue if the existing connector role has been made superuser, then
    -- enforce the least-privilege attributes a database owner may change.
    IF EXISTS (
      SELECT 1
      FROM pg_roles
      WHERE rolname = 'learn_mcp_connector'
        AND rolsuper
    ) THEN
      RAISE EXCEPTION 'Role learn_mcp_connector must not be a superuser.';
    END IF;
    ALTER ROLE learn_mcp_connector
      LOGIN
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public, staging TO learn_mcp_connector;
REVOKE CREATE ON SCHEMA public, staging FROM PUBLIC, learn_mcp_connector;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.customers, public.categories, public.products, public.orders, public.order_items
  TO learn_mcp_connector;
GRANT SELECT
  ON staging.flat_sales,
     staging.sales_1nf,
     staging.orders_2nf,
     staging.products_2nf,
     staging.order_items_2nf
  TO learn_mcp_connector;
REVOKE TRUNCATE
  ON public.customers, public.categories, public.products, public.orders, public.order_items
  FROM learn_mcp_connector;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging
  FROM PUBLIC, learn_mcp_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
