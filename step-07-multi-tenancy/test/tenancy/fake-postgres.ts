// A small in-memory PostgreSQL stand-in for the Vitest cross-tenant suite.
// It models two separate databases (the shared and dedicated Hyperdrive
// connection strings) and enforces the same tenant contract as the real
// migrations: every business table is filtered by the transaction-local
// app.tenant_id value, and a write for another company is refused with
// SQLSTATE 42501. The real Neon/RLS checks run in scripts/check-tenant-isolation.ts.

export type FakeRow = Record<string, unknown>;

export type FakeSqlLogEntry = {
  connectionString: string;
  sql: string;
  params: unknown[];
  tenantId: string | null;
  bypassRls: boolean;
};

type FakeTables = {
  customers: FakeRow[];
  categories: FakeRow[];
  products: FakeRow[];
  orders: FakeRow[];
  order_items: FakeRow[];
  company_settings: FakeRow[];
  flat_sales: FakeRow[];
};

type FakeDatabase = {
  tables: FakeTables;
};

const databaseTables = new Map<string, FakeDatabase>();
const sqlLog: FakeSqlLogEntry[] = [];
const connectionLog: string[] = [];

const businessTables: Array<keyof FakeTables> = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
  "company_settings",
  "flat_sales"
];

function emptyTables(): FakeTables {
  return {
    customers: [],
    categories: [],
    products: [],
    orders: [],
    order_items: [],
    company_settings: [],
    flat_sales: []
  };
}

export function resetFakePostgres(): void {
  databaseTables.clear();
  sqlLog.length = 0;
  connectionLog.length = 0;
}

export function ensureFakeDatabase(connectionString: string): FakeDatabase {
  let database = databaseTables.get(connectionString);
  if (!database) {
    database = { tables: emptyTables() };
    databaseTables.set(connectionString, database);
  }
  return database;
}

export type FakeDatabaseSeed = Partial<Record<keyof FakeTables, FakeRow[]>>;

export function seedFakeDatabase(
  connectionString: string,
  seed: FakeDatabaseSeed
): void {
  const database = ensureFakeDatabase(connectionString);
  for (const table of businessTables) {
    const rows = seed[table];
    if (rows) {
      database.tables[table].push(...rows.map((row) => ({ ...row })));
    }
  }
}

export function getFakeSqlLog(): FakeSqlLogEntry[] {
  return [...sqlLog];
}

export function getFakeConnectionLog(): string[] {
  return [...connectionLog];
}

export function clearFakeObservations(): void {
  sqlLog.length = 0;
  connectionLog.length = 0;
}

export function getFakeTable(connectionString: string, table: keyof FakeTables): FakeRow[] {
  const database = ensureFakeDatabase(connectionString);
  return database.tables[table].map((row) => ({ ...row }));
}

function visibleRows(
  database: FakeDatabase,
  table: keyof FakeTables,
  tenantId: string | null,
  bypassRls = false
): FakeRow[] {
  if (bypassRls) {
    return database.tables[table];
  }
  if (!tenantId) {
    return [];
  }
  return database.tables[table].filter((row) => row.org_id === tenantId);
}

function rlsWriteError(): Error & { code: string } {
  const error = new Error(
    "new row violates row-level security policy for table"
  ) as Error & { code: string };
  error.code = "42501";
  return error;
}

function assertTenantWrite(
  tenantId: string | null,
  orgId: unknown,
  bypassRls = false
): void {
  if (bypassRls) {
    return;
  }
  if (!tenantId || orgId !== tenantId) {
    throw rlsWriteError();
  }
}

