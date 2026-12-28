import { type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { tenantKey, type TenantContext } from "./tenant.js";
import type { TenantDatabase } from "./tenant-router.js";

// Small, read-mostly company settings are cached in Workers KV under
// org:<orgId>:settings. The value is always written and cleared through the
// tenant helper, never from a key supplied by the model or the user.
export type SettingsKv = Pick<KVNamespace, "get" | "put" | "delete">;

const SETTINGS_CACHE_TTL_SECONDS = 3600;

const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, "Currency must be a three-letter ISO 4217 code such as USD.");

export const companySettingsSchema = z
  .object({
    currency: currencySchema,
    fiscalYearStartMonth: z.number().int().min(1).max(12),
    salesThreshold: z.number().min(0).max(9_999_999_999.99)
  })
  .strict();

export type CompanySettings = z.infer<typeof companySettingsSchema>;

export const DEFAULT_COMPANY_SETTINGS: Readonly<CompanySettings> = Object.freeze({
  currency: "USD",
  fiscalYearStartMonth: 1,
  salesThreshold: 0
});

export const updateCompanySettingsInputSchema = z
  .object({
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/, "Currency must be a three-letter ISO 4217 code such as USD.")
      .describe("Three-letter ISO 4217 currency code, such as USD or EUR.")
      .optional(),
    fiscalYearStartMonth: z
      .number()
      .int()
      .min(1)
      .max(12)
      .describe("Month the fiscal year starts, from 1 (January) to 12 (December).")
      .optional(),
    salesThreshold: z
      .number()
      .min(0)
      .max(9_999_999_999.99)
      .describe("Non-negative sales threshold amount in the company's currency.")
      .optional()
  })
  .strict()
  .refine(
    (value) =>
      value.currency !== undefined ||
      value.fiscalYearStartMonth !== undefined ||
      value.salesThreshold !== undefined,
    { message: "Provide at least one company setting to update." }
  );

export type CompanySettingsUpdate = z.infer<typeof updateCompanySettingsInputSchema>;

type SettingsRow = {
  currency: string;
  fiscal_year_start_month: number | string;
  sales_threshold: number | string;
};

function parseSettingsRow(row: SettingsRow): CompanySettings {
  const parsed = companySettingsSchema.safeParse({
    currency: row.currency,
    fiscalYearStartMonth: Number(row.fiscal_year_start_month),
    salesThreshold: Number(row.sales_threshold)
  });
  if (!parsed.success) {
    throw new Error("The company settings row is not in the expected format.");
  }
  return parsed.data;
}

function settingsKey(tenant: TenantContext): string {
  return tenantKey(tenant, "settings");
}

export async function readSettingsCache(
  settingsKv: SettingsKv,
  tenant: TenantContext
): Promise<CompanySettings | undefined> {
  try {
    const cached = await settingsKv.get(settingsKey(tenant));
    if (cached === null) {
      return undefined;
    }
    const parsed = companySettingsSchema.safeParse(JSON.parse(cached));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // A cache outage or a malformed cache entry falls back to Neon.
    console.error("Company settings cache could not be read.");
    return undefined;
  }
}

export async function writeSettingsCache(
  settingsKv: SettingsKv,
  tenant: TenantContext,
  settings: CompanySettings
): Promise<void> {
  try {
    await settingsKv.put(settingsKey(tenant), JSON.stringify(settings), {
      expirationTtl: SETTINGS_CACHE_TTL_SECONDS
    });
  } catch {
    // The database remains the source of truth when the cache is unavailable.
    console.error("Company settings cache could not be written.");
  }
}

export async function clearSettingsCache(
  settingsKv: SettingsKv,
  tenant: TenantContext
): Promise<void> {
  try {
    await settingsKv.delete(settingsKey(tenant));
  } catch {
    console.error("Company settings cache could not be cleared.");
  }
}

