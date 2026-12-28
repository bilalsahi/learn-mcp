import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpProtocolHandler } from "../../src/index.js";
import {
  createTenantEnvelope,
  parseTenantEnvelope,
  resolveTenantContext,
  tenantEnvelopeSchema,
  tenantKey,
  tenantObjectName,
  type TenantContext
} from "../../src/tenant.js";
import { resolveTenantTier } from "../../src/tenant-router.js";
import { ensureControlPlaneSchema } from "./test-schema.js";

type JsonRpcResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  };
  error?: { message?: string };
};

beforeAll(async () => {
  await ensureControlPlaneSchema();
});

async function seedMembership(role: "admin" | "member") {
  const id = crypto.randomUUID();
  const userId = `tenant-user-${id}`;
  const orgId = `tenant-org-${id}`;
  const now = new Date().toISOString();

  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).bind(userId, "Tenant Test User", `${userId}@example.test`, now, now),
    env.AUTH_DB.prepare(
      `INSERT INTO organization (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind(orgId, `Company ${id.slice(0, 8)}`, `company-${id}`, now),
    env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(`member-${id}`, orgId, userId, role, now)
  ]);

  return { userId, orgId };
}

async function callTool(
  tenant: TenantContext,
  name: string,
  args: Record<string, unknown>
): Promise<JsonRpcResponse> {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": "tools/call",
    "Mcp-Name": name
  });
  const response = await createMcpProtocolHandler(tenant).fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {}
          }
        }
      })
    })
  );

  expect(response.status, await response.clone().text()).toBe(200);
  const responseText = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  const jsonText = contentType.includes("text/event-stream")
    ? responseText
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"))
        ?.slice("data:".length)
        .trim()
    : responseText;
  expect(jsonText).toBeDefined();
  return JSON.parse(jsonText!) as JsonRpcResponse;
}

describe("tenant context resolution", () => {
  it("resolves a frozen context from the token claims and membership row", async () => {
    const { userId, orgId } = await seedMembership("member");
    const resolution = await resolveTenantContext(env.AUTH_DB, { sub: userId, orgId });

    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;

    expect(resolution.tenant).toEqual({
      orgId,
      userId,
      role: "member",
      tier: "shared"
    });
    expect(Object.isFrozen(resolution.tenant)).toBe(true);
  });

  it("refuses a token without a valid user or company identity", async () => {
    const { userId, orgId } = await seedMembership("member");

    for (const claims of [
      {},
      { sub: userId },
      { orgId },
      { sub: "", orgId },
      { sub: userId, orgId: "" },
      { sub: 42, orgId },
      { sub: userId, orgId: `${orgId}:other` },
      { sub: userId, orgId: ` ${orgId}` }
    ]) {
      const resolution = await resolveTenantContext(env.AUTH_DB, claims);
      expect(resolution).toEqual({ ok: false, failure: "missing_claims" });
    }
  });

  it("refuses a token for a company where the user is not a member", async () => {
    const member = await seedMembership("member");
    const otherCompany = await seedMembership("admin");

    const resolution = await resolveTenantContext(env.AUTH_DB, {
      sub: member.userId,
      orgId: otherCompany.orgId
    });

    expect(resolution).toEqual({ ok: false, failure: "not_a_member" });
  });

  it("refuses a removed member's token even though its claims are unchanged", async () => {
    const { userId, orgId } = await seedMembership("member");
    const claims = { sub: userId, orgId };

    const beforeRemoval = await resolveTenantContext(env.AUTH_DB, claims);
    expect(beforeRemoval.ok).toBe(true);

    await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, userId)
      .run();

    const afterRemoval = await resolveTenantContext(env.AUTH_DB, claims);
    expect(afterRemoval).toEqual({ ok: false, failure: "not_a_member" });
  });

  it("reads the current role on every request and refuses a demoted admin's admin tool call", async () => {
    const { userId, orgId } = await seedMembership("admin");
    const claims = { sub: userId, orgId };

    const adminResolution = await resolveTenantContext(env.AUTH_DB, claims);
    expect(adminResolution.ok).toBe(true);
    if (!adminResolution.ok) return;
    expect(adminResolution.tenant.role).toBe("admin");

    const allowed = await callTool(adminResolution.tenant, "list_company_members", {});
    expect(allowed.result?.isError).toBeUndefined();
    expect(allowed.result?.content?.[0]?.text).toContain("Found 1 company member");

    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, userId)
      .run();

    const demotedResolution = await resolveTenantContext(env.AUTH_DB, claims);
    expect(demotedResolution.ok).toBe(true);
    if (!demotedResolution.ok) return;
    expect(demotedResolution.tenant.role).toBe("member");

    const refused = await callTool(demotedResolution.tenant, "list_company_members", {});
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content?.[0]?.text).toContain("403 Forbidden");
  });

  it("refuses a membership row with an unknown role", async () => {
    const { userId, orgId } = await seedMembership("member");
    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'owner' WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, userId)
      .run();

    const resolution = await resolveTenantContext(env.AUTH_DB, { sub: userId, orgId });
    expect(resolution).toEqual({ ok: false, failure: "invalid_role" });
  });

  it("reads a company's tier from the D1 tenants registry and defaults to shared", async () => {
    const { userId, orgId } = await seedMembership("member");
    const now = new Date().toISOString();

    // A company without a tenants row starts on the shared tier.
    expect(await resolveTenantTier(env.AUTH_DB, orgId)).toBe("shared");

    await env.AUTH_DB.prepare(
      `INSERT INTO tenants (org_id, tier, database_binding, created_at, updated_at)
       VALUES (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE', ?, ?)`
    )
      .bind(orgId, now, now)
      .run();

    expect(await resolveTenantTier(env.AUTH_DB, orgId)).toBe("enterprise");
    const resolution = await resolveTenantContext(
      env.AUTH_DB,
      { sub: userId, orgId },
      (resolvedOrgId) => resolveTenantTier(env.AUTH_DB, resolvedOrgId)
    );
    expect(resolution.ok).toBe(true);
    if (resolution.ok) {
      expect(resolution.tenant.tier).toBe("enterprise");
    }
  });

  it("accepts a tier from the resolver and rejects an invalid tier", async () => {
    const { userId, orgId } = await seedMembership("member");
    const claims = { sub: userId, orgId };

    const enterprise = await resolveTenantContext(env.AUTH_DB, claims, (resolvedOrgId) => {
      expect(resolvedOrgId).toBe(orgId);
      return "enterprise";
    });
    expect(enterprise.ok).toBe(true);
    if (enterprise.ok) {
      expect(enterprise.tenant.tier).toBe("enterprise");
    }

    const invalid = await resolveTenantContext(
      env.AUTH_DB,
      claims,
      () => "gold" as never
    );
    expect(invalid).toEqual({ ok: false, failure: "invalid_tier" });
  });
});

