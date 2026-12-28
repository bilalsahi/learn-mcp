import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createMcpProtocolHandler, type TenantContext } from "../../src/index.js";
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

async function seedUser(id: string, email: string) {
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
     VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind(id, "Test User", email, now, now)
    .run();
}

async function seedOrganization(orgId: string, name: string) {
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    `INSERT INTO organization (id, name, slug, createdAt)
     VALUES (?, ?, ?, ?)`
  )
    .bind(orgId, name, `slug-${orgId}`, now)
    .run();
}

async function seedMembership(
  id: string,
  orgId: string,
  userId: string,
  role: "admin" | "member"
) {
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    `INSERT INTO member (id, organizationId, userId, role, createdAt)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(id, orgId, userId, role, now)
    .run();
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

function textOf(result: JsonRpcResponse | undefined): string {
  return result?.result?.content?.[0]?.text ?? "";
}

describe("member tools", () => {
  it("lists the signed-in user's companies and marks the current one", async () => {
    const userId = "member-user-list";
    const orgId = "org-list";
    const otherOrgId = "org-list-other";
    await seedUser(userId, "list@example.test");
    await seedOrganization(orgId, "List Company");
    await seedOrganization(otherOrgId, "List Other Company");
    await seedMembership("member-list-1", orgId, userId, "admin");
    await seedMembership("member-list-2", otherOrgId, userId, "member");

    const tenant: TenantContext = Object.freeze({
      orgId,
      userId,
      role: "admin",
      tier: "shared"
    });
    const response = await callTool(tenant, "list_my_companies", {});

    expect(response.result?.isError).toBeUndefined();
    expect(response.result?.structuredContent).toEqual({
      currentCompanyId: orgId,
      companies: [
        { id: orgId, name: "List Company", role: "admin", current: true },
        { id: otherOrgId, name: "List Other Company", role: "member", current: false }
      ],
      guidance: expect.stringContaining("reconnect")
    });
    expect(textOf(response)).toContain("You belong to 2 company membership(s)");
  });

  it("lists no companies for a user with no memberships", async () => {
    const userId = "member-user-none";
    await seedUser(userId, "none@example.test");

    const tenant: TenantContext = Object.freeze({
      orgId: "org-none",
      userId,
      role: "member",
      tier: "shared"
    });
    const response = await callTool(tenant, "list_my_companies", {});

    expect(response.result?.isError).toBeUndefined();
    expect(response.result?.structuredContent).toEqual({
      currentCompanyId: "org-none",
      companies: [],
      guidance: expect.stringContaining("reconnect")
    });
  });

  it("refuses update_company_settings for a member", async () => {
    const tenant: TenantContext = Object.freeze({
      orgId: "org-member-role",
      userId: "user-member-role",
      role: "member",
      tier: "shared"
    });
    const response = await callTool(tenant, "update_company_settings", {
      currency: "EUR"
    });

    expect(response.result?.isError).toBe(true);
    expect(textOf(response)).toContain("403 Forbidden");
  });

  it("refuses invite_member for a member", async () => {
    const tenant: TenantContext = Object.freeze({
      orgId: "org-member-role",
      userId: "user-member-role",
      role: "member",
      tier: "shared"
    });
    const response = await callTool(tenant, "invite_member", {
      email: "someone@example.test",
      role: "member"
    });

    expect(response.result?.isError).toBe(true);
    expect(textOf(response)).toContain("403 Forbidden");
  });

  it("refuses remove_member for a member", async () => {
    const tenant: TenantContext = Object.freeze({
      orgId: "org-member-role",
      userId: "user-member-role",
      role: "member",
      tier: "shared"
    });
    const response = await callTool(tenant, "remove_member", {
      email: "someone@example.test"
    });

    expect(response.result?.isError).toBe(true);
    expect(textOf(response)).toContain("403 Forbidden");
  });

  it("refuses to remove yourself", async () => {
    const userId = "member-self";
    const orgId = "org-self";
    const email = "self@example.test";
    await seedUser(userId, email);
    await seedOrganization(orgId, "Self Company");
    await seedMembership("member-self-1", orgId, userId, "admin");

    const tenant: TenantContext = Object.freeze({
      orgId,
      userId,
      role: "admin",
      tier: "shared"
    });
    const response = await callTool(tenant, "remove_member", { email });

    expect(response.result?.isError).toBe(true);
    expect(textOf(response)).toContain("An admin cannot remove themselves.");
  });

  it("removes a member and keeps the caller's membership", async () => {
    const adminId = "member-rm-admin";
    const memberId = "member-rm-member";
    const targetId = "member-rm-target";
    const orgId = "org-rm";
    const targetEmail = "target@example.test";
    await seedUser(adminId, "admin-rm@example.test");
    await seedUser(memberId, "member-rm@example.test");
    await seedUser(targetId, targetEmail);
    await seedOrganization(orgId, "Remove Company");
    await seedMembership("member-rm-1", orgId, adminId, "admin");
    await seedMembership("member-rm-2", orgId, memberId, "member");
    await seedMembership("member-rm-3", orgId, targetId, "member");

    const tenant: TenantContext = Object.freeze({
      orgId,
      userId: adminId,
      role: "admin",
      tier: "shared"
    });
    const response = await callTool(tenant, "remove_member", { email: targetEmail });

    expect(response.result?.isError).toBeUndefined();
    expect(response.result?.structuredContent).toEqual({
      removed: true,
      email: targetEmail,
      role: "member"
    });
    const target = await env.AUTH_DB
      .prepare(`SELECT id FROM member WHERE userId = ?`)
      .bind(targetId)
      .first<{ id: string }>();
    expect(target).toBeNull();
  });

  it("creates a pending invitation for a new email", async () => {
    const adminId = "member-inv-admin";
    const orgId = "org-inv";
    const email = "newbie@example.test";
    await seedUser(adminId, "admin-inv@example.test");
    await seedOrganization(orgId, "Invite Company");
    await seedMembership("member-inv-1", orgId, adminId, "admin");

    const tenant: TenantContext = Object.freeze({
      orgId,
      userId: adminId,
      role: "admin",
      tier: "shared"
    });
    const response = await callTool(tenant, "invite_member", {
      email,
      role: "member"
    });

    expect(response.result?.isError).toBeUndefined();
    const structured = response.result?.structuredContent as Record<string, unknown>;
    expect(structured.email).toBe(email);
    expect(structured.role).toBe("member");
    expect(structured.status).toBe("pending");
    expect(structured.emailSent).toBe(false);
    expect(typeof structured.invitationId).toBe("string");
    const invitation = await env.AUTH_DB
      .prepare(`SELECT id, email, role, status FROM invitation WHERE email = ?`)
      .bind(email)
      .all<{ id: string; email: string; role: string; status: string }>();
    expect(invitation.results).toHaveLength(1);
    expect(invitation.results[0]?.status).toBe("pending");
  });

  it("refuses to invite an email that is already a member", async () => {
    const adminId = "member-inv2-admin";
    const memberId = "member-inv2-member";
    const orgId = "org-inv2";
    const email = "already@example.test";
    await seedUser(adminId, "admin-inv2@example.test");
    await seedUser(memberId, email);
    await seedOrganization(orgId, "Invite Two Company");
    await seedMembership("member-inv2-1", orgId, adminId, "admin");
    await seedMembership("member-inv2-2", orgId, memberId, "member");

    const tenant: TenantContext = Object.freeze({
      orgId,
      userId: adminId,
      role: "admin",
      tier: "shared"
    });
    const response = await callTool(tenant, "invite_member", {
      email,
      role: "member"
    });

    expect(response.result?.isError).toBe(true);
    expect(textOf(response)).toContain(
      "This email address is already a member of this company."
    );
  });
});
