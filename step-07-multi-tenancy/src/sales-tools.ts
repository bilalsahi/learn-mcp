import { type McpServer } from "@modelcontextprotocol/server";
import { type Client } from "pg";
import { z } from "zod";
import type { TenantContext } from "./tenant.js";
import type { TenantDatabase } from "./tenant-router.js";

const publicTables = ["customers", "categories", "products", "orders", "order_items", "company_settings"];
const stagingTables = [
  "flat_sales",
  "sales_1nf",
  "orders_2nf",
  "products_2nf",
  "order_items_2nf"
];

const businessQuestionSchema = z.enum([
  "monthly_revenue",
  "top_products",
  "top_customers",
  "revenue_by_category",
  "orders_by_city",
  "average_order_value",
  "daily_revenue",
  "units_sold_by_product",
  "order_count",
  "largest_orders"
]);

type BusinessQuestion = z.infer<typeof businessQuestionSchema>;

const summaryQuestionByGroup = {
  month: "monthly_revenue",
  product: "top_products",
  customer: "top_customers"
} as const satisfies Record<"month" | "product" | "customer", BusinessQuestion>;

const dateSchema = z.iso.date();
const questionInputSchema = z
  .object({
    question: businessQuestionSchema.describe("A named business question. Arbitrary SQL is not accepted."),
    startDate: dateSchema.describe("Inclusive first date to include, in YYYY-MM-DD format."),
    endDate: dateSchema.describe("Inclusive last date to include, in YYYY-MM-DD format."),
    limit: z.number().int().min(1).max(50).default(10)
  })
  .strict();

const queryResultSchema = z.object({
  label: z.string().max(256),
  value: z.number(),
  detail: z.string().optional(),
  orderCount: z.number().int().optional()
});

const answerOutputSchema = z.object({
  question: businessQuestionSchema,
  startDate: dateSchema,
  endDate: dateSchema,
  results: z.array(queryResultSchema)
});

type BusinessQueryResult = z.infer<typeof queryResultSchema>;

const normalizedQueries: Record<BusinessQuestion, string> = {
  monthly_revenue: `
    SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS label,
           sum(i.quantity * i.unit_price)::double precision AS value,
           NULL::text AS detail,
           count(DISTINCT o.order_id)::integer AS order_count
    FROM public.orders AS o
    JOIN public.order_items AS i
      ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY date_trunc('month', o.order_date)
    ORDER BY date_trunc('month', o.order_date)
    LIMIT $4
  `,
  top_products: `
    SELECT p.product_name AS label,
           sum(i.quantity * i.unit_price)::double precision AS value,
           p.product_sku AS detail,
           count(DISTINCT o.order_id)::integer AS order_count
    FROM public.orders AS o
    JOIN public.order_items AS i
      ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN public.products AS p
      ON p.org_id = i.org_id AND p.product_sku = i.product_sku
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY p.product_sku, p.product_name
    ORDER BY value DESC, label
    LIMIT $4
  `,
  top_customers: `
    SELECT c.customer_name AS label,
           sum(i.quantity * i.unit_price)::double precision AS value,
           c.customer_id AS detail,
           count(DISTINCT o.order_id)::integer AS order_count
    FROM public.orders AS o
    JOIN public.order_items AS i
      ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN public.customers AS c
      ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY c.customer_id, c.customer_name
    ORDER BY value DESC, label
    LIMIT $4
  `,
  revenue_by_category: `
    SELECT c.category_name AS label,
           sum(i.quantity * i.unit_price)::double precision AS value,
           c.category_id AS detail
    FROM public.orders AS o
    JOIN public.order_items AS i
      ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN public.products AS p
      ON p.org_id = i.org_id AND p.product_sku = i.product_sku
    JOIN public.categories AS c
      ON c.org_id = p.org_id AND c.category_id = p.category_id
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY c.category_id, c.category_name
    ORDER BY value DESC, label
    LIMIT $4
  `,
  orders_by_city: `
    SELECT c.customer_city AS label,
           count(DISTINCT o.order_id)::double precision AS value,
           NULL::text AS detail
    FROM public.orders AS o
    JOIN public.customers AS c
      ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY c.customer_city
    ORDER BY value DESC, label
    LIMIT $4
  `,
  average_order_value: `
    WITH order_totals AS (
      SELECT o.org_id, o.order_id, sum(i.quantity * i.unit_price) AS total
      FROM public.orders AS o
      JOIN public.order_items AS i
        ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
      GROUP BY o.org_id, o.order_id
    )
    SELECT 'average_order_value'::text AS label,
           coalesce(avg(total), 0)::double precision AS value,
           NULL::text AS detail
    FROM order_totals
    LIMIT $4
  `,
  daily_revenue: `
    SELECT o.order_date::text AS label,
           sum(i.quantity * i.unit_price)::double precision AS value,
           NULL::text AS detail
    FROM public.orders AS o
    JOIN public.order_items AS i
      ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY o.order_date
    ORDER BY o.order_date
    LIMIT $4
  `,
  units_sold_by_product: `
    SELECT p.product_name AS label,
           sum(i.quantity)::double precision AS value,
           p.product_sku AS detail
    FROM public.orders AS o
    JOIN public.order_items AS i
      ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN public.products AS p
      ON p.org_id = i.org_id AND p.product_sku = i.product_sku
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY p.product_sku, p.product_name
    ORDER BY value DESC, label
    LIMIT $4
  `,
  order_count: `
    SELECT 'order_count'::text AS label,
           count(*)::double precision AS value,
           NULL::text AS detail
    FROM public.orders AS o
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    LIMIT $4
  `,
  largest_orders: `
    SELECT o.order_id AS label,
           sum(i.quantity * i.unit_price)::double precision AS value,
           to_char(o.order_date, 'YYYY-MM-DD') || ' | ' || c.customer_name AS detail
    FROM public.orders AS o
    JOIN public.order_items AS i
      ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN public.customers AS c
      ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY o.order_id, o.order_date, c.customer_name
    ORDER BY value DESC, label
    LIMIT $4
  `
};

