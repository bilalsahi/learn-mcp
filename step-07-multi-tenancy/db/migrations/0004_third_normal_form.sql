DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM staging.orders_2nf
    GROUP BY org_id, customer_ref
    HAVING count(DISTINCT (customer_name, customer_email, customer_city)) > 1
  ) THEN
    RAISE EXCEPTION 'Customer details disagree across orders; resolve the update anomaly before normalizing.';
  END IF;
END
$$;

CREATE TABLE public.customers (
  org_id text NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL CHECK (length(btrim(customer_name)) > 0),
  customer_email text NOT NULL CHECK (position('@' IN customer_email) > 1),
  customer_city text NOT NULL CHECK (length(btrim(customer_city)) > 0),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, customer_email)
);

CREATE TABLE public.categories (
  org_id text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL CHECK (length(btrim(category_name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, category_name)
);

CREATE TABLE public.products (
  org_id text NOT NULL,
  product_sku text NOT NULL,
  product_name text NOT NULL CHECK (length(btrim(product_name)) > 0),
  category_id text NOT NULL,
  catalog_price numeric(10, 2) NOT NULL CHECK (catalog_price >= 0),
  PRIMARY KEY (org_id, product_sku),
  FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_id text NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
  org_id text NOT NULL,
  order_id text NOT NULL,
  product_sku text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_sku),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_sku)
    REFERENCES public.products (org_id, product_sku)
);

COMMENT ON COLUMN public.order_items.unit_price IS
  'Sale-time price snapshot; catalog price changes must not rewrite history.';

INSERT INTO public.customers (
  org_id,
  customer_id,
  customer_name,
  customer_email,
  customer_city
)
SELECT
  org_id,
  customer_ref,
  min(customer_name),
  min(customer_email),
  min(customer_city)
FROM staging.orders_2nf
GROUP BY org_id, customer_ref;

INSERT INTO public.categories (org_id, category_id, category_name)
SELECT DISTINCT org_id, category_id, category_name
FROM staging.products_2nf;

INSERT INTO public.products (
  org_id,
  product_sku,
  product_name,
  category_id,
  catalog_price
)
SELECT
  org_id,
  product_sku,
  product_name,
  category_id,
  catalog_price
FROM staging.products_2nf;

INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
SELECT org_id, order_id, order_date, customer_ref
FROM staging.orders_2nf;

INSERT INTO public.order_items (
  org_id,
  order_id,
  product_sku,
  quantity,
  unit_price
)
SELECT org_id, order_id, product_sku, quantity, unit_price
FROM staging.order_items_2nf;