export async function getCompanySettings(input: {
  database: TenantDatabase;
  settingsKv: SettingsKv;
  tenant: TenantContext;
}): Promise<CompanySettings> {
  const cached = await readSettingsCache(input.settingsKv, input.tenant);
  if (cached) {
    return cached;
  }

  const settings = await input.database.forTenant(async (client) => {
    const result = await client.query<SettingsRow>(
      `SELECT currency, fiscal_year_start_month, sales_threshold
       FROM public.company_settings
       WHERE org_id = $1`,
      [input.tenant.orgId]
    );
    const row = result.rows[0];
    return row ? parseSettingsRow(row) : { ...DEFAULT_COMPANY_SETTINGS };
  });

  await writeSettingsCache(input.settingsKv, input.tenant, settings);
  return settings;
}

export async function updateCompanySettings(input: {
  database: TenantDatabase;
  settingsKv: SettingsKv;
  tenant: TenantContext;
  update: CompanySettingsUpdate;
}): Promise<CompanySettings> {
  const { tenant, update } = input;
  const currency = update.currency?.toUpperCase() ?? null;
  const fiscalYearStartMonth = update.fiscalYearStartMonth ?? null;
  const salesThreshold = update.salesThreshold ?? null;

  const settings = await input.database.forTenant(async (client) => {
    const result = await client.query<SettingsRow>(
      `INSERT INTO public.company_settings
         (org_id, currency, fiscal_year_start_month, sales_threshold, updated_at, updated_by)
       VALUES ($1, COALESCE($2, 'USD'), COALESCE($3::integer, 1), COALESCE($4::numeric, 0), now(), $5)
       ON CONFLICT (org_id) DO UPDATE SET
         currency = COALESCE($2, public.company_settings.currency),
         fiscal_year_start_month = COALESCE($3::integer, public.company_settings.fiscal_year_start_month),
         sales_threshold = COALESCE($4::numeric, public.company_settings.sales_threshold),
         updated_at = now(),
         updated_by = $5
       RETURNING currency, fiscal_year_start_month, sales_threshold`,
      [tenant.orgId, currency, fiscalYearStartMonth, salesThreshold, tenant.userId]
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error("The company settings update returned no row.");
    }
    return parseSettingsRow(row);
  });

  await clearSettingsCache(input.settingsKv, tenant);
  return settings;
}

function toolText(summary: string, data: unknown): string {
  return `${summary}\n\n${JSON.stringify(data)}`;
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true
  };
}

export function registerCompanySettingsTools(
  server: McpServer,
  tenant: TenantContext,
  database: TenantDatabase,
  settingsKv: SettingsKv
): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Get the signed-in company's business settings: currency, fiscal year start month and sales threshold. Results are scoped to the company in the verified access token and cached per company.",
      inputSchema: z.object({}).strict(),
      outputSchema: companySettingsSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async () => {
      try {
        const settings = await getCompanySettings({ database, settingsKv, tenant });
        return {
          content: [
            {
              type: "text",
              text: toolText(
                `Company settings: currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStartMonth}, sales threshold ${settings.salesThreshold}.`,
                settings
              )
            }
          ],
          structuredContent: settings
        };
      } catch (error) {
        console.error("get_company_settings failed while reading company settings.");
        return errorResult(
          "Could not read company settings. Check the Neon connection and confirm the database migrations have been applied."
        );
      }
    }
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Update the signed-in company's currency, fiscal year start month or sales threshold. Only a company admin can use this tool; the company is taken from the verified access token. The settings cache is cleared after a successful update.",
      inputSchema: updateCompanySettingsInputSchema,
      outputSchema: companySettingsSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async (update) => {
      if (tenant.role !== "admin") {
        return errorResult("403 Forbidden: only a company admin can update company settings.");
      }

      try {
        const settings = await updateCompanySettings({
          database,
          settingsKv,
          tenant,
          update
        });
        return {
          content: [
            {
              type: "text",
              text: toolText(
                `Updated company settings: currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStartMonth}, sales threshold ${settings.salesThreshold}.`,
                settings
              )
            }
          ],
          structuredContent: settings
        };
      } catch (error) {
        console.error("update_company_settings failed while writing company settings.");
        return errorResult(
          "Could not update company settings. Check the Neon connection and confirm the database migrations have been applied."
        );
      }
    }
  );
}
