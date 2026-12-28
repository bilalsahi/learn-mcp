CREATE TABLE staging.orders_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_ref text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.products_2nf (
  org_id text NOT NULL,
  product_sku text NOT NULL,
  product_name text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL,
  catalog_price numeric(10, 2) NOT NULL CHECK (catalog_price >= 0),
  PRIMARY KEY (org_id, product_sku)
);

CREATE TABLE staging.order_items_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  product_sku text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_sku),
  FOREIGN KEY (org_id, order_id)
    REFERENCES staging.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_sku)
    REFERENCES staging.products_2nf (org_id, product_sku)
);

INSERT INTO staging.orders_2nf (
  org_id,
  order_id,
  order_date,
  customer_ref,
  customer_name,
  customer_email,
  customer_city
)
SELECT DISTINCT
  org_id,
  order_ref,
  order_date,
  customer_ref,
  customer_name,
  customer_email,
  customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf (
  org_id,
  product_sku,
  product_name,
  category_id,
  category_name,
  catalog_price
)
SELECT
  org_id,
  product_sku,
  min(product_name),
  CASE min(product_category)
    WHEN 'Shipping supplies' THEN 'CAT-SHIPPING'
    WHEN 'Packaging' THEN 'CAT-PACKAGING'
    WHEN 'Office supplies' THEN 'CAT-OFFICE'
    WHEN 'Electronics' THEN 'CAT-ELECTRONICS'
  END,
  min(product_category),
  min(unit_price)
FROM staging.sales_1nf
GROUP BY org_id, product_sku;

INSERT INTO staging.order_items_2nf (
  org_id,
  order_id,
  product_sku,
  quantity,
  unit_price
)
SELECT
  org_id,
  order_ref,
  product_sku,
  quantity,
  unit_price
FROM staging.sales_1nf;
