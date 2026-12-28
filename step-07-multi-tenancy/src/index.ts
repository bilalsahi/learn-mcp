import { env } from "cloudflare:workers";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  createAuth,
  findOrganizations,
  getOrganizationAdapter,
  requireMcpAuth
} from "./auth.js";
import { registerCompanySettingsTools } from "./company-settings.js";
import { registerMemberTools } from "./member-tools.js";
import { registerSalesTools } from "./sales-tools.js";
import {
  resolveTenantContext,
  type TenantContext,
  type TenantResolutionFailure
} from "./tenant.js";
import { createTenantDatabase, resolveTenantTier } from "./tenant-router.js";
import {
  getSignedOAuthQuery,
  renderAccountPage,
  renderCompanyPage,
  renderConsentPage,
  renderInvitationPage,
  renderSsoProviderPage
} from "./auth-pages.js";

export type { TenantContext };

function textResponse(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true
  };
}

function tenantFailureResponse(failure: TenantResolutionFailure): Response {
  switch (failure) {
    case "missing_claims":
      return textResponse("The access token is missing its user or company identity.", 403);
    case "not_a_member":
      return textResponse("The signed-in user is not an active member of this company.", 403);
    case "invalid_role":
      return textResponse("The signed-in user has no valid role in this company.", 403);
    case "invalid_tier":
      return textResponse("The company's tenancy configuration is not valid.", 500);
  }
}

function createMcpServer(tenant: TenantContext) {
  const server = new McpServer({
    name: "learn-mcp-step-07",
    version: "0.1.0"
  });
  const database = createTenantDatabase(env, tenant);

  // Every tool, resource and prompt handler for this request is registered
  // inside this function so each one receives the same frozen tenant context
  // resolved from the verified token.

  server.registerTool(
    "check_database_connection",
    {
      title: "Check database connection",
      description:
        "Check whether the business database is reachable. Use this only to verify the server's Neon connection.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        connected: z.literal(true)
      }),
      annotations: { readOnlyHint: true }
    },
    async () => {
      try {
        await database.forTenant(async (client) => {
          const result = await client.query<{ connected: number }>("SELECT 1 AS connected");
          if (result.rows[0]?.connected !== 1) {
            throw new Error("Unexpected connection check result.");
          }
        });
      } catch {
        console.error("check_database_connection failed while querying the business database.");
        return errorResult(
          "Could not reach the business database. Check the Neon connection and confirm the database migrations have been applied."
        );
      }

      return {
        content: [{ type: "text", text: "Neon business database is reachable." }],
        structuredContent: { connected: true }
      };
    }
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the signed-in user's company members. Only a company admin can use this tool; the company is taken from the verified access token.",
      inputSchema: z
        .object({
          limit: z.number().int().min(1).max(50).default(20)
        })
        .strict(),
      outputSchema: z.object({
        members: z.array(
          z.object({
            userId: z.string(),
            name: z.string(),
            email: z.string(),
            role: z.enum(["admin", "member"])
          })
        )
      }),
      annotations: { readOnlyHint: true }
    },
    async ({ limit }) => {
      if (tenant.role !== "admin") {
        return errorResult("403 Forbidden: only a company admin can list company members.");
      }

      const result = await env.AUTH_DB
        .prepare(
          `SELECT user.id AS userId, user.name, user.email, member.role
           FROM member
           JOIN user ON user.id = member.userId
           WHERE member.organizationId = ?
           ORDER BY member.createdAt
           LIMIT ?`
        )
        .bind(tenant.orgId, limit)
        .all();

      const parsed = z
        .array(
          z.object({
            userId: z.string(),
            name: z.string(),
            email: z.string(),
            role: z.enum(["admin", "member"])
          })
        )
        .safeParse(result.results);

      if (!parsed.success) {
        return errorResult("Company member records could not be read in the expected format.");
      }

      const structured = { members: parsed.data };
      return {
        content: [
          {
            type: "text",
            // Some clients only pass text content to the model, so include the
            // same data as JSON alongside the short summary.
            text: `Found ${parsed.data.length} company member(s).\n\n${JSON.stringify(structured)}`
          }
        ],
        structuredContent: structured
      };
    }
  );

  registerCompanySettingsTools(server, tenant, database, env.SETTINGS_KV);
  registerMemberTools(server, tenant, {
    auth: createAuth(env),
    authDatabase: env.AUTH_DB,
    baseUrl: env.BETTER_AUTH_URL
  });
  registerSalesTools(server, tenant, database, env.BETTER_AUTH_SECRET);

  return server;
}

export function createMcpProtocolHandler(tenant: TenantContext) {
  const requestTenant = Object.freeze({ ...tenant });
  return createMcpHandler(() => createMcpServer(requestTenant), {
    route: "/mcp",
    legacy: "reject"
  });
}

async function hasValidOAuthQuery(auth: ReturnType<typeof createAuth>, query: string) {
  if (!query) {
    return false;
  }

  const { secret } = await auth.$context;
  return verifyOAuthQueryParams(query, secret);
}

function displayHost(value: string): string {
  try {
    const url = new URL(value);
    return url.host || value;
  } catch {
    return value;
  }
}

