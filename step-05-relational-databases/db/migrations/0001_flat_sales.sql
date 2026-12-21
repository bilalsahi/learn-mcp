CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  flat_sales_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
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
  quantity integer NOT NULL CHECK (quantity > 0)
);

WITH customers (customer_number, customer_ref, customer_name, customer_email, customer_city) AS (
  VALUES
    (1, 'CUST-001', 'Amina Shah', 'amina.shah@example.com', 'Lahore'),
    (2, 'CUST-002', 'Bilal Ahmed', 'bilal.ahmed@example.com', 'Karachi'),
    (3, 'CUST-003', 'Sana Malik', 'sana.malik@example.com', 'Islamabad'),
    (4, 'CUST-004', 'Hamza Khan', 'hamza.khan@example.com', 'Faisalabad'),
    (5, 'CUST-005', 'Noor Hassan', 'noor.hassan@example.com', 'Rawalpindi'),
    (6, 'CUST-006', 'Zara Iqbal', 'zara.iqbal@example.com', 'Multan'),
    (7, 'CUST-007', 'Usman Ali', 'usman.ali@example.com', 'Peshawar'),
    (8, 'CUST-008', 'Maryam Raza', 'maryam.raza@example.com', 'Quetta')
),
products (product_number, product_sku, product_name, product_category, unit_price) AS (
  VALUES
    (1, 'LBL-100', 'Thermal label roll', 'Shipping supplies', 18.50::numeric),
    (2, 'TAPE-50', 'Packing tape', 'Shipping supplies', 4.25::numeric),
    (3, 'BOX-M', 'Medium shipping carton', 'Packaging', 2.10::numeric),
    (4, 'PAPER-A4', 'A4 copy paper', 'Office supplies', 6.80::numeric),
    (5, 'PEN-BLUE', 'Blue ballpoint pens', 'Office supplies', 3.75::numeric),
    (6, 'INK-220', 'Printer ink cartridge', 'Electronics', 32.00::numeric),
    (7, 'BUBBLE-20', 'Bubble wrap roll', 'Packaging', 12.40::numeric),
    (8, 'TONER-77', 'Laser toner cartridge', 'Electronics', 68.00::numeric)
),
sales_lines AS (
  SELECT line_no
  FROM generate_series(0, 47) AS series(line_no)
)
INSERT INTO staging.flat_sales (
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
  'SO-2025-' || lpad((sales_lines.line_no / 2 + 1)::text, 4, '0'),
  DATE '2025-01-01' + ((sales_lines.line_no / 2) * 15),
  customers.customer_ref,
  customers.customer_name,
  customers.customer_email,
  customers.customer_city,
  CASE
    WHEN sales_lines.line_no IN (7, 19, 31, 43) THEN 'LBL-100;TAPE-50'
    ELSE products.product_sku
  END,
  CASE
    WHEN sales_lines.line_no IN (7, 19, 31, 43)
      THEN 'Thermal label roll; packing tape'
    ELSE products.product_name
  END,
  CASE
    WHEN sales_lines.line_no IN (7, 19, 31, 43)
      THEN 'Shipping supplies; Shipping supplies'
    ELSE products.product_category
  END,
  CASE
    WHEN sales_lines.line_no IN (7, 19, 31, 43) THEN 22.75
    ELSE products.unit_price
  END,
  CASE
    WHEN sales_lines.line_no IN (7, 19, 31, 43) THEN 1
    ELSE (sales_lines.line_no % 5) + 1
  END
FROM sales_lines
JOIN customers
  ON customers.customer_number = ((sales_lines.line_no / 2) % 8) + 1
JOIN products
  ON products.product_number = ((sales_lines.line_no * 3) % 8) + 1;