describe("tenant-scoped helpers", () => {
  const acme: TenantContext = Object.freeze({
    orgId: "org-acme",
    userId: "user-ana",
    role: "admin",
    tier: "shared"
  });
  const acmeOtherUser: TenantContext = Object.freeze({
    orgId: "org-acme",
    userId: "user-luis",
    role: "member",
    tier: "shared"
  });
  const cedar: TenantContext = Object.freeze({
    orgId: "org-cedar",
    userId: "user-ana",
    role: "member",
    tier: "enterprise"
  });

  it("builds KV keys that always start with the verified company", () => {
    expect(tenantKey(acme, "settings")).toBe("org:org-acme:settings");
    expect(tenantKey(acme, "cache", "orders", "page-2")).toBe(
      "org:org-acme:cache:orders:page-2"
    );
    expect(tenantKey(acme, "settings")).toBe(tenantKey(acmeOtherUser, "settings"));
    expect(tenantKey(acme, "settings")).not.toBe(tenantKey(cedar, "settings"));
  });

  it("refuses empty, unsafe or oversized KV key parts", () => {
    expect(() => tenantKey(acme)).toThrow(/at least one key part/);
    expect(() => tenantKey(acme, "")).toThrow(/Invalid key part/);
    expect(() => tenantKey(acme, "settings:other")).toThrow(/Invalid key part/);
    expect(() => tenantKey(acme, "x".repeat(512))).toThrow(/Invalid key part/);
    expect(() =>
      tenantKey(
        acme,
        "x".repeat(100),
        "x".repeat(100),
        "x".repeat(100),
        "x".repeat(100),
        "x".repeat(100),
        "x".repeat(100)
      )
    ).toThrow(/too long/);
    expect(() =>
      tenantKey(Object.freeze({ ...acme, orgId: "" }), "settings")
    ).toThrow(/Invalid company ID/);
  });

  it("builds Durable Object names for a user and for the whole company", () => {
    expect(tenantObjectName(acme)).toBe("org:org-acme:user:user-ana");
    expect(tenantObjectName(acme, "user")).toBe("org:org-acme:user:user-ana");
    expect(tenantObjectName(acme, "company")).toBe("org:org-acme");
    expect(tenantObjectName(acme)).not.toBe(tenantObjectName(acmeOtherUser));
    expect(tenantObjectName(acme)).not.toBe(tenantObjectName(cedar));
    expect(tenantObjectName(acme, "company")).not.toBe(
      tenantObjectName(cedar, "company")
    );
    expect(() =>
      tenantObjectName(Object.freeze({ ...acme, userId: "user:ana" }))
    ).toThrow(/Invalid user ID/);
  });

  it("creates and parses a frozen TenantEnvelope bound to company and user", () => {
    const envelope = createTenantEnvelope(acme, "request-123");

    expect(envelope).toEqual({
      orgId: "org-acme",
      userId: "user-ana",
      requestId: "request-123"
    });
    expect(Object.isFrozen(envelope)).toBe(true);
    expect("role" in envelope).toBe(false);
    expect("tier" in envelope).toBe(false);

    const roundTrip = parseTenantEnvelope(JSON.parse(JSON.stringify(envelope)));
    expect(roundTrip).toEqual(envelope);
    expect(Object.isFrozen(roundTrip)).toBe(true);

    expect(
      tenantEnvelopeSchema.safeParse({
        ...envelope,
        role: "admin"
      }).success
    ).toBe(false);
    expect(() => parseTenantEnvelope({ ...envelope, requestId: "" })).toThrow();
    expect(() => createTenantEnvelope(acme, "request:123")).toThrow();
    expect(() =>
      parseTenantEnvelope({ ...envelope, orgId: undefined })
    ).toThrow();
  });
});