export default {
  async fetch(request, workerEnv, ctx) {
    if (!workerEnv.AUTH_DB || !workerEnv.BETTER_AUTH_URL || !workerEnv.BETTER_AUTH_SECRET) {
      return textResponse("Authentication is not configured.", 500);
    }

    const auth = createAuth(workerEnv);
    const url = new URL(request.url);
    const oauthQuery = getSignedOAuthQuery(url.searchParams);

    if (url.pathname === "/mcp") {
      if (request.method !== "POST") {
        return new Response(null, { status: 405, headers: { Allow: "POST" } });
      }

      const resource = new URL("/mcp", workerEnv.BETTER_AUTH_URL).href;
      const authenticatedHandler = requireMcpAuth(
        auth,
        async (authenticatedRequest, claims) => {
          const resolution = await resolveTenantContext(
            workerEnv.AUTH_DB,
            claims,
            (orgId) => resolveTenantTier(workerEnv.AUTH_DB, orgId)
          );
          if (!resolution.ok) {
            return tenantFailureResponse(resolution.failure);
          }

          return createMcpProtocolHandler(resolution.tenant)(
            authenticatedRequest,
            workerEnv,
            ctx
          );
        },
        { resource }
      );

      return authenticatedHandler(request);
    }

    if (request.method === "GET" && url.pathname === "/sign-in") {
      return renderAccountPage("sign-in", oauthQuery);
    }

    if (request.method === "GET" && url.pathname === "/sign-up") {
      return renderAccountPage("sign-up", oauthQuery);
    }

    if (request.method === "GET" && url.pathname === "/select-company") {
      if (oauthQuery && !(await hasValidOAuthQuery(auth, oauthQuery))) {
        return textResponse("The company-selection request is invalid or has expired.", 400);
      }

      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) {
        return textResponse("Sign in before choosing a company.", 401);
      }

      let companies = await findOrganizations(workerEnv.AUTH_DB, session.user.id);
      if (companies.length === 0) {
        const slug = `personal-${session.user.id.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
        await auth.api.createOrganization({
          body: {
            name: `${session.user.name || "Personal"}'s company`,
            slug,
            keepCurrentActiveOrganization: true
          },
          headers: request.headers
        });
        companies = await findOrganizations(workerEnv.AUTH_DB, session.user.id);
      }

      if (companies.length === 0) {
        return textResponse("A personal company could not be created for this user.", 500);
      }

      return renderCompanyPage(companies, oauthQuery);
    }

    if (request.method === "GET" && url.pathname === "/accept-invitation") {
      const invitationId = url.searchParams.get("id");
      if (!invitationId || invitationId.length > 256) {
        return textResponse("This invitation link is invalid.", 400);
      }

      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) {
        return textResponse("Sign in before accepting a company invitation.", 401);
      }

      const { adapter } = await getOrganizationAdapter(auth);
      const invitation = await adapter.findInvitationById(invitationId);
      const expiresAt = invitation ? new Date(invitation.expiresAt) : undefined;
      if (
        !invitation ||
        invitation.status !== "pending" ||
        !expiresAt ||
        Number.isNaN(expiresAt.getTime()) ||
        expiresAt <= new Date()
      ) {
        return textResponse(
          "This invitation is not available. Ask a company admin for a new invitation.",
          404
        );
      }

      const emailVerified =
        session.user.emailVerified === true || Number(session.user.emailVerified) === 1;
      if (!emailVerified) {
        return textResponse(
          "Verify your email address before accepting this invitation.",
          403
        );
      }
      if (session.user.email.toLowerCase() !== invitation.email.toLowerCase()) {
        return textResponse(
          "This invitation was issued to a different email address.",
          403
        );
      }
      if (invitation.role !== "admin" && invitation.role !== "member") {
        return textResponse("This invitation has an invalid role.", 400);
      }

      const organization = await adapter.findOrganizationById(invitation.organizationId);
      if (!organization) {
        return textResponse(
          "The company for this invitation is not available.",
          404
        );
      }

      return renderInvitationPage({
        invitationId: invitation.id,
        companyName: organization.name,
        email: invitation.email,
        role: invitation.role
      });
    }

    if (request.method === "GET" && url.pathname === "/sso-provider") {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) {
        return textResponse("Sign in before linking a company identity provider.", 401);
      }

      const organizationId = session.session.activeOrganizationId;
      if (!organizationId) {
        return textResponse(
          "Choose a company before linking its identity provider. Open /select-company first.",
          400
        );
      }

      const membership = await workerEnv.AUTH_DB.prepare(
        `SELECT role FROM member WHERE organizationId = ? AND userId = ?`
      )
        .bind(organizationId, session.user.id)
        .first<{ role: string }>();
      if (!membership || membership.role !== "admin") {
        return textResponse(
          "403 Forbidden: only a company admin can link an identity provider.",
          403
        );
      }

      const organization = await workerEnv.AUTH_DB.prepare(
        `SELECT name FROM organization WHERE id = ?`
      )
        .bind(organizationId)
        .first<{ name: string }>();
      if (!organization) {
        return textResponse("The selected company was not found.", 404);
      }

      return renderSsoProviderPage({
        organizationId,
        companyName: organization.name
      });
    }

    if (request.method === "GET" && url.pathname === "/consent") {
      if (!(await hasValidOAuthQuery(auth, oauthQuery))) {
        return textResponse("The consent request is invalid or has expired.", 400);
      }

      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) {
        return textResponse("Sign in before approving this connector.", 401);
      }

      const signedParams = new URLSearchParams(oauthQuery);
      const clientId = signedParams.get("client_id");
      const redirectUri = signedParams.get("redirect_uri");
      if (!clientId || !redirectUri) {
        return textResponse("The signed consent request is missing required details.", 400);
      }

      const scopes = (signedParams.get("scope") ?? "").split(/\s+/).filter(Boolean);
      return renderConsentPage(
        displayHost(clientId),
        displayHost(redirectUri),
        scopes,
        oauthQuery
      );
    }

    return auth.handler(request);
  }
} satisfies ExportedHandler<Env>;