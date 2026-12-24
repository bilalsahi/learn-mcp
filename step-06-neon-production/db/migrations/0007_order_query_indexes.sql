CREATE INDEX orders_org_date_page_idx
  ON public.orders (org_id, order_date DESC, order_id DESC);

CREATE INDEX order_items_org_product_order_idx
  ON public.order_items (org_id, product_sku, order_id);

CREATE INDEX flat_sales_org_date_idx
  ON staging.flat_sales (org_id, order_date DESC);
