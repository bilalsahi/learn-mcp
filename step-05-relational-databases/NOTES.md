Live MCP server URL: https://learn-mcp-step-05.dasging-dude.workers.dev/mcp

# Step 05: Sales data normalization

The sample starts in `staging.flat_sales`: 48 sale rows across 2025. Customer details are repeated on every row, and four rows deliberately put two SKUs, product names and categories into semicolon-separated cells. The first migration's `flat_sales_id` is a surrogate primary key so every source row can be traced through the teaching migrations.

## First normal form

**Rule:** each cell contains one value, and each row describes one product on an order.

In the four bundled rows, `product_sku`, `product_name` and `product_category` contain more than one value. Migration `0002_first_normal_form.sql` splits those arrays into atomic rows in `staging.sales_1nf`. The bundle's $22.75 is separated into the sample prices for `LBL-100` ($18.50) and `TAPE-50` ($4.25). The result has 52 product rows. Customer details and product descriptions still repeat.

Each 1NF row carries `org_id`. Its primary key is `(org_id, source_flat_sales_id, line_position)`; its business key for this sample is `(org_id, order_ref, product_sku)`.

## Second normal form

**Rule:** every non-key fact depends on the whole key, not just part of a composite key.

In `staging.sales_1nf`, order date and customer details depend on `(org_id, order_ref)`, not on the full order-and-product key. Product name, category and catalog price depend on `(org_id, product_sku)`. Migration `0003_second_normal_form.sql` separates those facts into `staging.orders_2nf` and `staging.products_2nf`; `staging.order_items_2nf` keeps the order/product pair, quantity and sale-time `unit_price`.

The 2NF tables still have transitive dependencies: an order's `customer_ref` determines the customer's name, email and city; a product's `category_id` determines its category name.

## Third normal form

**Rule:** non-key facts depend on the key, the whole key and nothing but the key.

Migration `0004_third_normal_form.sql` removes those transitive dependencies:

- `customers` stores each customer's name, email and city once.
- `categories` stores category names once.
- `products` stores product facts and refers to a category by `(org_id, category_id)`.
- `orders` refers to its customer by `(org_id, customer_id)`.
- `order_items` refers to its order and product using keys that both include `org_id`.

Every table's primary key contains `org_id`; every foreign key between business tables includes it too. The `NOT NULL`, `CHECK`, `UNIQUE` and composite foreign-key constraints make invalid or cross-company references fail in Postgres.

`order_items.unit_price` is deliberately retained even though `products.catalog_price` exists. It is the price agreed at the time of sale, not a duplicate of today's catalog value. Changing a product's catalog price must not rewrite historical orders or revenue.

## Demo company and personal seed

The sample rows belong to the demo tenant `demo-stockroom`. This ID represents a company in the business data; it is not an auth account. To copy the sample into a signed-in company's Neon tenant, use its verified organization ID as the script argument:

```text
npm run db:seed -- <your-org-id>
```

The script copies in one transaction and refuses to seed a target that already has business data. The organization ID comes from the signed-in company in Better Auth, never from an MCP tool argument.

## Read-only sales tools

- `describe_schema` returns the sales and staging tables, columns and primary, unique and foreign keys.
- `answer_business_question` accepts one of ten named questions and an inclusive date range; each option selects a fixed parameterized query.
- `compare_designs` runs a named question against the tenant's flat and normalized sales, then reports answer differences and repeated-value anomalies.

All three tools get the company ID from the verified signed-in tenant, never from model input. They accept no SQL. For database-backed checks, set `TEST_DATABASE_URL` in the ignored `.dev.vars` to a separate PostgreSQL test database with the Step 05 migrations and demo data applied, then run `npm run test:db`. The check refuses to use the same host and database path as `DATABASE_URL` and calls the MCP tools against PostgreSQL rather than mocking the SQL layer.

## Entity relationship diagram

```mermaid
erDiagram
    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text customer_name
        text customer_email UK
        text customer_city
    }
    CATEGORIES {
        text org_id PK
        text category_id PK
        text category_name UK
    }
    PRODUCTS {
        text org_id PK
        text product_sku PK
        text product_name
        text category_id FK
        numeric catalog_price
    }
    ORDERS {
        text org_id PK
        text order_id PK
        date order_date
        text customer_id FK
    }
    ORDER_ITEMS {
        text org_id PK
        text order_id PK, FK
        text product_sku PK, FK
        integer quantity
        numeric unit_price
    }

    CUSTOMERS ||--o{ ORDERS : places
    CATEGORIES ||--o{ PRODUCTS : groups
    ORDERS ||--|{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : sold_as
```

Every relationship above is a composite foreign key: the `org_id` on the child row must match the `org_id` on the parent row as well as the referenced ID.
