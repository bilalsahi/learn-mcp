import { z } from "zod";

export type TenantRole = "member" | "admin";
export type TenantTier = "shared" | "enterprise";

export type TenantContext = Readonly<{
  orgId: string;
  userId: string;
  role: TenantRole;
  tier: TenantTier;
}>;

export type TenantEnvelope = Readonly<{
  orgId: string;
  userId: string;
  requestId: string;
}>;

export type VerifiedTokenClaims = {
  sub?: unknown;
  orgId?: unknown;
};

export type TenantResolutionFailure =
  | "missing_claims"
  | "not_a_member"
  | "invalid_role"
  | "invalid_tier";

export type TenantResolution =
  | { ok: true; tenant: TenantContext }
  | { ok: false; failure: TenantResolutionFailure };

export type TenantTierResolver = (orgId: string) => TenantTier | Promise<TenantTier>;

const TENANT_ID_MAX_LENGTH = 256;
const REQUEST_ID_MAX_LENGTH = 128;
const TENANT_KEY_MAX_LENGTH = 512;
// Colons separate the parts of KV keys and Durable Object names. Control
// characters are rejected so an identifier cannot forge a log line or key.
const FORBIDDEN_IDENTIFIER_CHARACTERS = /[\u0000-\u001f\u007f:]/;

function isSafeTenantIdentifier(value: string, maxLength: number): boolean {
  return (
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !FORBIDDEN_IDENTIFIER_CHARACTERS.test(value)
  );
}

function assertTenantIdentifier(label: string, value: string): void {
  if (
    typeof value !== "string" ||
    !isSafeTenantIdentifier(value, TENANT_ID_MAX_LENGTH)
  ) {
    throw new Error(`Invalid ${label} for a tenant-scoped name.`);
  }
}

const tenantIdentifierSchema = z
  .string()
  .refine((value) => isSafeTenantIdentifier(value, TENANT_ID_MAX_LENGTH), {
    message:
      "Tenant identifiers must be non-empty and must not contain colons or control characters."
  });

const requestIdSchema = z
  .string()
  .refine((value) => isSafeTenantIdentifier(value, REQUEST_ID_MAX_LENGTH), {
    message:
      "Request IDs must be non-empty and must not contain colons or control characters."
  });

export const tenantEnvelopeSchema = z
  .object({
    orgId: tenantIdentifierSchema,
    userId: tenantIdentifierSchema,
    requestId: requestIdSchema
  })
  .strict();

export function createTenantEnvelope(
  ctx: TenantContext,
  requestId: string
): TenantEnvelope {
  return Object.freeze(
    tenantEnvelopeSchema.parse({
      orgId: ctx.orgId,
      userId: ctx.userId,
      requestId
    })
  );
}

export function parseTenantEnvelope(value: unknown): TenantEnvelope {
  return Object.freeze(tenantEnvelopeSchema.parse(value));
}

/**
 * Resolves the one tenant context for an authenticated MCP request.
 *
 * The company and user come only from the verified token claims. Membership
 * and the current role are read from D1 on every call, so a removed member or
 * a demoted admin loses access on the next request even while the token is
 * still valid. The tier resolver defaults to the shared tier for direct
 * callers; `/mcp` supplies the tenant registry lookup from `tenant-router.ts`.
 */
export async function resolveTenantContext(
  authDatabase: Env["AUTH_DB"],
  claims: VerifiedTokenClaims,
  resolveTier: TenantTierResolver = () => "shared"
): Promise<TenantResolution> {
  const userId =
    typeof claims.sub === "string" && isSafeTenantIdentifier(claims.sub, TENANT_ID_MAX_LENGTH)
      ? claims.sub
      : undefined;
  const orgId =
    typeof claims.orgId === "string" && isSafeTenantIdentifier(claims.orgId, TENANT_ID_MAX_LENGTH)
      ? claims.orgId
      : undefined;

  if (!userId || !orgId) {
    return { ok: false, failure: "missing_claims" };
  }

  const membership = await authDatabase
    .prepare(
      `SELECT role
       FROM member
       WHERE organizationId = ? AND userId = ?`
    )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!membership) {
    return { ok: false, failure: "not_a_member" };
  }

  if (membership.role !== "admin" && membership.role !== "member") {
    return { ok: false, failure: "invalid_role" };
  }

  let tier: unknown;
  try {
    tier = await resolveTier(orgId);
  } catch {
    // An unreadable or invalid registry entry must fail closed rather than
    // silently routing the request to a database.
    return { ok: false, failure: "invalid_tier" };
  }
  if (tier !== "shared" && tier !== "enterprise") {
    return { ok: false, failure: "invalid_tier" };
  }

  return {
    ok: true,
    tenant: Object.freeze({
      orgId,
      userId,
      role: membership.role,
      tier
    })
  };
}

/**
 * Builds a Workers KV or cache key whose first part is always the verified
 * company ID. Never pass a model- or user-supplied company ID as `ctx`.
 */
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  assertTenantIdentifier("company ID", ctx.orgId);
  if (parts.length === 0) {
    throw new Error("tenantKey requires at least one key part.");
  }

  for (const part of parts) {
    assertTenantIdentifier("key part", part);
  }

  const key = ["org", ctx.orgId, ...parts].join(":");
  if (key.length > TENANT_KEY_MAX_LENGTH) {
    throw new Error("The tenant-scoped key is too long.");
  }
  return key;
}

/**
 * Builds a Durable Object name from the verified company and user IDs, or from
 * the company ID alone for company-wide state. Never build it from tool input.
 */
export function tenantObjectName(
  ctx: TenantContext,
  scope: "user" | "company" = "user"
): string {
  assertTenantIdentifier("company ID", ctx.orgId);
  if (scope === "company") {
    return `org:${ctx.orgId}`;
  }

  assertTenantIdentifier("user ID", ctx.userId);
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}
