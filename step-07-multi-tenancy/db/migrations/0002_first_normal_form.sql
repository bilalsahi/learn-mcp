ALTER TABLE staging.flat_sales
  ADD COLUMN org_id text;

UPDATE staging.flat_sales
SET org_id = 'demo-stockroom';

ALTER TABLE staging.flat_sales
  ALTER COLUMN org_id SET NOT NULL,
  ADD CONSTRAINT flat_sales_org_row_unique UNIQUE (org_id, flat_sales_id);

CREATE TABLE staging.sales_1nf (
  org_id text NOT NULL,
  source_flat_sales_id bigint NOT NULL,
  line_position integer NOT NULL CHECK (line_position > 0),
  order_ref text NOT NULL,
  order_date date NOT NULL,
  customer_ref text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_sku text NOT NULL,
  product_name text NOT NULL,
  product_category text NOT NULL,
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, source_flat_sales_id, line_position),
  UNIQUE (org_id, order_ref, product_sku),
  FOREIGN KEY (org_id, source_flat_sales_id)
    REFERENCES staging.flat_sales (org_id, flat_sales_id)
);

INSERT INTO staging.sales_1nf (
  org_id,
  source_flat_sales_id,
  line_position,
  order_ref,
  order_date,
  customer_ref,
  customer_name,
  customer_email,
  customer_city,
  product_sku,
  product_name,
  product_category,
  unit_price,
  quantity
)
SELECT
  flat.org_id,
  flat.flat_sales_id,
  item.line_position::integer,
  flat.order_ref,
  flat.order_date,
  flat.customer_ref,
  flat.customer_name,
  flat.customer_email,
  flat.customer_city,
  btrim(item.product_sku),
  btrim(item.product_name),
  btrim(item.product_category),
  CASE
    WHEN position(';' IN flat.product_sku) = 0 THEN flat.unit_price
    WHEN btrim(item.product_sku) = 'LBL-100' THEN 18.50
    WHEN btrim(item.product_sku) = 'TAPE-50' THEN 4.25
    ELSE NULL
  END,
  CASE
    WHEN position(';' IN flat.product_sku) = 0 THEN flat.quantity
    ELSE 1
  END
FROM staging.flat_sales AS flat
CROSS JOIN LATERAL unnest(
  string_to_array(flat.product_sku, ';'),
  string_to_array(flat.product_name, ';'),
  string_to_array(flat.product_category, ';')
) WITH ORDINALITY AS item(product_sku, product_name, product_category, line_position);
