import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ensureControlPlaneSchema } from "./test-schema.js";

beforeAll(async () => {
  await ensureControlPlaneSchema();
});

function cookieHeader(response: Response): string {
  const setCookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") ?? ""];
  return setCookies
    .filter(Boolean)
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function signUp(email: string, name: string) {
  const response = await exports.default.fetch(
    new Request("https://example.com/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://example.com" },
      body: JSON.stringify({ email, password: "Password123!", name })
    })
  );
  expect(response.ok, await response.clone().text()).toBe(true);
  const cookie = cookieHeader(response);
  expect(cookie).toContain("session_token");
  const body = (await response.json()) as { user: { id: string } };
  return { cookie, userId: body.user.id, email };
}

async function setEmailVerified(userId: string) {
  await env.AUTH_DB.prepare(`UPDATE "user" SET emailVerified = 1 WHERE id = ?`)
    .bind(userId)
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

async function seedInvitation(input: {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  inviterId: string;
}) {
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      input.id,
      input.organizationId,
      input.email,
      input.role,
      input.status,
      input.expiresAt,
      now,
      input.inviterId
    )
    .run();
}

function futureDate() {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString();
}

describe("invitation acceptance page", () => {
  it("requires a signed-in session to open an invitation link", async () => {
    const response = await exports.default.fetch(
      new Request("https://example.com/accept-invitation?id=some-invitation-id")
    );
    expect(response.status).toBe(401);
    expect(await response.text()).toContain(
      "Sign in before accepting a company invitation."
    );
  });

  it("shows the invitation to a signed-in user with a verified matching email", async () => {
    const id = crypto.randomUUID();
    const inviter = await signUp(`inviter-page-${id}@example.test`, "Inviter");
    const invitee = await signUp(`invitee-page-${id}@example.test`, "Invitee");
    await setEmailVerified(invitee.userId);
    const orgId = `org-page-${id}`;
    await seedOrganization(orgId, "Page Invite Company");
    const invitationId = `invitation-page-${id}`;
    await seedInvitation({
      id: invitationId,
      organizationId: orgId,
      email: invitee.email,
      role: "member",
      status: "pending",
      expiresAt: futureDate(),
      inviterId: inviter.userId
    });

    const response = await exports.default.fetch(
      new Request(`https://example.com/accept-invitation?id=${invitationId}`, {
        headers: { cookie: invitee.cookie }
      })
    );
    expect(response.status, await response.clone().text()).toBe(200);
    const html = await response.text();
    expect(html).toContain("Accept company invitation");
    expect(html).toContain("Page Invite Company");
    expect(html).toContain("Accept invitation");
  });

  it("accepts the invitation only for the invited company", async () => {
    const id = crypto.randomUUID();
    const inviter = await signUp(`inviter-accept-${id}@example.test`, "Inviter");
    const invitee = await signUp(`invitee-accept-${id}@example.test`, "Invitee");
    await setEmailVerified(invitee.userId);
    const orgId = `org-accept-${id}`;
    const otherOrgId = `org-accept-other-${id}`;
    await seedOrganization(orgId, "Accept Company");
    await seedOrganization(otherOrgId, "Other Company");
    const invitationId = `invitation-accept-${id}`;
    await seedInvitation({
      id: invitationId,
      organizationId: orgId,
      email: invitee.email,
      role: "member",
      status: "pending",
      expiresAt: futureDate(),
      inviterId: inviter.userId
    });

    const response = await exports.default.fetch(
      new Request("https://example.com/api/auth/organization/accept-invitation", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://example.com",
          cookie: invitee.cookie
        },
        body: JSON.stringify({ invitationId })
      })
    );
    expect(response.ok, await response.clone().text()).toBe(true);

    const memberships = await env.AUTH_DB.prepare(
      `SELECT organizationId FROM member WHERE userId = ?`
    )
      .bind(invitee.userId)
      .all<{ organizationId: string }>();
    expect(memberships.results).toEqual([{ organizationId: orgId }]);
    const invitation = await env.AUTH_DB.prepare(
      `SELECT status FROM invitation WHERE id = ?`
    )
      .bind(invitationId)
      .first<{ status: string }>();
    expect(invitation?.status).toBe("accepted");
  });

  it("refuses acceptance for a different email", async () => {
    const id = crypto.randomUUID();
    const inviter = await signUp(`inviter-wrong-${id}@example.test`, "Inviter");
    const invitee = await signUp(`invitee-wrong-${id}@example.test`, "Invitee");
    await setEmailVerified(invitee.userId);
    const orgId = `org-wrong-${id}`;
    await seedOrganization(orgId, "Wrong Email Company");
    const invitationId = `invitation-wrong-${id}`;
    await seedInvitation({
      id: invitationId,
      organizationId: orgId,
      email: `someone-else-${id}@example.test`,
      role: "member",
      status: "pending",
      expiresAt: futureDate(),
      inviterId: inviter.userId
    });

    const response = await exports.default.fetch(
      new Request(`https://example.com/accept-invitation?id=${invitationId}`, {
        headers: { cookie: invitee.cookie }
      })
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toContain(
      "This invitation was issued to a different email address."
    );
  });

  it("refuses acceptance with an unverified email", async () => {
    const id = crypto.randomUUID();
    const inviter = await signUp(`inviter-unverified-${id}@example.test`, "Inviter");
    const invitee = await signUp(`invitee-unverified-${id}@example.test`, "Invitee");
    const orgId = `org-unverified-${id}`;
    await seedOrganization(orgId, "Unverified Company");
    const invitationId = `invitation-unverified-${id}`;
    await seedInvitation({
      id: invitationId,
      organizationId: orgId,
      email: invitee.email,
      role: "member",
      status: "pending",
      expiresAt: futureDate(),
      inviterId: inviter.userId
    });

    const response = await exports.default.fetch(
      new Request(`https://example.com/accept-invitation?id=${invitationId}`, {
        headers: { cookie: invitee.cookie }
      })
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toContain(
      "Verify your email address before accepting this invitation."
    );
  });

  it("refuses an expired invitation", async () => {
    const id = crypto.randomUUID();
    const inviter = await signUp(`inviter-expired-${id}@example.test`, "Inviter");
    const invitee = await signUp(`invitee-expired-${id}@example.test`, "Invitee");
    await setEmailVerified(invitee.userId);
    const orgId = `org-expired-${id}`;
    await seedOrganization(orgId, "Expired Company");
    const invitationId = `invitation-expired-${id}`;
    await seedInvitation({
      id: invitationId,
      organizationId: orgId,
      email: invitee.email,
      role: "member",
      status: "pending",
      expiresAt: new Date(Date.now() - 60 * 1000).toISOString(),
      inviterId: inviter.userId
    });

    const response = await exports.default.fetch(
      new Request(`https://example.com/accept-invitation?id=${invitationId}`, {
        headers: { cookie: invitee.cookie }
      })
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("This invitation is not available.");
  });

  it("refuses an invitation link without an id", async () => {
    const response = await exports.default.fetch(
      new Request("https://example.com/accept-invitation")
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("This invitation link is invalid.");
  });
});
