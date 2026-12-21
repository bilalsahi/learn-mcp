import { withPostgresClient } from "../src/postgres.ts";

const demoOrgId = "demo-stockroom";
const targetOrgId = process.argv[2]?.trim();

if (!targetOrgId) {
  throw new Error("Pass the signed-in company's org ID: npm run db:seed -- <org-id>");
}

if (targetOrgId === demoOrgId || targetOrgId.length > 255) {
  throw new Error("Pass a valid company org ID other than the demo company.");
}

await withPostgresClient(process.env.DATABASE_URL, async (client) => {
  await client.query("BEGIN");
  try {
    const targetHasData = await client.query<{ has_data: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM public.customers WHERE org_id = $1
         UNION ALL
         SELECT 1 FROM public.categories WHERE org_id = $1
         UNION ALL
         SELECT 1 FROM public.products WHERE org_id = $1
         UNION ALL
         SELECT 1 FROM public.orders WHERE org_id = $1
         UNION ALL
         SELECT 1 FROM public.order_items WHERE org_id = $1
         UNION ALL
         SELECT 1 FROM staging.flat_sales WHERE org_id = $1
       ) AS has_data`,
      [targetOrgId]
    );
    if (targetHasData.rows[0]?.has_data) {
      throw new Error("The target company already has sales data; refusing to merge or overwrite it.");
    }

    const demoHasData = await client.query<{ has_data: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM public.orders WHERE org_id = $1) AS has_data",
      [demoOrgId]
    );
    if (!demoHasData.rows[0]?.has_data) {
      throw new Error("Demo sales data is missing; apply the database migrations first.");
    }

    const categories = await client.query(
      `INSERT INTO public.categories (org_id, category_id, category_name)
       SELECT $1, category_id, category_name
       FROM public.categories
       WHERE org_id = $2`,
      [targetOrgId, demoOrgId]
    );
    const customers = await client.query(
      `INSERT INTO public.customers (
         org_id, customer_id, customer_name, customer_email, customer_city
       )
       SELECT $1, customer_id, customer_name, customer_email, customer_city
       FROM public.customers
       WHERE org_id = $2`,
      [targetOrgId, demoOrgId]
    );
    const products = await client.query(
      `INSERT INTO public.products (
         org_id, product_sku, product_name, category_id, catalog_price
       )
       SELECT $1, product_sku, product_name, category_id, catalog_price
       FROM public.products
       WHERE org_id = $2`,
      [targetOrgId, demoOrgId]
    );
    const orders = await client.query(
      `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
       SELECT $1, order_id, order_date, customer_id
       FROM public.orders
       WHERE org_id = $2`,
      [targetOrgId, demoOrgId]
    );
    const items = await client.query(
      `INSERT INTO public.order_items (
         org_id, order_id, product_sku, quantity, unit_price
       )
       SELECT $1, order_id, product_sku, quantity, unit_price
       FROM public.order_items
       WHERE org_id = $2`,
      [targetOrgId, demoOrgId]
    );
    const flatSales = await client.query(
      `INSERT INTO staging.flat_sales (
         org_id, order_ref, order_date, customer_ref, customer_name,
         customer_email, customer_city, product_sku, product_name,
         product_category, unit_price, quantity
       )
       SELECT
         $1, order_ref, order_date, customer_ref, customer_name,
         customer_email, customer_city, product_sku, product_name,
         product_category, unit_price, quantity
       FROM staging.flat_sales
       WHERE org_id = $2`,
      [targetOrgId, demoOrgId]
    );

    await client.query("COMMIT");
    console.log(
      `Copied demo sales to ${targetOrgId}: ${customers.rowCount} customers, ${categories.rowCount} categories, ${products.rowCount} products, ${orders.rowCount} orders, ${items.rowCount} order items, ${flatSales.rowCount} flat rows.`
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
});
