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

async function seedOrganization(orgId: string, name: string) {
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    `INSERT INTO organization (id, name, slug, createdAt)
     VALUES (?, ?, ?, ?)`
  )
    .bind(orgId, name, `slug-${orgId}`, now)
    .run();
}

async function seedMembership(orgId: string, userId: string, role: "admin" | "member") {
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    `INSERT INTO member (id, organizationId, userId, role, createdAt)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(`member-${crypto.randomUUID()}`, orgId, userId, role, now)
    .run();
}

async function setActiveOrganization(userId: string, orgId: string) {
  await env.AUTH_DB.prepare(`UPDATE session SET activeOrganizationId = ? WHERE userId = ?`)
    .bind(orgId, userId)
    .run();
}

function providerBody(input: {
  providerId: string;
  organizationId: string;
  domain: string;
  issuer?: string;
}) {
  const issuer = input.issuer ?? "https://idp.example.com";
  return {
    providerId: input.providerId,
    issuer,
    domain: input.domain,
    organizationId: input.organizationId,
    oidcConfig: {
      clientId: "stockroom-client",
      clientSecret: "client-secret-for-test",
      skipDiscovery: true,
      authorizationEndpoint: `${issuer}/authorize`,
      tokenEndpoint: `${issuer}/token`,
      userInfoEndpoint: `${issuer}/userinfo`,
      jwksEndpoint: `${issuer}/jwks`,
      pkce: true
    }
  };
}

async function registerProvider(
  cookie: string,
  input: {
    providerId: string;
    organizationId: string;
    domain: string;
    issuer?: string;
  }
) {
  return exports.default.fetch(
    new Request("https://example.com/api/auth/sso/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://example.com",
        cookie
      },
      body: JSON.stringify(providerBody(input))
    })
  );
}

async function seedAdminAndCompany(id: string, companyName: string) {
  const admin = await signUp(`admin-sso-${id}@example.test`, "SSO Admin");
  const orgId = `org-sso-${id}`;
  await seedOrganization(orgId, companyName);
  await seedMembership(orgId, admin.userId, "admin");
  await setActiveOrganization(admin.userId, orgId);
  return { admin, orgId };
}

describe("per-company SSO provider linking", () => {
  it("requires a signed-in session to open the provider page", async () => {
    const response = await exports.default.fetch(
      new Request("https://example.com/sso-provider")
    );
    expect(response.status).toBe(401);
    expect(await response.text()).toContain(
      "Sign in before linking a company identity provider."
    );
  });

  it("lets a company admin open the provider-linking page", async () => {
    const id = crypto.randomUUID();
    const { admin, orgId } = await seedAdminAndCompany(id, "SSO Provider Company");

    const response = await exports.default.fetch(
      new Request("https://example.com/sso-provider", {
        headers: { cookie: admin.cookie }
      })
    );
    expect(response.status, await response.clone().text()).toBe(200);
    const html = await response.text();
    expect(html).toContain("Link a company identity provider");
    expect(html).toContain("SSO Provider Company");
    expect(html).toContain(`name="organizationId" value="${orgId}"`);
    expect(html).toContain('data-sso-provider-form');
  });

  it("refuses the provider-linking page to a company member", async () => {
    const id = crypto.randomUUID();
    const { orgId } = await seedAdminAndCompany(id, "Admin Only Company");
    const member = await signUp(`member-sso-${id}@example.test`, "SSO Member");
    await seedMembership(orgId, member.userId, "member");
    await setActiveOrganization(member.userId, orgId);

    const response = await exports.default.fetch(
      new Request("https://example.com/sso-provider", {
        headers: { cookie: member.cookie }
      })
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toContain(
      "only a company admin can link an identity provider"
    );
  });

  it("links an OIDC provider to the admin's company and stores its configuration", async () => {
    const id = crypto.randomUUID();
    const { admin, orgId } = await seedAdminAndCompany(id, "Linked IdP Company");
    const providerId = `acme-${id}`;

    const response = await registerProvider(admin.cookie, {
      providerId,
      organizationId: orgId,
      domain: "acme.example.com"
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const result = (await response.json()) as {
      providerId: string;
      organizationId: string;
      redirectURI: string;
    };
    expect(result.providerId).toBe(providerId);
    expect(result.organizationId).toBe(orgId);
    expect(result.redirectURI).toBe(
      `https://example.com/api/auth/sso/callback/${providerId}`
    );

    const row = await env.AUTH_DB.prepare(
      `SELECT issuer, domain, userId, organizationId, oidcConfig
       FROM ssoProvider
       WHERE providerId = ?`
    )
      .bind(providerId)
      .first<{
        issuer: string;
        domain: string;
        userId: string;
        organizationId: string;
        oidcConfig: string;
      }>();
    expect(row).toBeTruthy();
    expect(row?.issuer).toBe("https://idp.example.com");
    expect(row?.domain).toBe("acme.example.com");
    expect(row?.userId).toBe(admin.userId);
    expect(row?.organizationId).toBe(orgId);
    const oidcConfig = JSON.parse(row!.oidcConfig) as {
      clientId: string;
      authorizationEndpoint: string;
      tokenEndpoint: string;
      userInfoEndpoint: string;
      pkce: boolean;
    };
    expect(oidcConfig.clientId).toBe("stockroom-client");
    expect(oidcConfig.authorizationEndpoint).toBe("https://idp.example.com/authorize");
    expect(oidcConfig.tokenEndpoint).toBe("https://idp.example.com/token");
    expect(oidcConfig.userInfoEndpoint).toBe("https://idp.example.com/userinfo");
    expect(oidcConfig.pkce).toBe(true);
  });

  it("refuses provider registration for a company member who is not an admin", async () => {
    const id = crypto.randomUUID();
    const { orgId } = await seedAdminAndCompany(id, "Member Refusal Company");
    const member = await signUp(`member-register-sso-${id}@example.test`, "Member");
    await seedMembership(orgId, member.userId, "member");

    const response = await registerProvider(member.cookie, {
      providerId: `member-provider-${id}`,
      organizationId: orgId,
      domain: "member.example.com"
    });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain(
      "You must be an organization owner or admin to register SSO providers"
    );

    const count = await env.AUTH_DB.prepare(
      `SELECT COUNT(*) AS count FROM ssoProvider WHERE organizationId = ?`
    )
      .bind(orgId)
      .first<{ count: number }>();
    expect(count?.count).toBe(0);
  });

  it("refuses provider registration for someone outside the company", async () => {
    const id = crypto.randomUUID();
    const { orgId } = await seedAdminAndCompany(id, "Outsider Refusal Company");
    const outsider = await signUp(`outsider-sso-${id}@example.test`, "Outsider");

    const response = await registerProvider(outsider.cookie, {
      providerId: `outsider-provider-${id}`,
      organizationId: orgId,
      domain: "outsider.example.com"
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("You are not a member of the organization");
  });
});

