import { type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withPostgresClient } from "./postgres.ts";

const publicTables = ["customers", "categories", "products", "orders", "order_items"];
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

const dateSchema = z.iso.date();
const questionInputSchema = z.object({
  question: businessQuestionSchema.describe("A named business question. Arbitrary SQL is not accepted."),
  startDate: dateSchema.describe("Inclusive first date to include, in YYYY-MM-DD format."),
  endDate: dateSchema.describe("Inclusive last date to include, in YYYY-MM-DD format."),
  limit: z.number().int().min(1).max(50).default(10)
});

const queryResultSchema = z.object({
  label: z.string(),
  value: z.number(),
  detail: z.string().optional()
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
           NULL::text AS detail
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
  top_customers: `
    SELECT c.customer_name AS label,
           sum(i.quantity * i.unit_price)::double precision AS value,
           c.customer_id AS detail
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
           NULL::text AS detail
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY date_trunc('month', order_date)
    ORDER BY date_trunc('month', order_date)
    LIMIT $4
  `,
  top_products: `
    SELECT product_name AS label,
           sum(quantity * unit_price)::double precision AS value,
           product_sku AS detail
    FROM staging.flat_sales
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date
    GROUP BY product_name, product_sku
    ORDER BY value DESC, label
    LIMIT $4
  `,
  top_customers: `
    SELECT customer_name AS label,
           sum(quantity * unit_price)::double precision AS value,
           customer_ref AS detail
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

type RawQueryRow = {
  label: string;
  value: number | string;
  detail: string | null;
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
  client: Parameters<Parameters<typeof withPostgresClient>[1]>[0],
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

    return {
      label: row.label,
      value,
      ...(row.detail === null ? {} : { detail: row.detail })
    };
  });
}

function databaseError(toolName: string, error: unknown) {
  console.error(`${toolName} failed while querying the business database.`, error);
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
  orgId: string,
  databaseUrl: string | undefined
): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales schema",
      description:
        "Use this when the user asks how the sales tables, columns, primary keys, unique keys or foreign keys are organized. It returns schema metadata only, not business rows; company data tools are scoped to the signed-in user's company.",
      inputSchema: z.object({}),
      outputSchema: describeSchemaOutputSchema,
      annotations: { readOnlyHint: true }
    },
    async () => {
      try {
        const tables = await withPostgresClient(databaseUrl, async (client) => {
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

        return {
          content: [{ type: "text", text: `Described ${tables.length} sales and staging tables.` }],
          structuredContent: { tables }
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
        const results = await withPostgresClient(databaseUrl, (client) =>
          runQuestion(client, normalizedQueries[question], orgId, startDate, endDate, limit)
        );
        return {
          content: [{ type: "text", text: formatResults(results) }],
          structuredContent: { question, startDate, endDate, results }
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
        const comparison = await withPostgresClient(databaseUrl, async (client) => {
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
        return {
          content: [
            {
              type: "text",
              text: `${differenceSummary} Flat rows: ${comparison.anomalies.flatRows}; normalized order items: ${comparison.anomalies.normalizedOrderItems}. ${anomalySummary}`
            }
          ],
          structuredContent: {
            question,
            startDate,
            endDate,
            ...comparison
          }
        };
      } catch (error) {
        return databaseError("compare_designs", error);
      }
    }
  );
}