const flatQueries: Record<BusinessQuestion, string> = {
  monthly_revenue: `
    SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS label,
           sum(quantity * unit_price)::double precision AS value,
           NULL::text AS detail,
           count(DISTINCT order_ref)::integer AS order_count
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY date_trunc('month', order_date)
    ORDER BY date_trunc('month', order_date)
    LIMIT $4
  `,
  top_products: `
    SELECT product_name AS label,
           sum(quantity * unit_price)::double precision AS value,
           product_sku AS detail,
           count(DISTINCT order_ref)::integer AS order_count
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY product_name, product_sku
    ORDER BY value DESC, label
    LIMIT $4
  `,
  top_customers: `
    SELECT customer_name AS label,
           sum(quantity * unit_price)::double precision AS value,
           customer_ref AS detail,
           count(DISTINCT order_ref)::integer AS order_count
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY customer_ref, customer_name
    ORDER BY value DESC, label
    LIMIT $4
  `,
  revenue_by_category: `
    SELECT product_category AS label,
           sum(quantity * unit_price)::double precision AS value,
           NULL::text AS detail
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY product_category
    ORDER BY value DESC, label
    LIMIT $4
  `,
  orders_by_city: `
    SELECT customer_city AS label,
           count(DISTINCT order_ref)::double precision AS value,
           NULL::text AS detail
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY customer_city
    ORDER BY value DESC, label
    LIMIT $4
  `,
  average_order_value: `
    WITH order_totals AS (
      SELECT order_ref, sum(quantity * unit_price) AS total
      FROM staging.flat_sales
      WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
      GROUP BY order_ref
    )
    SELECT 'average_order_value'::text AS label,
           coalesce(avg(total), 0)::double precision AS value,
           NULL::text AS detail
    FROM order_totals
    LIMIT $4
  `,
  daily_revenue: `
    SELECT order_date::text AS label,
           sum(quantity * unit_price)::double precision AS value,
           NULL::text AS detail
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY order_date
    ORDER BY order_date
    LIMIT $4
  `,
  units_sold_by_product: `
    SELECT product_name AS label,
           sum(quantity)::double precision AS value,
           product_sku AS detail
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY product_name, product_sku
    ORDER BY value DESC, label
    LIMIT $4
  `,
  order_count: `
    SELECT 'order_count'::text AS label,
           count(DISTINCT order_ref)::double precision AS value,
           NULL::text AS detail
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    LIMIT $4
  `,
  largest_orders: `
    SELECT order_ref AS label,
           sum(quantity * unit_price)::double precision AS value,
           to_char(min(order_date), 'YYYY-MM-DD') || ' | ' || min(customer_name) AS detail
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY order_ref
    ORDER BY value DESC, label
    LIMIT $4
  `
};

