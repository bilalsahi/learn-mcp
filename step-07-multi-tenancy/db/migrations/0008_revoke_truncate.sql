-- RLS does not apply to TRUNCATE, so remove that privilege from every role
-- that can reach a business table: the connector role, PUBLIC, and each
-- table's owner (the migration/seed role).
DO $$
DECLARE
  business_table record;
BEGIN
  FOR business_table IN
    SELECT namespace.nspname AS schema_name,
           relation.relname AS table_name,
           pg_get_userbyid(relation.relowner) AS owner_name
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname IN ('public', 'staging')
      AND relation.relkind = 'r'
      AND EXISTS (
        SELECT 1
        FROM pg_attribute AS column_info
        WHERE column_info.attrelid = relation.oid
          AND column_info.attname = 'org_id'
          AND column_info.attnum > 0
          AND NOT column_info.attisdropped
      )
  LOOP
    EXECUTE format(
      'REVOKE TRUNCATE ON %I.%I FROM PUBLIC, learn_mcp_connector, %I',
      business_table.schema_name,
      business_table.table_name,
      business_table.owner_name
    );
  END LOOP;
END
$$;