function asNumber(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Fake PostgreSQL expected a finite number but received ${String(value)}.`);
  }
  return parsed;
}

function result<T extends FakeRow = FakeRow>(
  rows: T[],
  command = "SELECT"
): { rows: T[]; rowCount: number; command: string } {
  return { rows, rowCount: rows.length, command };
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const groupKey = key(item);
    const group = groups.get(groupKey);
    if (group) {
      group.push(item);
    } else {
      groups.set(groupKey, [item]);
    }
  }
  return groups;
}

function sameText(value: unknown, expected: unknown): boolean {
  return String(value) === String(expected);
}

function sortByValueThenLabel(
  rows: Array<{ label: string; value: number }>
): Array<{ label: string; value: number }> {
  return [...rows].sort(
    (left, right) =>
      right.value - left.value || left.label.localeCompare(right.label)
  );
}

function isoDate(value: unknown): string {
  return String(value).slice(0, 10);
}

function betweenDates(value: unknown, startDate: string, endDate: string): boolean {
  const date = isoDate(value);
  return date >= startDate && date <= endDate;
}

function questionRowsForFlat(input: {
  database: FakeDatabase;
  tenantId: string | null;
  bypassRls: boolean;
  question: string;
  orgId: string;
  startDate: string;
  endDate: string;
  limit: number;
}): FakeRow[] {
  const { database, tenantId, bypassRls, question, orgId, startDate, endDate, limit } = input;
  if (!bypassRls && (!tenantId || orgId !== tenantId)) {
    if (question === "order_count") {
      return [{ label: "order_count", value: 0, detail: null }];
    }
    if (question === "average_order_value") {
      return [{ label: "average_order_value", value: 0, detail: null }];
    }
    return [];
  }

  const rows = visibleRows(database, "flat_sales", tenantId, bypassRls).filter(
    (row) =>
      row.org_id === orgId &&
      betweenDates(row.order_date, startDate, endDate)
  );
  const lineTotal = (row: FakeRow) =>
    asNumber(row.quantity) * asNumber(row.unit_price);

  if (question === "monthly_revenue") {
    const groups = groupBy(rows, (row) => isoDate(row.order_date).slice(0, 7));
    return [...groups.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, limit)
      .map(([label, group]) => ({
        label,
        value: group.reduce((sum, row) => sum + lineTotal(row), 0),
        detail: null,
        order_count: new Set(group.map((row) => row.order_ref)).size
      }));
  }
  if (question === "top_products") {
    const groups = groupBy(
      rows,
      (row) => `${String(row.product_sku)}\u0000${String(row.product_name)}`
    );
    const mapped = [...groups.values()].map((group) => {
      const first = group[0]!;
      return {
        label: String(first.product_name),
        value: group.reduce((sum, row) => sum + lineTotal(row), 0),
        detail: String(first.product_sku),
        order_count: new Set(group.map((row) => row.order_ref)).size
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  if (question === "top_customers") {
    const groups = groupBy(
      rows,
      (row) => `${String(row.customer_ref)}\u0000${String(row.customer_name)}`
    );
    const mapped = [...groups.values()].map((group) => {
      const first = group[0]!;
      return {
        label: String(first.customer_name),
        value: group.reduce((sum, row) => sum + lineTotal(row), 0),
        detail: String(first.customer_ref),
        order_count: new Set(group.map((row) => row.order_ref)).size
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  if (question === "revenue_by_category") {
    const groups = groupBy(rows, (row) => String(row.product_category));
    const mapped = [...groups.entries()].map(([label, group]) => ({
      label,
      value: group.reduce((sum, row) => sum + lineTotal(row), 0),
      detail: null as string | null
    }));
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  if (question === "orders_by_city") {
    const groups = groupBy(rows, (row) => String(row.customer_city));
    const mapped = [...groups.entries()].map(([label, group]) => ({
      label,
      value: new Set(group.map((row) => row.order_ref)).size,
      detail: null as string | null
    }));
    return mapped
      .sort((left, right) => right.value - left.value || left.label.localeCompare(right.label))
      .slice(0, limit);
  }
  if (question === "average_order_value") {
    const byOrder = groupBy(rows, (row) => String(row.order_ref));
    const totals = [...byOrder.values()].map((group) =>
      group.reduce((sum, row) => sum + lineTotal(row), 0)
    );
    const average =
      totals.length === 0
        ? 0
        : totals.reduce((sum, total) => sum + total, 0) / totals.length;
    return [{ label: "average_order_value", value: average, detail: null }].slice(0, limit);
  }
  if (question === "daily_revenue") {
    const groups = groupBy(rows, (row) => isoDate(row.order_date));
    return [...groups.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, limit)
      .map(([label, group]) => ({
        label,
        value: group.reduce((sum, row) => sum + lineTotal(row), 0),
        detail: null
      }));
  }
  if (question === "units_sold_by_product") {
    const groups = groupBy(
      rows,
      (row) => `${String(row.product_sku)}\u0000${String(row.product_name)}`
    );
    const mapped = [...groups.values()].map((group) => {
      const first = group[0]!;
      return {
        label: String(first.product_name),
        value: group.reduce((sum, row) => sum + asNumber(row.quantity), 0),
        detail: String(first.product_sku)
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  if (question === "order_count") {
    return [
      {
        label: "order_count",
        value: new Set(rows.map((row) => row.order_ref)).size,
        detail: null
      }
    ];
  }
  if (question === "largest_orders") {
    const groups = groupBy(rows, (row) => String(row.order_ref));
    const mapped = [...groups.entries()].map(([label, group]) => {
      const date = group
        .map((row) => isoDate(row.order_date))
        .sort()[0]!;
      const customer = group
        .map((row) => String(row.customer_name))
        .sort()[0]!;
      return {
        label,
        value: group.reduce((sum, row) => sum + lineTotal(row), 0),
        detail: `${date} | ${customer}`
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  throw new Error(`Unsupported flat business question: ${question}`);
}

function questionRowsForNormalized(input: {
  database: FakeDatabase;
  tenantId: string | null;
  bypassRls: boolean;
  question: string;
  orgId: string;
  startDate: string;
  endDate: string;
  limit: number;
}): FakeRow[] {
  const { database, tenantId, bypassRls, question, orgId, startDate, endDate, limit } = input;
  if (!bypassRls && (!tenantId || orgId !== tenantId)) {
    if (question === "order_count") {
      return [{ label: "order_count", value: 0, detail: null }];
    }
    if (question === "average_order_value") {
      return [{ label: "average_order_value", value: 0, detail: null }];
    }
    return [];
  }

  const orders = visibleRows(database, "orders", tenantId, bypassRls).filter(
    (row) =>
      row.org_id === orgId && betweenDates(row.order_date, startDate, endDate)
  );
  const orderIds = new Set(orders.map((row) => String(row.order_id)));
  const items = visibleRows(database, "order_items", tenantId, bypassRls).filter(
    (row) =>
      row.org_id === orgId && orderIds.has(String(row.order_id))
  );
  const products = visibleRows(database, "products", tenantId, bypassRls).filter(
    (row) => row.org_id === orgId
  );
  const customers = visibleRows(database, "customers", tenantId, bypassRls).filter(
    (row) => row.org_id === orgId
  );
  const categories = visibleRows(database, "categories", tenantId, bypassRls).filter(
    (row) => row.org_id === orgId
  );

  const itemsByOrder = groupBy(items, (row) => String(row.order_id));
  const productsBySku = new Map(
    products.map((row) => [String(row.product_sku), row])
  );
  const customersById = new Map(
    customers.map((row) => [String(row.customer_id), row])
  );
  const categoriesById = new Map(
    categories.map((row) => [String(row.category_id), row])
  );
  const orderTotal = (orderId: string) =>
    (itemsByOrder.get(orderId) ?? []).reduce(
      (sum, row) => sum + asNumber(row.quantity) * asNumber(row.unit_price),
      0
    );

  if (question === "monthly_revenue") {
    const groups = groupBy(orders, (row) => isoDate(row.order_date).slice(0, 7));
    return [...groups.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, limit)
      .map(([label, group]) => {
        const ids = new Set(group.map((row) => String(row.order_id)));
        return {
          label,
          value: [...ids].reduce((sum, id) => sum + orderTotal(id), 0),
          detail: null,
          order_count: ids.size
        };
      });
  }
  if (question === "top_products") {
    const groups = groupBy(
      items.filter((item) =>
        orderIds.has(String(item.order_id))
      ),
      (item) => String(item.product_sku)
    );
    const mapped = [...groups.entries()].map(([sku, group]) => {
      const product = productsBySku.get(sku);
      return {
        label: String(product?.product_name ?? sku),
        value: group.reduce(
          (sum, row) => sum + asNumber(row.quantity) * asNumber(row.unit_price),
          0
        ),
        detail: sku,
        order_count: new Set(group.map((row) => row.order_id)).size
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  if (question === "top_customers") {
    const groups = groupBy(orders, (order) => {
      const customer = customersById.get(String(order.customer_id));
      return `${String(order.customer_id)}\u0000${String(customer?.customer_name ?? order.customer_id)}`;
    });
    const mapped = [...groups.values()].map((group) => {
      const first = group[0]!;
      const customerId = String(first.customer_id);
      const customer = customersById.get(customerId);
      return {
        label: String(customer?.customer_name ?? customerId),
        value: group.reduce(
          (sum, order) => sum + orderTotal(String(order.order_id)),
          0
        ),
        detail: customerId,
        order_count: new Set(group.map((row) => row.order_id)).size
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  if (question === "revenue_by_category") {
    const groups = groupBy(items, (item) => {
      const product = productsBySku.get(String(item.product_sku));
      return String(product?.category_id ?? "uncategorized");
    });
    const mapped = [...groups.entries()].map(([categoryId, group]) => {
      const category = categoriesById.get(categoryId);
      return {
        label: String(category?.category_name ?? categoryId),
        value: group.reduce(
          (sum, row) => sum + asNumber(row.quantity) * asNumber(row.unit_price),
          0
        ),
        detail: categoryId
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  if (question === "orders_by_city") {
    const groups = groupBy(orders, (order) => {
      const customer = customersById.get(String(order.customer_id));
      return String(customer?.customer_city ?? "Unknown");
    });
    const mapped = [...groups.entries()].map(([label, group]) => ({
      label,
      value: new Set(group.map((row) => row.order_id)).size,
      detail: null as string | null
    }));
    return mapped
      .sort((left, right) => right.value - left.value || left.label.localeCompare(right.label))
      .slice(0, limit);
  }
  if (question === "average_order_value") {
    const totals = orders.map((order) => orderTotal(String(order.order_id)));
    const average =
      totals.length === 0
        ? 0
        : totals.reduce((sum, total) => sum + total, 0) / totals.length;
    return [{ label: "average_order_value", value: average, detail: null }].slice(0, limit);
  }
  if (question === "daily_revenue") {
    const groups = groupBy(orders, (row) => isoDate(row.order_date));
    return [...groups.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, limit)
      .map(([label, group]) => ({
        label,
        value: group.reduce(
          (sum, order) => sum + orderTotal(String(order.order_id)),
          0
        ),
        detail: null
      }));
  }
  if (question === "units_sold_by_product") {
    const groups = groupBy(items, (item) => String(item.product_sku));
    const mapped = [...groups.entries()].map(([sku, group]) => {
      const product = productsBySku.get(sku);
      return {
        label: String(product?.product_name ?? sku),
        value: group.reduce((sum, row) => sum + asNumber(row.quantity), 0),
        detail: sku
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  if (question === "order_count") {
    return [{ label: "order_count", value: orders.length, detail: null }];
  }
  if (question === "largest_orders") {
    const mapped = orders.map((order) => {
      const orderId = String(order.order_id);
      const customer = customersById.get(String(order.customer_id));
      const date = isoDate(order.order_date);
      const customerName = String(customer?.customer_name ?? order.customer_id);
      return {
        label: orderId,
        value: orderTotal(orderId),
        detail: `${date} | ${customerName}`
      };
    });
    return sortByValueThenLabel(mapped).slice(0, limit);
  }
  throw new Error(`Unsupported normalized business question: ${question}`);
}

function detectQuestion(sql: string, flat: boolean): string {
  if (sql.includes("AS flat_rows")) return "anomaly";
  if (sql.includes("'average_order_value'::text AS label")) return "average_order_value";
  if (sql.includes("'order_count'::text AS label")) return "order_count";
  if (sql.includes("date_trunc('month'")) return "monthly_revenue";

  if (flat) {
    if (sql.includes("SELECT product_name AS label") && /sum\(quantity\)::double/.test(sql)) {
      return "units_sold_by_product";
    }
    if (sql.includes("SELECT product_name AS label")) return "top_products";
    if (sql.includes("customer_name AS label")) return "top_customers";
    if (sql.includes("product_category AS label")) return "revenue_by_category";
    if (sql.includes("customer_city AS label")) return "orders_by_city";
    if (sql.includes("order_date::text AS label")) return "daily_revenue";
    if (sql.includes("SELECT order_ref AS label")) return "largest_orders";
  } else {
    if (sql.includes("SELECT p.product_name AS label") && /sum\(i\.quantity\)::double/.test(sql)) {
      return "units_sold_by_product";
    }
    if (sql.includes("SELECT p.product_name AS label")) return "top_products";
    if (sql.includes("SELECT c.customer_name AS label")) return "top_customers";
    if (sql.includes("SELECT c.category_name AS label")) return "revenue_by_category";
    if (sql.includes("SELECT c.customer_city AS label")) return "orders_by_city";
    if (sql.includes("SELECT o.order_date::text AS label")) return "daily_revenue";
    if (sql.includes("SELECT o.order_id AS label")) return "largest_orders";
  }
  throw new Error(`Fake PostgreSQL could not classify a business query: ${sql.slice(0, 160)}`);
}

function executeAnomalyQuery(
  database: FakeDatabase,
  tenantId: string | null,
  bypassRls: boolean,
  params: unknown[]
): FakeRow[] {
  const [orgId, startDate, endDate] = params.map(String);
  if (!bypassRls && (!tenantId || orgId !== tenantId)) {
    return [
      {
        flat_rows: 0,
        normalized_order_items: 0,
        multi_product_cells: 0,
        customers_with_conflicting_details: 0
      }
    ];
  }
  const flat = visibleRows(database, "flat_sales", tenantId, bypassRls).filter(
    (row) =>
      row.org_id === orgId &&
      betweenDates(row.order_date, startDate, endDate)
  );
  const orders = visibleRows(database, "orders", tenantId, bypassRls).filter(
    (row) =>
      row.org_id === orgId &&
      betweenDates(row.order_date, startDate, endDate)
  );
  const orderIds = new Set(orders.map((row) => String(row.order_id)));
  const normalizedItems = visibleRows(database, "order_items", tenantId, bypassRls).filter(
    (row) => row.org_id === orgId && orderIds.has(String(row.order_id))
  );
  const customersByRef = groupBy(flat, (row) => String(row.customer_ref));
  const conflicting = [...customersByRef.values()].filter(
    (group) =>
      new Set(
        group.map((row) =>
          [row.customer_name, row.customer_email, row.customer_city]
            .map((value) => String(value))
            .join("\u0000")
        )
      ).size > 1
  ).length;
  return [
    {
      flat_rows: flat.length,
      normalized_order_items: normalizedItems.length,
      multi_product_cells: flat.filter((row) =>
        String(row.product_sku).includes(";")
      ).length,
      customers_with_conflicting_details: conflicting
    }
  ];
}

function executeListOrders(
  database: FakeDatabase,
  tenantId: string | null,
  bypassRls: boolean,
  sql: string,
  params: unknown[]
): FakeRow[] {
  if (!bypassRls && !tenantId) return [];
  const paramFor = (placeholder: string | undefined): unknown => {
    if (!placeholder) return undefined;
    const index = Number(placeholder.slice(1));
    return params[index - 1];
  };
  const placeholderAfter = (pattern: RegExp): string | undefined => {
    const match = sql.match(pattern);
    return match?.[1] === undefined ? undefined : `$${match[1]}`;
  };

  const orgParam = placeholderAfter(/o\.org_id\s*=\s*\$(\d+)/);
  const explicitOrgId = orgParam === undefined ? undefined : String(paramFor(orgParam));
  if (!bypassRls && explicitOrgId !== undefined && explicitOrgId !== tenantId) {
    return [];
  }

  const startDate = placeholderAfter(/o\.order_date\s*>=\s*\$(\d+)/);
  const endDate = placeholderAfter(/o\.order_date\s*<=\s*\$(\d+)/);
  const customerPlaceholder = placeholderAfter(/o\.customer_id\s*=\s*\$(\d+)/);
  const productPlaceholder = placeholderAfter(/filtered_item\.product_sku\s*=\s*\$(\d+)/);
  const cursorMatch = sql.match(
    /\(o\.order_date,\s*o\.order_id\)\s*<\s*\(\$(\d+)::date,\s*\$(\d+)\)/
  );
  const limitPlaceholder = placeholderAfter(/LIMIT\s+\$(\d+)/);
  const limit = Number(paramFor(limitPlaceholder) ?? 20);

  const visibleCustomers = visibleRows(database, "customers", tenantId, bypassRls);
  const customers = new Map(
    visibleCustomers.map((row) => [
      `${String(row.org_id)}\u0000${String(row.customer_id)}`,
      row
    ])
  );
  const itemsByOrder = groupBy(
    visibleRows(database, "order_items", tenantId, bypassRls),
    (row) => `${String(row.org_id)}\u0000${String(row.order_id)}`
  );

  let orders = visibleRows(database, "orders", tenantId, bypassRls);
  if (explicitOrgId !== undefined) {
    orders = orders.filter((row) => String(row.org_id) === explicitOrgId);
  }
  if (startDate) {
    const value = String(paramFor(startDate));
    orders = orders.filter((row) => isoDate(row.order_date) >= value);
  }
  if (endDate) {
    const value = String(paramFor(endDate));
    orders = orders.filter((row) => isoDate(row.order_date) <= value);
  }
  if (customerPlaceholder) {
    const value = String(paramFor(customerPlaceholder));
    orders = orders.filter((row) => sameText(row.customer_id, value));
  }
  if (productPlaceholder) {
    const value = String(paramFor(productPlaceholder));
    orders = orders.filter((row) =>
      (itemsByOrder.get(`${String(row.org_id)}\u0000${String(row.order_id)}`) ?? []).some(
        (item) => sameText(item.product_sku, value)
      )
    );
  }
  if (cursorMatch) {
    const cursorDate = String(paramFor(`$${cursorMatch[1]}`));
    const cursorId = String(paramFor(`$${cursorMatch[2]}`));
    orders = orders.filter((row) => {
      const date = isoDate(row.order_date);
      const orderId = String(row.order_id);
      return date < cursorDate || (date === cursorDate && orderId < cursorId);
    });
  }

  const mapped = orders
    .map((order) => {
      const orderId = String(order.order_id);
      const orgId = String(order.org_id);
      const customer = customers.get(`${orgId}\u0000${String(order.customer_id)}`);
      if (!customer) return undefined;
      const items = itemsByOrder.get(`${orgId}\u0000${orderId}`) ?? [];
      return {
        order_id: orderId,
        display_order_id: orderId.slice(0, 128),
        order_date: isoDate(order.order_date),
        customer_name: String(customer.customer_name).slice(0, 120),
        line_count: items.length,
        total: items.reduce(
          (sum, item) => sum + asNumber(item.quantity) * asNumber(item.unit_price),
          0
        )
      };
    })
    .filter((row): row is FakeRow => row !== undefined)
    .sort((left, right) => {
      const dateCompare = String(right.order_date).localeCompare(String(left.order_date));
      return dateCompare !== 0
        ? dateCompare
        : String(right.order_id).localeCompare(String(left.order_id));
    });

  return mapped.slice(0, limit);
}

function executeSimpleSelect(
  database: FakeDatabase,
  tenantId: string | null,
  bypassRls: boolean,
  sql: string,
  params: unknown[]
): FakeRow[] {
  const match = sql.match(
    /^SELECT\s+([\s\S]+?)\s+FROM\s+(?:public|staging)\.([a-z_]+)(?:\s+AS\s+\w+)?(?:\s+WHERE\s+([\s\S]+?))?(?:\s+LIMIT\s+\$?(\d+))?$/i
  );
  if (!match) {
    throw new Error(`Fake PostgreSQL does not support this SQL: ${sql.slice(0, 200)}`);
  }
  const [, columnList, tableName, where] = match;
  if (!businessTables.includes(tableName as keyof FakeTables)) {
    throw new Error(`Fake PostgreSQL does not know table ${tableName}.`);
  }
  if (/\bJOIN\b/i.test(columnList)) {
    throw new Error(`Fake PostgreSQL does not support this join query: ${sql.slice(0, 200)}`);
  }

  let rows = visibleRows(database, tableName as keyof FakeTables, tenantId, bypassRls);
  if (where) {
    const conditions = where.split(/\s+AND\s+/i).map((condition) => condition.trim());
    for (const condition of conditions) {
      const conditionMatch = condition.match(/^([a-z_]+)\s*=\s*\$(\d+)$/i);
      if (!conditionMatch) {
        throw new Error(`Fake PostgreSQL does not support WHERE ${condition}.`);
      }
      const [, column, placeholder] = conditionMatch;
      const value = params[Number(placeholder) - 1];
      rows = rows.filter((row) => sameText(row[column!], value));
    }
  }

  const columns = columnList.split(",").map((column) => column.trim());
  const projected = rows.map((row) => {
    if (columns.length === 1 && columns[0] === "*") {
      return { ...row };
    }
    const projectedRow: FakeRow = {};
    for (const column of columns) {
      if (!/^[a-z_]+$/i.test(column)) {
        throw new Error(`Fake PostgreSQL does not support projected column ${column}.`);
      }
      projectedRow[column] = row[column];
    }
    return projectedRow;
  });
  return projected;
}

export type FakeClientConfig = {
  connectionString?: string;
  // Setting this models a connector role with BYPASSRLS. The real
  // learn_mcp_connector role is NOBYPASSRLS and normal Worker connections use
  // this default (false); tests set it only to prove planted bugs are caught.
  bypassRls?: boolean;
  [key: string]: unknown;
};

export class Client {
  readonly connectionString: string;
  readonly bypassRls: boolean;
  private inTransaction = false;
  private tenantId: string | null = null;
  private snapshot: string | null = null;

  constructor(config: string | FakeClientConfig = {}) {
    const connectionString =
      typeof config === "string" ? config : config.connectionString;
    if (!connectionString) {
      throw new Error("Fake PostgreSQL Client requires a connection string.");
    }
    this.connectionString = connectionString;
    this.bypassRls = typeof config === "object" && config.bypassRls === true;
    ensureFakeDatabase(connectionString);
  }

  on(_event: string, _listener: (...args: unknown[]) => void): void {
    // The real client registers an error listener; the fake never emits errors.
  }

  async connect(): Promise<void> {
    connectionLog.push(this.connectionString);
    ensureFakeDatabase(this.connectionString);
  }

  async end(): Promise<void> {
    this.inTransaction = false;
    this.tenantId = null;
    this.snapshot = null;
  }

  async query<T extends FakeRow = FakeRow>(
    queryText: string | { text: string; values?: unknown[] },
    values: unknown[] = []
  ): Promise<{ rows: T[]; rowCount: number; command: string }> {
    const sql =
      typeof queryText === "string" ? queryText : queryText.text;
    const params =
      typeof queryText === "string" ? values : (queryText.values ?? []);
    const database = ensureFakeDatabase(this.connectionString);
    const trimmed = sql.trim();
    sqlLog.push({
      connectionString: this.connectionString,
      sql: trimmed,
      params: [...params],
      tenantId: this.tenantId,
      bypassRls: this.bypassRls
    });

    if (/^BEGIN\b/i.test(trimmed)) {
      if (this.inTransaction) {
        throw new Error("Fake PostgreSQL transactions cannot be nested.");
      }
      this.inTransaction = true;
      this.tenantId = null;
      this.snapshot = JSON.stringify(database.tables);
      return result<T>([]);
    }
    if (/^COMMIT\b/i.test(trimmed)) {
      this.inTransaction = false;
      this.tenantId = null;
      this.snapshot = null;
      return result<T>([]);
    }
    if (/^ROLLBACK\b/i.test(trimmed)) {
      if (this.snapshot) {
        database.tables = JSON.parse(this.snapshot) as FakeTables;
      }
      this.inTransaction = false;
      this.tenantId = null;
      this.snapshot = null;
      return result<T>([]);
    }

    if (/set_config\('app\.tenant_id'/i.test(trimmed)) {
      if (this.inTransaction) {
        this.tenantId = params[0] === undefined ? null : String(params[0]);
      }
      return result<T>([{ set_config: this.tenantId } as FakeRow as T]);
    }

    if (/^SELECT\s+1\s+AS\s+connected\b/i.test(trimmed)) {
      return result<T>([{ connected: 1 } as FakeRow as T]);
    }

    if (/FROM\s+information_schema\.columns\b/i.test(trimmed)) {
      const [publicNames, stagingNames] = params as [string[], string[]];
      const rows: FakeRow[] = [];
      for (const name of publicNames ?? []) {
        rows.push({
          table_schema: "public",
          table_name: name,
          column_name: "org_id",
          data_type: "text",
          is_nullable: "NO"
        });
      }
      for (const name of stagingNames ?? []) {
        rows.push({
          table_schema: "staging",
          table_name: name,
          column_name: "org_id",
          data_type: "text",
          is_nullable: "NO"
        });
      }
      return result<T>(rows as T[]);
    }

    if (/FROM\s+pg_constraint\b/i.test(trimmed)) {
      return result<T>([]);
    }

    if (/(?:FROM|INTO)\s+public\.company_settings/i.test(trimmed)) {
      if (/^INSERT\s+INTO\s+public\.company_settings/i.test(trimmed)) {
        const [orgId, currency, month, threshold, updatedBy] = params;
        assertTenantWrite(this.tenantId, orgId, this.bypassRls);
        const existing = database.tables.company_settings.find(
          (row) => row.org_id === orgId
        );
        const next: FakeRow = {
          org_id: String(orgId),
          currency:
            currency === null || currency === undefined
              ? (existing?.currency ?? "USD")
              : String(currency),
          fiscal_year_start_month:
            month === null || month === undefined
              ? Number(existing?.fiscal_year_start_month ?? 1)
              : Number(month),
          sales_threshold:
            threshold === null || threshold === undefined
              ? Number(existing?.sales_threshold ?? 0)
              : Number(threshold),
          updated_by: updatedBy === undefined ? null : String(updatedBy)
        };
        if (existing) {
          Object.assign(existing, next);
        } else {
          database.tables.company_settings.push(next);
        }
        return result<T>([
          {
            currency: next.currency,
            fiscal_year_start_month: next.fiscal_year_start_month,
            sales_threshold: next.sales_threshold
          } as FakeRow as T
        ]);
      }
      const [orgId] = params;
      if (!this.bypassRls && (!this.tenantId || String(orgId) !== this.tenantId)) {
        return result<T>([]);
      }
      const rows = visibleRows(database, "company_settings", this.tenantId, this.bypassRls)
        .filter((row) => row.org_id === orgId)
        .map((row) => ({
          currency: row.currency,
          fiscal_year_start_month: row.fiscal_year_start_month,
          sales_threshold: row.sales_threshold
        }));
      return result<T>(rows as T[]);
    }

    if (
      /^SELECT\s+1\s+FROM\s+public\.customers\s+WHERE\s+org_id\s*=\s*\$1\s+AND\s+customer_id\s*=\s*\$2/i.test(
        trimmed
      )
    ) {
      const [orgId, customerId] = params;
      if (!this.bypassRls && (!this.tenantId || String(orgId) !== this.tenantId)) {
        return result<T>([]);
      }
      const matches = visibleRows(database, "customers", this.tenantId, this.bypassRls).filter(
        (row) =>
          row.org_id === orgId && sameText(row.customer_id, customerId)
      );
      return result<T>(matches.map(() => ({ "?column?": 1 }) as FakeRow as T));
    }

    if (
      /^SELECT\s+product_sku,\s*catalog_price::text\s+AS\s+catalog_price\s+FROM\s+public\.products/i.test(
        trimmed
      )
    ) {
      const [orgId, skus] = params as [unknown, unknown];
      const requested = new Set(((skus as unknown[]) ?? []).map(String));
      if (!this.bypassRls && (!this.tenantId || String(orgId) !== this.tenantId)) {
        return result<T>([]);
      }
      const rows = visibleRows(database, "products", this.tenantId, this.bypassRls)
        .filter(
          (row) =>
            row.org_id === orgId && requested.has(String(row.product_sku))
        )
        .map((row) => ({
          product_sku: row.product_sku,
          catalog_price: String(row.catalog_price)
        }));
      return result<T>(rows as T[]);
    }

    if (
      /^INSERT\s+INTO\s+public\.orders\b/i.test(trimmed)
    ) {
      const [orgId, orderId, orderDate, customerId] = params;
      assertTenantWrite(this.tenantId, orgId, this.bypassRls);
      database.tables.orders.push({
        org_id: String(orgId),
        order_id: String(orderId),
        order_date: isoDate(orderDate),
        customer_id: String(customerId)
      });
      return { ...result<T>([]), rowCount: 1, command: "INSERT" };
    }

    if (
      /^INSERT\s+INTO\s+public\.order_items\b/i.test(trimmed)
    ) {
      const [orgId, orderId, productSku, quantity, unitPrice] = params;
      assertTenantWrite(this.tenantId, orgId, this.bypassRls);
      database.tables.order_items.push({
        org_id: String(orgId),
        order_id: String(orderId),
        product_sku: String(productSku),
        quantity: Number(quantity),
        unit_price: Number(unitPrice)
      });
      return { ...result<T>([]), rowCount: 1, command: "INSERT" };
    }

    if (
      /^SELECT\s+sum\(quantity\s*\*\s*unit_price\)::double\s+precision\s+AS\s+total\s+FROM\s+public\.order_items/i.test(
        trimmed
      )
    ) {
      const [orgId, orderId] = params;
      if (!this.bypassRls && (!this.tenantId || String(orgId) !== this.tenantId)) {
        return result<T>([{ total: 0 } as FakeRow as T]);
      }
      const items = visibleRows(database, "order_items", this.tenantId, this.bypassRls).filter(
        (row) =>
          row.org_id === orgId && sameText(row.order_id, orderId)
      );
      const total = items.reduce(
        (sum, row) => sum + asNumber(row.quantity) * asNumber(row.unit_price),
        0
      );
      return result<T>([{ total } as FakeRow as T]);
    }

    if (/AS\s+display_order_id\b/i.test(trimmed)) {
      return result<T>(
        executeListOrders(
          database,
          this.tenantId,
          this.bypassRls,
          trimmed,
          params
        ) as T[]
      );
    }

    if (/AS\s+flat_rows\b/i.test(trimmed)) {
      return result<T>(
        executeAnomalyQuery(database, this.tenantId, this.bypassRls, params) as T[]
      );
    }

    if (/FROM\s+staging\.flat_sales\b/i.test(trimmed)) {
      const question = detectQuestion(trimmed, true);
      return result<T>(
        questionRowsForFlat({
          database,
          tenantId: this.tenantId,
          bypassRls: this.bypassRls,
          question,
          orgId: String(params[0]),
          startDate: String(params[1]),
          endDate: String(params[2]),
          limit: params[3] === undefined ? 10 : Number(params[3])
        }) as T[]
      );
    }

    if (
      /FROM\s+public\.orders\s+AS\s+o\b/i.test(trimmed) &&
      (/\b(?:JOIN|GROUP BY)\b/i.test(trimmed) ||
        trimmed.includes("'order_count'::text AS label"))
    ) {
      const question = detectQuestion(trimmed, false);
      return result<T>(
        questionRowsForNormalized({
          database,
          tenantId: this.tenantId,
          bypassRls: this.bypassRls,
          question,
          orgId: String(params[0]),
          startDate: String(params[1]),
          endDate: String(params[2]),
          limit: params[3] === undefined ? 10 : Number(params[3])
        }) as T[]
      );
    }

    if (
      /^(?:SELECT)\b/i.test(trimmed) &&
      /FROM\s+(?:public|staging)\./i.test(trimmed)
    ) {
      return result<T>(
        executeSimpleSelect(
          database,
          this.tenantId,
          this.bypassRls,
          trimmed,
          params
        ) as T[]
      );
    }

    throw new Error(
      `Fake PostgreSQL does not support this SQL: ${trimmed.slice(0, 240)}`
    );
  }
}