const describeSchemaOutputSchema = z.object({
  tables: z.array(
    z.object({
      schema: z.enum(["public", "staging"]),
      name: z.string(),
      columns: z.array(
        z.object({
          name: z.string(),
          type: z.string(),
          nullable: z.boolean()
        })
      ),
      keys: z.array(
        z.object({
          type: z.enum(["PRIMARY KEY", "UNIQUE", "FOREIGN KEY"]),
          columns: z.array(z.string()),
          references: z
            .object({
              table: z.string(),
              columns: z.array(z.string())
            })
            .optional()
        })
      )
    })
  )
});

const comparisonOutputSchema = z.object({
  question: businessQuestionSchema,
  startDate: dateSchema,
  endDate: dateSchema,
  flatResults: z.array(queryResultSchema),
  normalizedResults: z.array(queryResultSchema),
  differences: z.array(
    z.object({
      label: z.string(),
      detail: z.string().optional(),
      flatValue: z.number().nullable(),
      normalizedValue: z.number().nullable()
    })
  ),
  anomalies: z.object({
    flatRows: z.number().int(),
    normalizedOrderItems: z.number().int(),
    multiProductCells: z.number().int(),
    customersWithConflictingDetails: z.number().int()
  })
});

const listOrdersInputSchema = z
  .object({
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
    customerId: z.string().min(1).max(128).optional(),
    productSku: z.string().min(1).max(128).optional(),
    cursor: z.string().min(1).max(1024).optional(),
    limit: z.number().int().min(1).max(25).default(20)
  })
  .strict();

const listOrdersOutputSchema = z.object({
  orders: z.array(
    z.object({
      orderId: z.string().max(128),
      orderDate: dateSchema,
      customerName: z.string().max(120),
      lineCount: z.number().int(),
      total: z.number()
    })
  ),
  nextCursor: z.string().nullable()
});

const summaryInputSchema = z
  .object({
    groupBy: z.enum(["month", "product", "customer"]),
    startDate: dateSchema,
    endDate: dateSchema,
    limit: z.number().int().min(1).max(25).default(10)
  })
  .strict();

const summaryOutputSchema = z.object({
  groupBy: z.enum(["month", "product", "customer"]),
  startDate: dateSchema,
  endDate: dateSchema,
  results: z.array(
    z.object({
      label: z.string(),
      detail: z.string().optional(),
      revenue: z.number(),
      orderCount: z.number().int()
    })
  )
});

const createOrderInputSchema = z
  .object({
    customerId: z
      .string()
      .min(1)
      .max(128)
      .describe("An existing customer ID in the signed-in company."),
    orderDate: dateSchema.describe("Order date in YYYY-MM-DD format."),
    items: z
      .array(
        z
          .object({
            productSku: z
              .string()
              .min(1)
              .max(128)
              .describe("An existing product SKU in the signed-in company."),
            quantity: z
              .number()
              .int()
              .min(1)
              .max(10000)
              .describe("Whole units ordered, from 1 to 10000.")
          })
          .strict()
      )
      .min(1)
      .max(50)
      .describe("One to 50 order lines; each product SKU may appear only once.")
      .superRefine((items, context) => {
        const seen = new Set<string>();
        for (const [index, item] of items.entries()) {
          if (seen.has(item.productSku)) {
            context.addIssue({
              code: "custom",
              path: [index, "productSku"],
              message: "Each product may appear only once in an order."
            });
          }
          seen.add(item.productSku);
        }
      })
  })
  .strict();

const createOrderOutputSchema = z.object({
  orderId: z.string(),
  orderDate: dateSchema,
  lineCount: z.number().int(),
  total: z.number()
});

type RawQueryRow = {
  label: string;
  value: number | string;
  detail: string | null;
  order_count?: number | string | null;
};

type SchemaColumnRow = {
  table_schema: "public" | "staging";
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: "YES" | "NO";
};

type SchemaKeyRow = {
  table_schema: "public" | "staging";
  table_name: string;
  constraint_type: "PRIMARY KEY" | "UNIQUE" | "FOREIGN KEY";
  columns: string[];
  referenced_schema: string | null;
  referenced_table: string | null;
  referenced_columns: string[] | null;
};

async function runQuestion(
  client: Client,
  query: string,
  orgId: string,
  startDate: string,
  endDate: string,
  limit: number
): Promise<BusinessQueryResult[]> {
  const result = await client.query<RawQueryRow>(query, [orgId, startDate, endDate, limit]);
  return result.rows.map((row) => {
    const value = Number(row.value);
    if (!Number.isFinite(value)) {
      throw new Error("A business query returned a non-finite numeric result.");
    }

    const orderCount =
      row.order_count === undefined || row.order_count === null
        ? undefined
        : Number(row.order_count);
    if (orderCount !== undefined && !Number.isSafeInteger(orderCount)) {
      throw new Error("A business query returned an invalid order count.");
    }

    return {
      label: row.label,
      value,
      ...(row.detail === null ? {} : { detail: row.detail }),
      ...(orderCount === undefined ? {} : { orderCount })
    };
  });
}