describe("SSO sign-in and company membership", () => {
  it("signs in a staff member through the company provider and adds them as a member", async () => {
    const id = crypto.randomUUID();
    const { admin, orgId } = await seedAdminAndCompany(id, "SSO Staff Company");
    const providerId = `staff-${id}`;
    const domain = `staff-${id}.example.com`;
    const staffEmail = `new-staff-${id}@${domain}`;
    const ssoSub = `sso-sub-${id}`;

    const registered = await registerProvider(admin.cookie, {
      providerId,
      organizationId: orgId,
      domain
    });
    expect(registered.status, await registered.clone().text()).toBe(200);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === "https://idp.example.com/token") {
        return new Response(
          JSON.stringify({
            access_token: "test-access-token",
            token_type: "Bearer",
            expires_in: 3600
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://idp.example.com/userinfo") {
        return new Response(
          JSON.stringify({
            sub: ssoSub,
            email: staffEmail,
            name: "New Staff"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return originalFetch(input, init);
    };

    try {
      const start = await exports.default.fetch(
        new Request("https://example.com/api/auth/sign-in/sso", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://example.com"
          },
          body: JSON.stringify({
            email: staffEmail,
            callbackURL: "https://example.com/select-company"
          })
        })
      );
      const startText = await start.clone().text();
      expect(start.status, startText).toBe(200);
      const startBody = (await start.json()) as { url: string; redirect: boolean };
      expect(startBody.redirect).toBe(true);
      const authorizationUrl = new URL(startBody.url);
      expect(authorizationUrl.origin).toBe("https://idp.example.com");
      expect(authorizationUrl.pathname).toBe("/authorize");
      expect(authorizationUrl.searchParams.get("client_id")).toBe("stockroom-client");
      expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(
        `https://example.com/api/auth/sso/callback/${providerId}`
      );
      const state = authorizationUrl.searchParams.get("state");
      expect(state).toBeTruthy();

      const stateCookie = cookieHeader(start);
      const callback = await exports.default.fetch(
        new Request(
          `https://example.com/api/auth/sso/callback/${providerId}?code=test-code&state=${encodeURIComponent(state!)}`,
          {
            redirect: "manual",
            headers: stateCookie ? { cookie: stateCookie } : undefined
          }
        )
      );
      const callbackText = await callback.clone().text();
      expect(callback.status, callbackText).toBe(302);
      expect(callback.headers.get("location")).toBe("https://example.com/select-company");

      const ssoUser = await env.AUTH_DB.prepare(
        `SELECT id, email, emailVerified FROM "user" WHERE email = ?`
      )
        .bind(staffEmail)
        .first<{ id: string; email: string; emailVerified: number }>();
      expect(ssoUser?.id).toBeTruthy();
      expect(ssoUser?.emailVerified).toBe(0);

      const membership = await env.AUTH_DB.prepare(
        `SELECT role FROM member WHERE organizationId = ? AND userId = ?`
      )
        .bind(orgId, ssoUser!.id)
        .first<{ role: string }>();
      expect(membership?.role).toBe("member");

      const account = await env.AUTH_DB.prepare(
        `SELECT accountId FROM account WHERE providerId = ? AND userId = ?`
      )
        .bind(providerId, ssoUser!.id)
        .first<{ accountId: string }>();
      expect(account?.accountId).toBe(ssoSub);

      const sessionCookie = cookieHeader(callback);
      expect(sessionCookie).toContain("session_token");
      const companyPage = await exports.default.fetch(
        new Request("https://example.com/select-company", {
          headers: { cookie: sessionCookie }
        })
      );
      expect(companyPage.status, await companyPage.clone().text()).toBe(200);
      const companyHtml = await companyPage.text();
      expect(companyHtml).toContain("SSO Staff Company");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 60000);

  it("keeps both memberships when an SSO user also belongs to a second company", async () => {
    const id = crypto.randomUUID();
    const { admin, orgId: ssoOrgId } = await seedAdminAndCompany(id, "First SSO Company");
    const providerId = `two-company-${id}`;
    const domain = `two-${id}.example.com`;
    const staffEmail = `two-company-${id}@${domain}`;
    const secondOrgId = `org-second-${id}`;
    await seedOrganization(secondOrgId, "Second Company");
    await seedMembership(secondOrgId, admin.userId, "admin");

    const registered = await registerProvider(admin.cookie, {
      providerId,
      organizationId: ssoOrgId,
      domain
    });
    expect(registered.status, await registered.clone().text()).toBe(200);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === "https://idp.example.com/token") {
        return new Response(
          JSON.stringify({
            access_token: "test-access-token",
            token_type: "Bearer",
            expires_in: 3600
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://idp.example.com/userinfo") {
        return new Response(
          JSON.stringify({ sub: `two-sub-${id}`, email: staffEmail, name: "Two Company Staff" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return originalFetch(input, init);
    };

    try {
      const start = await exports.default.fetch(
        new Request("https://example.com/api/auth/sign-in/sso", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://example.com"
          },
          body: JSON.stringify({
            email: staffEmail,
            callbackURL: "https://example.com/select-company"
          })
        })
      );
      expect(start.status, await start.clone().text()).toBe(200);
      const startBody = (await start.json()) as { url: string };
      const state = new URL(startBody.url).searchParams.get("state")!;
      const callback = await exports.default.fetch(
        new Request(
          `https://example.com/api/auth/sso/callback/${providerId}?code=test-code&state=${encodeURIComponent(state)}`,
          { redirect: "manual", headers: { cookie: cookieHeader(start) } }
        )
      );
      expect(callback.status, await callback.clone().text()).toBe(302);

      const ssoUser = await env.AUTH_DB.prepare(
        `SELECT id FROM "user" WHERE email = ?`
      )
        .bind(staffEmail)
        .first<{ id: string }>();
      expect(ssoUser?.id).toBeTruthy();

      // Add the second company membership while the user still has the SSO-created one.
      await seedMembership(secondOrgId, ssoUser!.id, "member");

      const memberships = await env.AUTH_DB.prepare(
        `SELECT organizationId, role FROM member WHERE userId = ? ORDER BY organizationId`
      )
        .bind(ssoUser!.id)
        .all<{ organizationId: string; role: string }>();
      expect(memberships.results).toEqual(
        [
          { organizationId: ssoOrgId, role: "member" },
          { organizationId: secondOrgId, role: "member" }
        ].sort((left, right) => left.organizationId.localeCompare(right.organizationId))
      );

      const sessionCookie = cookieHeader(callback);
      const selectPage = await exports.default.fetch(
        new Request("https://example.com/select-company", {
          headers: { cookie: sessionCookie }
        })
      );
      expect(selectPage.status, await selectPage.clone().text()).toBe(200);
      const selectHtml = await selectPage.text();
      expect(selectHtml).toContain("First SSO Company");
      expect(selectHtml).toContain("Second Company");

      const selectSecond = await exports.default.fetch(
        new Request("https://example.com/api/auth/organization/set-active", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://example.com",
            cookie: sessionCookie
          },
          body: JSON.stringify({ organizationId: secondOrgId })
        })
      );
      expect(selectSecond.status, await selectSecond.clone().text()).toBe(200);
      const active = await env.AUTH_DB.prepare(
        `SELECT activeOrganizationId FROM session WHERE userId = ? ORDER BY createdAt DESC LIMIT 1`
      )
        .bind(ssoUser!.id)
        .first<{ activeOrganizationId: string }>();
      expect(active?.activeOrganizationId).toBe(secondOrgId);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 60000);
});
