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
    ALTER ROLE learn_mcp_connector
      LOGIN
      NOSUPERUSER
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