function databaseError(toolName: string, error: unknown) {
  console.error(`${toolName} failed while querying the business database.`);
  return {
    content: [
      {
        type: "text" as const,
        text: `Could not ${toolName.replaceAll("_", " ")}. Check the Neon connection and confirm the database migrations have been applied.`
      }
    ],
    isError: true
  };
}

function inputError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true
  };
}

const cursorSchema = z
  .object({
    v: z.literal(1),
    orgId: z.string().min(1).max(256),
    userId: z.string().min(1).max(256),
    orderDate: dateSchema,
    orderId: z.string().min(1).max(360)
  })
  .strict();

type OrderCursor = z.infer<typeof cursorSchema>;

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return undefined;
  }
}

async function cursorSigningKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

// The cursor is sealed with the server secret and bound to the company and
// user from the verified tenant context. A cursor replayed by another company
// or person fails verification and is refused before any query runs.
async function encodeOrderCursor(
  cursor: Pick<OrderCursor, "orderDate" | "orderId">,
  tenant: Pick<TenantContext, "orgId" | "userId">,
  secret: string
): Promise<string> {
  const payload = {
    v: 1 as const,
    orgId: tenant.orgId,
    userId: tenant.userId,
    orderDate: cursor.orderDate,
    orderId: cursor.orderId
  };
  const encodedPayload = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(payload))
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await cursorSigningKey(secret),
    new TextEncoder().encode(encodedPayload)
  );
  return `${encodedPayload}.${base64UrlEncode(new Uint8Array(signature))}`;
}

async function decodeOrderCursor(
  value: string,
  tenant: Pick<TenantContext, "orgId" | "userId">,
  secret: string
): Promise<Pick<OrderCursor, "orderDate" | "orderId"> | undefined> {
  const parts = value.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return undefined;
  }
  const [encodedPayload, encodedSignature] = parts;
  const signature = base64UrlDecode(encodedSignature);
  if (!signature) {
    return undefined;
  }

  try {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await cursorSigningKey(secret),
      signature,
      new TextEncoder().encode(encodedPayload)
    );
    if (!valid) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  const payloadBytes = base64UrlDecode(encodedPayload);
  if (!payloadBytes) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return undefined;
  }
  const result = cursorSchema.safeParse(parsed);
  if (!result.success) {
    return undefined;
  }
  if (
    result.data.orgId !== tenant.orgId ||
    result.data.userId !== tenant.userId
  ) {
    return undefined;
  }
  return { orderDate: result.data.orderDate, orderId: result.data.orderId };
}

function formatResults(results: BusinessQueryResult[]): string {
  if (results.length === 0) {
    return "No results were found for that company and date range.";
  }

  return results
    .map(
      (result) =>
        `${result.label}: ${result.value.toLocaleString("en-US")}${result.detail ? ` (${result.detail})` : ""}`
    )
    .join("\n");
}

// Some MCP clients (including Claude) only pass text content to the model and
// do not expose structuredContent, so include the same JSON in text too.
function toolText(summary: string, data: unknown): string {
  return `${summary}\n\n${JSON.stringify(data)}`;
}

function compareResults(
  flatResults: BusinessQueryResult[],
  normalizedResults: BusinessQueryResult[]
) {
  const keyedValues = (results: BusinessQueryResult[]) =>
    new Map(
      results.map((result) => [
        `${result.label}\u0000${result.detail ?? ""}`,
        result
      ])
    );
  const flat = keyedValues(flatResults);
  const normalized = keyedValues(normalizedResults);
  const keys = new Set([...flat.keys(), ...normalized.keys()]);

  return [...keys]
    .map((key) => {
      const flatResult = flat.get(key);
      const normalizedResult = normalized.get(key);
      const representative = flatResult ?? normalizedResult;
      if (!representative) {
        throw new Error("A comparison result key did not resolve to a result.");
      }
      const detail = flatResult?.detail ?? normalizedResult?.detail;
      return {
        label: representative.label,
        ...(detail === undefined ? {} : { detail }),
        flatValue: flatResult?.value ?? null,
        normalizedValue: normalizedResult?.value ?? null
      };
    })
    .filter(
      (difference) =>
        difference.flatValue === null ||
        difference.normalizedValue === null ||
        Math.abs(difference.flatValue - difference.normalizedValue) > 0.005
    )
    .sort((left, right) => left.label.localeCompare(right.label));
}

