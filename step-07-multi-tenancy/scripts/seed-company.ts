import { withPostgresClient } from "../src/postgres.ts";

const demoOrgId = "demo-stockroom";
const useProduction = process.argv.includes("--production");
const targetOrgId = process.argv.slice(2).find((argument) => argument !== "--production")?.trim();
const seedDatabaseUrl = useProduction
  ? process.env.PRODUCTION_DATABASE_URL
  : process.env.DATABASE_URL;

if (!targetOrgId) {
  throw new Error(
    useProduction
      ? "Pass the signed-in company's org ID: npm run db:seed:production -- <org-id>"
      : "Pass the signed-in company's org ID: npm run db:seed -- <org-id>"
  );
}

if (targetOrgId === demoOrgId || targetOrgId.length > 255) {
  throw new Error("Pass a valid company org ID other than the demo company.");
}

if (!seedDatabaseUrl) {
  throw new Error(
    useProduction
      ? "Set PRODUCTION_DATABASE_URL to the production branch owner connection before seeding production."
      : "Set DATABASE_URL to the development branch owner connection before seeding."
  );
}

await withPostgresClient(seedDatabaseUrl, async (client) => {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [demoOrgId]);
    const categories = await client.query<{
      category_id: string;
      category_name: string;
    }>(
      `SELECT category_id, category_name
       FROM public.categories
       WHERE org_id = $1`,
      [demoOrgId]
    );
    const customers = await client.query<{
      customer_id: string;
      customer_name: string;
      customer_email: string;
      customer_city: string;
    }>(
      `SELECT customer_id, customer_name, customer_email, customer_city
       FROM public.customers
       WHERE org_id = $1`,
      [demoOrgId]
    );
    const products = await client.query<{
      product_sku: string;
      product_name: string;
      category_id: string;
      catalog_price: string;
    }>(
      `SELECT product_sku, product_name, category_id, catalog_price::text AS catalog_price
       FROM public.products
       WHERE org_id = $1`,
      [demoOrgId]
    );
    const orders = await client.query<{
      order_id: string;
      order_date: string;
      customer_id: string;
    }>(
      `SELECT order_id, order_date::text AS order_date, customer_id
       FROM public.orders
       WHERE org_id = $1`,
      [demoOrgId]
    );
    const items = await client.query<{
      order_id: string;
      product_sku: string;
      quantity: number;
      unit_price: string;
    }>(
      `SELECT order_id, product_sku, quantity, unit_price::text AS unit_price
       FROM public.order_items
       WHERE org_id = $1`,
      [demoOrgId]
    );
    const flatSales = await client.query<{
      flat_sales_id: number;
      order_ref: string;
      order_date: string;
      customer_ref: string;
      customer_name: string;
      customer_email: string;
      customer_city: string;
      product_sku: string;
      product_name: string;
      product_category: string;
      unit_price: string;
      quantity: number;
    }>(
      `SELECT flat_sales_id, order_ref, order_date::text AS order_date,
              customer_ref, customer_name, customer_email, customer_city,
              product_sku, product_name, product_category,
              unit_price::text AS unit_price, quantity
       FROM staging.flat_sales
       WHERE org_id = $1
       ORDER BY flat_sales_id`,
      [demoOrgId]
    );
    const sales1nf = await client.query<{
      source_flat_sales_id: number;
      line_position: number;
      order_ref: string;
      order_date: string;
      customer_ref: string;
      customer_name: string;
      customer_email: string;
      customer_city: string;
      product_sku: string;
      product_name: string;
      product_category: string;
      unit_price: string;
      quantity: number;
    }>(
      `SELECT source_flat_sales_id, line_position, order_ref, order_date::text AS order_date,
              customer_ref, customer_name, customer_email, customer_city,
              product_sku, product_name, product_category,
              unit_price::text AS unit_price, quantity
       FROM staging.sales_1nf
       WHERE org_id = $1`,
      [demoOrgId]
    );
    const orders2nf = await client.query<{
      order_id: string;
      order_date: string;
      customer_ref: string;
      customer_name: string;
      customer_email: string;
      customer_city: string;
    }>(
      `SELECT order_id, order_date::text AS order_date, customer_ref,
              customer_name, customer_email, customer_city
       FROM staging.orders_2nf
       WHERE org_id = $1`,
      [demoOrgId]
    );
    const products2nf = await client.query<{
      product_sku: string;
      product_name: string;
      category_id: string;
      category_name: string;
      catalog_price: string;
    }>(
      `SELECT product_sku, product_name, category_id, category_name,
              catalog_price::text AS catalog_price
       FROM staging.products_2nf
       WHERE org_id = $1`,
      [demoOrgId]
    );
    const items2nf = await client.query<{
      order_id: string;
      product_sku: string;
      quantity: number;
      unit_price: string;
    }>(
      `SELECT order_id, product_sku, quantity, unit_price::text AS unit_price
       FROM staging.order_items_2nf
       WHERE org_id = $1`,
      [demoOrgId]
    );

    if (orders.rowCount === 0 || flatSales.rowCount === 0) {
      throw new Error("Demo sales data is missing; apply the database migrations first.");
    }

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    const targetHasData = await client.query<{ has_data: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM public.customers WHERE org_id = $1
         UNION ALL SELECT 1 FROM public.categories WHERE org_id = $1
         UNION ALL SELECT 1 FROM public.products WHERE org_id = $1
         UNION ALL SELECT 1 FROM public.orders WHERE org_id = $1
         UNION ALL SELECT 1 FROM public.order_items WHERE org_id = $1
         UNION ALL SELECT 1 FROM staging.flat_sales WHERE org_id = $1
         UNION ALL SELECT 1 FROM staging.sales_1nf WHERE org_id = $1
         UNION ALL SELECT 1 FROM staging.orders_2nf WHERE org_id = $1
         UNION ALL SELECT 1 FROM staging.products_2nf WHERE org_id = $1
         UNION ALL SELECT 1 FROM staging.order_items_2nf WHERE org_id = $1
       ) AS has_data`,
      [targetOrgId]
    );
    if (targetHasData.rows[0]?.has_data) {
      throw new Error("The target company already has sales data; refusing to merge or overwrite it.");
    }

    for (const row of categories.rows) {
      await client.query(
        "INSERT INTO public.categories (org_id, category_id, category_name) VALUES ($1, $2, $3)",
        [targetOrgId, row.category_id, row.category_name]
      );
    }
    for (const row of customers.rows) {
      await client.query(
        `INSERT INTO public.customers
           (org_id, customer_id, customer_name, customer_email, customer_city)
         VALUES ($1, $2, $3, $4, $5)`,
        [targetOrgId, row.customer_id, row.customer_name, row.customer_email, row.customer_city]
      );
    }
    for (const row of products.rows) {
      await client.query(
        `INSERT INTO public.products
           (org_id, product_sku, product_name, category_id, catalog_price)
         VALUES ($1, $2, $3, $4, $5::numeric)`,
        [targetOrgId, row.product_sku, row.product_name, row.category_id, row.catalog_price]
      );
    }
    for (const row of orders.rows) {
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
         VALUES ($1, $2, $3::date, $4)`,
        [targetOrgId, row.order_id, row.order_date, row.customer_id]
      );
    }
    for (const row of items.rows) {
      await client.query(
        `INSERT INTO public.order_items
           (org_id, order_id, product_sku, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5::numeric)`,
        [targetOrgId, row.order_id, row.product_sku, row.quantity, row.unit_price]
      );
    }

    const flatIdMap = new Map<number, number>();
    for (const row of flatSales.rows) {
      const inserted = await client.query<{ flat_sales_id: number }>(
        `INSERT INTO staging.flat_sales (
           org_id, order_ref, order_date, customer_ref, customer_name,
           customer_email, customer_city, product_sku, product_name,
           product_category, unit_price, quantity
         )
         VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11::numeric, $12)
         RETURNING flat_sales_id`,
        [
          targetOrgId,
          row.order_ref,
          row.order_date,
          row.customer_ref,
          row.customer_name,
          row.customer_email,
          row.customer_city,
          row.product_sku,
          row.product_name,
          row.product_category,
          row.unit_price,
          row.quantity
        ]
      );
      const newId = inserted.rows[0]?.flat_sales_id;
      if (newId === undefined) {
        throw new Error("A copied flat sales row did not return its new identity.");
      }
      flatIdMap.set(row.flat_sales_id, newId);
    }
    for (const row of sales1nf.rows) {
      const sourceId = flatIdMap.get(row.source_flat_sales_id);
      if (sourceId === undefined) {
        throw new Error("A normalized sales row has no copied flat sales source.");
      }
      await client.query(
        `INSERT INTO staging.sales_1nf (
           org_id, source_flat_sales_id, line_position, order_ref, order_date,
           customer_ref, customer_name, customer_email, customer_city,
           product_sku, product_name, product_category, unit_price, quantity
         )
         VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12, $13::numeric, $14)`,
        [
          targetOrgId,
          sourceId,
          row.line_position,
          row.order_ref,
          row.order_date,
          row.customer_ref,
          row.customer_name,
          row.customer_email,
          row.customer_city,
          row.product_sku,
          row.product_name,
          row.product_category,
          row.unit_price,
          row.quantity
        ]
      );
    }
    for (const row of orders2nf.rows) {
      await client.query(
        `INSERT INTO staging.orders_2nf
           (org_id, order_id, order_date, customer_ref, customer_name, customer_email, customer_city)
         VALUES ($1, $2, $3::date, $4, $5, $6, $7)`,
        [
          targetOrgId,
          row.order_id,
          row.order_date,
          row.customer_ref,
          row.customer_name,
          row.customer_email,
          row.customer_city
        ]
      );
    }
    for (const row of products2nf.rows) {
      await client.query(
        `INSERT INTO staging.products_2nf
           (org_id, product_sku, product_name, category_id, category_name, catalog_price)
         VALUES ($1, $2, $3, $4, $5, $6::numeric)`,
        [
          targetOrgId,
          row.product_sku,
          row.product_name,
          row.category_id,
          row.category_name,
          row.catalog_price
        ]
      );
    }
    for (const row of items2nf.rows) {
      await client.query(
        `INSERT INTO staging.order_items_2nf
           (org_id, order_id, product_sku, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5::numeric)`,
        [targetOrgId, row.order_id, row.product_sku, row.quantity, row.unit_price]
      );
    }

    await client.query("COMMIT");
    console.log(
      `Copied demo sales to ${targetOrgId}: ${customers.rowCount} customers, ${categories.rowCount} categories, ${products.rowCount} products, ${orders.rowCount} orders, ${items.rowCount} order items, ${flatSales.rowCount} flat rows and ${sales1nf.rowCount} normalized 1NF rows.`
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
});