export function registerSalesTools(
  server: McpServer,
  tenant: TenantContext,
  database: TenantDatabase,
  cursorSecret: string
): void {
  const { orgId } = tenant;

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales schema",
      description:
        "Use this when the user asks how the sales tables, columns, primary keys, unique keys or foreign keys are organized. It returns schema metadata only, not business rows; company data tools are scoped to the signed-in user's company.",
      inputSchema: z.object({}).strict(),
      outputSchema: describeSchemaOutputSchema,
      annotations: { readOnlyHint: true }
    },
    async () => {
      try {
        const tables = await database.forTenant(async (client) => {
          const columns = await client.query<SchemaColumnRow>(
            `SELECT table_schema, table_name, column_name, data_type, is_nullable
             FROM information_schema.columns
             WHERE (table_schema = 'public' AND table_name = ANY($1::text[]))
                OR (table_schema = 'staging' AND table_name = ANY($2::text[]))
             ORDER BY table_schema, table_name, ordinal_position`,
            [publicTables, stagingTables]
          );
          const constraints = await client.query<SchemaKeyRow>(
            `SELECT
               n.nspname AS table_schema,
               t.relname AS table_name,
               CASE c.contype
                 WHEN 'p' THEN 'PRIMARY KEY'
                 WHEN 'u' THEN 'UNIQUE'
                 WHEN 'f' THEN 'FOREIGN KEY'
               END AS constraint_type,
               ARRAY(
                 SELECT a.attname::text
                 FROM unnest(c.conkey) WITH ORDINALITY AS key_column(attnum, position)
                 JOIN pg_attribute AS a
                   ON a.attrelid = c.conrelid AND a.attnum = key_column.attnum
                 ORDER BY key_column.position
               ) AS columns,
               CASE WHEN c.contype = 'f' THEN referenced_namespace.nspname END AS referenced_schema,
               CASE WHEN c.contype = 'f' THEN referenced.relname END AS referenced_table,
               CASE WHEN c.contype = 'f' THEN ARRAY(
                 SELECT a.attname::text
                 FROM unnest(c.confkey) WITH ORDINALITY AS key_column(attnum, position)
                 JOIN pg_attribute AS a
                   ON a.attrelid = c.confrelid AND a.attnum = key_column.attnum
                 ORDER BY key_column.position
               ) END AS referenced_columns
             FROM pg_constraint AS c
             JOIN pg_class AS t ON t.oid = c.conrelid
             JOIN pg_namespace AS n ON n.oid = t.relnamespace
             LEFT JOIN pg_class AS referenced ON referenced.oid = c.confrelid
             LEFT JOIN pg_namespace AS referenced_namespace ON referenced_namespace.oid = referenced.relnamespace
             WHERE c.contype IN ('p', 'u', 'f')
               AND (
                 (n.nspname = 'public' AND t.relname = ANY($1::text[]))
                 OR (n.nspname = 'staging' AND t.relname = ANY($2::text[]))
               )
             ORDER BY n.nspname, t.relname, c.conname`,
            [publicTables, stagingTables]
          );
          const tableMap = new Map<
            string,
            {
              schema: "public" | "staging";
              name: string;
              columns: Array<{ name: string; type: string; nullable: boolean }>;
              keys: Array<{
                type: "PRIMARY KEY" | "UNIQUE" | "FOREIGN KEY";
                columns: string[];
                references?: { table: string; columns: string[] };
              }>;
            }
          >();

          for (const column of columns.rows) {
            const key = `${column.table_schema}.${column.table_name}`;
            let table = tableMap.get(key);
            if (!table) {
              table = {
                schema: column.table_schema,
                name: column.table_name,
                columns: [],
                keys: []
              };
              tableMap.set(key, table);
            }
            table.columns.push({
              name: column.column_name,
              type: column.data_type,
              nullable: column.is_nullable === "YES"
            });
          }

          for (const constraint of constraints.rows) {
            const table = tableMap.get(`${constraint.table_schema}.${constraint.table_name}`);
            if (!table) continue;

            table.keys.push({
              type: constraint.constraint_type,
              columns: constraint.columns,
              ...(constraint.referenced_schema && constraint.referenced_table
                ? {
                    references: {
                      table: `${constraint.referenced_schema}.${constraint.referenced_table}`,
                      columns: constraint.referenced_columns ?? []
                    }
                  }
                : {})
            });
          }

          const foundNames = new Set([...tableMap.values()].map((table) => `${table.schema}.${table.name}`));
          const expectedNames = [
            ...publicTables.map((table) => `public.${table}`),
            ...stagingTables.map((table) => `staging.${table}`)
          ];
          const missing = expectedNames.filter((name) => !foundNames.has(name));
          if (missing.length > 0) {
            throw new Error(`Missing expected tables: ${missing.join(", ")}`);
          }

          return [...tableMap.values()];
        });

        const structured = { tables };
        return {
          content: [
            {
              type: "text",
              text: toolText(`Described ${tables.length} sales and staging tables.`, structured)
            }
          ],
          structuredContent: structured
        };
      } catch (error) {
        return databaseError("describe_schema", error);
      }
    }
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a named sales question",
      description:
        "Use this for a sales question covered by the named question list. Choose exactly one question and an inclusive date range; the server runs its fixed parameterized query for the signed-in user's company. It never accepts SQL or a company ID.",
      inputSchema: questionInputSchema,
      outputSchema: answerOutputSchema,
      annotations: { readOnlyHint: true }
    },
    async ({ question, startDate, endDate, limit }) => {
      if (startDate > endDate) {
        return {
          content: [{ type: "text" as const, text: "startDate must be on or before endDate." }],
          isError: true
        };
      }

      try {
        const results = await database.forTenant((client) =>
          runQuestion(client, normalizedQueries[question], orgId, startDate, endDate, limit)
        );
        const structured = { question, startDate, endDate, results };
        return {
          content: [{ type: "text", text: toolText(formatResults(results), structured) }],
          structuredContent: structured
        };
      } catch (error) {
        return databaseError("answer_business_question", error);
      }
    }
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare flat and normalized sales",
      description:
        "Use this when the user asks why the original spreadsheet and normalized sales tables produce different answers, or wants to see normalization anomalies. Choose one named question and date range; the server runs fixed queries against only the signed-in user's company and reports differences plus repeated-value anomalies. It never accepts SQL or a company ID.",
      inputSchema: questionInputSchema,
      outputSchema: comparisonOutputSchema,
      annotations: { readOnlyHint: true }
    },
    async ({ question, startDate, endDate, limit }) => {
      if (startDate > endDate) {
        return {
          content: [{ type: "text" as const, text: "startDate must be on or before endDate." }],
          isError: true
        };
      }

      try {
        const comparison = await database.forTenant(async (client) => {
          const flatResults = await runQuestion(
            client,
            flatQueries[question],
            orgId,
            startDate,
            endDate,
            limit
          );
          const normalizedResults = await runQuestion(
            client,
            normalizedQueries[question],
            orgId,
            startDate,
            endDate,
            limit
          );
          const anomalyResult = await client.query<{
            flat_rows: number;
            normalized_order_items: number;
            multi_product_cells: number;
            customers_with_conflicting_details: number;
          }>(
            `SELECT
               (SELECT count(*)::integer
                FROM staging.flat_sales
                WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date) AS flat_rows,
               (SELECT count(*)::integer
                FROM public.order_items AS i
                JOIN public.orders AS o
                  ON o.org_id = i.org_id AND o.order_id = i.order_id
                WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date) AS normalized_order_items,
               (SELECT count(*)::integer
                FROM staging.flat_sales
                WHERE org_id = $1
                  AND order_date BETWEEN $2::date AND $3::date
                  AND position(';' IN product_sku) > 0) AS multi_product_cells,
               (SELECT count(*)::integer
                FROM (
                  SELECT customer_ref
                  FROM staging.flat_sales
                  WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
                  GROUP BY customer_ref
                  HAVING count(DISTINCT (customer_name, customer_email, customer_city)) > 1
                ) AS conflicting_customers) AS customers_with_conflicting_details`,
            [orgId, startDate, endDate]
          );
          const anomaly = anomalyResult.rows[0];
          if (!anomaly) {
            throw new Error("The sales comparison did not return anomaly counts.");
          }

          return {
            flatResults,
            normalizedResults,
            differences: compareResults(flatResults, normalizedResults),
            anomalies: {
              flatRows: anomaly.flat_rows,
              normalizedOrderItems: anomaly.normalized_order_items,
              multiProductCells: anomaly.multi_product_cells,
              customersWithConflictingDetails: anomaly.customers_with_conflicting_details
            }
          };
        });

        const differenceSummary =
          comparison.differences.length === 0
            ? "The selected results match."
            : `${comparison.differences.length} result group(s) differ.`;
        const anomalySummary =
          `${comparison.anomalies.multiProductCells} multi-product cell(s), ` +
          `${comparison.anomalies.customersWithConflictingDetails} customer(s) with conflicting repeated details.`;
        const structured = {
          question,
          startDate,
          endDate,
          ...comparison
        };
        return {
          content: [
            {
              type: "text",
              text: toolText(
                `${differenceSummary} Flat rows: ${comparison.anomalies.flatRows}; normalized order items: ${comparison.anomalies.normalizedOrderItems}. ${anomalySummary}`,
                structured
              )
            }
          ],
          structuredContent: structured
        };
      } catch (error) {
        return databaseError("compare_designs", error);
      }
    }
  );

  server.registerTool(
    "list_orders",
    {
      title: "List company orders",
      description:
        "List a bounded page of the signed-in company's orders. Use optional date, customer or product filters to narrow results, and pass the returned cursor to fetch the next page. Company identity is never accepted as input.",
      inputSchema: listOrdersInputSchema,
      outputSchema: listOrdersOutputSchema,
      annotations: { readOnlyHint: true }
    },
    async ({ startDate, endDate, customerId, productSku, cursor, limit }) => {
      if (startDate && endDate && startDate > endDate) {
        return inputError("startDate must be on or before endDate.");
      }

      const decodedCursor = cursor
        ? await decodeOrderCursor(cursor, tenant, cursorSecret)
        : undefined;
      if (cursor && !decodedCursor) {
        return inputError("The page cursor is invalid. Start again without a cursor.");
      }

      try {
        const page = await database.forTenant(async (client) => {
          const conditions = ["o.org_id = $1"];
          const values: Array<string | number> = [orgId];
          const addFilter = (condition: (parameter: string) => string, value: string) => {
            values.push(value);
            conditions.push(condition(`$${values.length}`));
          };

          if (startDate) {
            addFilter((parameter) => `o.order_date >= ${parameter}::date`, startDate);
          }
          if (endDate) {
            addFilter((parameter) => `o.order_date <= ${parameter}::date`, endDate);
          }
          if (customerId) {
            addFilter((parameter) => `o.customer_id = ${parameter}`, customerId);
          }
          if (productSku) {
            values.push(productSku);
            conditions.push(
              `EXISTS (
                 SELECT 1
                 FROM public.order_items AS filtered_item
                 WHERE filtered_item.org_id = o.org_id
                   AND filtered_item.order_id = o.order_id
                   AND filtered_item.product_sku = $${values.length}
               )`
            );
          }
          if (decodedCursor) {
            values.push(decodedCursor.orderDate, decodedCursor.orderId);
            conditions.push(
              `(o.order_date, o.order_id) < ($${values.length - 1}::date, $${values.length})`
            );
          }
          values.push(limit + 1);

          const result = await client.query<{
            order_id: string;
            display_order_id: string;
            order_date: string;
            customer_name: string;
            line_count: number;
            total: number | string;
          }>(
            `SELECT o.order_id,
                    left(o.order_id, 128) AS display_order_id,
                    o.order_date::text AS order_date,
                    left(c.customer_name, 120) AS customer_name,
                    count(i.product_sku)::integer AS line_count,
                    sum(i.quantity * i.unit_price)::double precision AS total
             FROM public.orders AS o
             JOIN public.customers AS c
               ON c.org_id = o.org_id AND c.customer_id = o.customer_id
             JOIN public.order_items AS i
               ON i.org_id = o.org_id AND i.order_id = o.order_id
             WHERE ${conditions.join(" AND ")}
             GROUP BY o.org_id, o.order_id, o.order_date, c.customer_name
             ORDER BY o.order_date DESC, o.order_id DESC
             LIMIT $${values.length}`,
            values
          );
          const hasMore = result.rows.length > limit;
          const rows = result.rows.slice(0, limit).map((row) => ({
            orderId: row.display_order_id,
            cursorOrderId: row.order_id,
            orderDate: row.order_date,
            customerName: row.customer_name,
            lineCount: row.line_count,
            total: Number(row.total)
          }));
          const last = rows.at(-1);
          return {
            orders: rows.map(({ cursorOrderId: _cursorOrderId, ...order }) => order),
            nextCursor:
              hasMore && last
                ? await encodeOrderCursor(
                    { orderDate: last.orderDate, orderId: last.cursorOrderId },
                    tenant,
                    cursorSecret
                  )
                : null
          };
        });

        return {
          content: [
            {
              type: "text",
              text: toolText(
                `Returned ${page.orders.length} order(s)${page.nextCursor ? "; more results are available." : "."}`,
                page
              )
            }
          ],
          structuredContent: page
        };
      } catch (error) {
        return databaseError("list_orders", error);
      }
    }
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize company sales",
      description:
        "Summarize revenue and order counts by month, product or customer for an inclusive date range. Results are limited to the signed-in company and a bounded number of groups.",
      inputSchema: summaryInputSchema,
      outputSchema: summaryOutputSchema,
      annotations: { readOnlyHint: true }
    },
    async ({ groupBy, startDate, endDate, limit }) => {
      if (startDate > endDate) {
        return inputError("startDate must be on or before endDate.");
      }

      try {
        const results = await database.forTenant((client) =>
          runQuestion(
            client,
            normalizedQueries[summaryQuestionByGroup[groupBy]],
            orgId,
            startDate,
            endDate,
            limit
          )
        );
        const summaryResults = results.map((result) => {
          if (result.orderCount === undefined) {
            throw new Error("A summary query returned no order count.");
          }
          return {
            label: result.label,
            ...(result.detail === undefined ? {} : { detail: result.detail }),
            revenue: result.value,
            orderCount: result.orderCount
          };
        });

        const structured = { groupBy, startDate, endDate, results: summaryResults };
        const summaryText = summaryResults.length
          ? summaryResults
              .map(
                (row) =>
                  `${row.label}${row.detail ? ` (${row.detail})` : ""}: ${row.revenue.toFixed(2)} revenue across ${row.orderCount} order(s)`
              )
              .join("\n")
          : "No sales were found for that company and date range.";
        return {
          content: [{ type: "text", text: toolText(summaryText, structured) }],
          structuredContent: structured
        };
      } catch (error) {
        return databaseError("get_sales_summary", error);
      }
    }
  );

  server.registerTool(
    "create_order",
    {
      title: "Create a company order",
      description:
        "Create an order for a customer in the signed-in company. Provide product SKUs and quantities; the server uses current catalog prices and saves each price as the order's historical unit price. The order and all lines are written atomically.",
      inputSchema: createOrderInputSchema,
      outputSchema: createOrderOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async ({ customerId, orderDate, items }) => {
      try {
        const outcome = await database.forTenant(async (client) => {
          const customer = await client.query(
            `SELECT 1
             FROM public.customers
             WHERE org_id = $1 AND customer_id = $2`,
            [orgId, customerId]
          );
          const productResult = await client.query<{
            product_sku: string;
            catalog_price: string;
          }>(
            `SELECT product_sku, catalog_price::text AS catalog_price
             FROM public.products
             WHERE org_id = $1 AND product_sku = ANY($2::text[])
             FOR SHARE`,
            [orgId, items.map((item) => item.productSku)]
          );

          if (customer.rowCount !== 1 || productResult.rows.length !== items.length) {
            return { kind: "not-found" as const };
          }

          const prices = new Map(
            productResult.rows.map((row) => [row.product_sku, row.catalog_price])
          );
          const orderId = `SO-${crypto.randomUUID()}`;
          await client.query(
            `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
             VALUES ($1, $2, $3::date, $4)`,
            [orgId, orderId, orderDate, customerId]
          );

          for (const item of items) {
            const price = prices.get(item.productSku);
            if (price === undefined) {
              throw new Error("A locked catalog price was unexpectedly missing.");
            }
            await client.query(
              `INSERT INTO public.order_items (org_id, order_id, product_sku, quantity, unit_price)
               VALUES ($1, $2, $3, $4, $5::numeric)`,
              [orgId, orderId, item.productSku, item.quantity, price]
            );
          }

          const totalResult = await client.query<{ total: number | string }>(
            `SELECT sum(quantity * unit_price)::double precision AS total
             FROM public.order_items
             WHERE org_id = $1 AND order_id = $2`,
            [orgId, orderId]
          );
          const total = Number(totalResult.rows[0]?.total);
          if (!Number.isFinite(total)) {
            throw new Error("The new order total could not be calculated.");
          }

          return {
            kind: "created" as const,
            orderId,
            orderDate,
            lineCount: items.length,
            total
          };
        });

        if (outcome.kind === "not-found") {
          return inputError(
            "Customer or product not found in your company. Check the customerId and productSku values and try again."
          );
        }

        const structured = {
          orderId: outcome.orderId,
          orderDate: outcome.orderDate,
          lineCount: outcome.lineCount,
          total: outcome.total
        };
        return {
          content: [
            {
              type: "text",
              text: toolText(
                `Created order ${outcome.orderId} with ${outcome.lineCount} line(s), total ${outcome.total.toFixed(2)}.`,
                structured
              )
            }
          ],
          structuredContent: structured
        };
      } catch (error) {
        return databaseError("create_order", error);
      }
    }
  );
}
