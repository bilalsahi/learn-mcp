import { cimd } from "@better-auth/cimd";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import { defaultRoles } from "better-auth/plugins/organization/access";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-transport.js";

type AuthEnvironment = {
  AUTH_DB?: Env["AUTH_DB"];
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET?: string;
};

function requireDatabase(env: AuthEnvironment): Env["AUTH_DB"] {
  if (!env.AUTH_DB) {
    throw new Error("AUTH_DB is not configured.");
  }
  return env.AUTH_DB;
}

export async function findOrganizations(database: Env["AUTH_DB"], userId: string) {
  const result = await database
    .prepare(
      `SELECT organization.id, organization.name
       FROM member
       JOIN organization ON organization.id = member.organizationId
       WHERE member.userId = ?
       ORDER BY member.createdAt`
    )
    .bind(userId)
    .all<{ id: string; name: string }>();

  return result.results;
}

export function createAuth(
  env: AuthEnvironment,
  schemaDatabase?: BetterAuthOptions["database"]
) {
  const baseURL = new URL(env.BETTER_AUTH_URL).origin;
  const database = schemaDatabase ?? env.AUTH_DB;

  const options = {
    ...(database ? { database } : {}),
    ...(env.BETTER_AUTH_SECRET ? { secret: env.BETTER_AUTH_SECRET } : {}),
    baseURL,
    trustedOrigins: [baseURL],
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      organization({
        allowUserToCreateOrganization: true,
        organizationLimit: 1,
        creatorRole: "admin",
        roles: {
          admin: defaultRoles.admin,
          member: defaultRoles.member
        }
      }),
      mcp({
        loginPage: "/sign-in",
        signup: { page: "/sign-up" },
        consentPage: "/consent",
        resource: new URL("/mcp", baseURL).href,
        resourceSeedScope: "process",
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access"],
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session }) => {
            const activeOrganizationId = session.activeOrganizationId;
            if (!activeOrganizationId) {
              return true;
            }

            const activeMembership = await requireDatabase(env)
              .prepare(
                `SELECT 1 AS active
                 FROM member
                 WHERE organizationId = ? AND userId = ?`
              )
              .bind(activeOrganizationId, user.id)
              .first<{ active: number }>();

            return activeMembership === null;
          },
          consentReferenceId: async ({ user, session }) => {
            const organizationId = session.activeOrganizationId;
            if (!organizationId) {
              throw new Error("Choose a company before authorizing this connector.");
            }

            const membership = await requireDatabase(env)
              .prepare(
                `SELECT organizationId
                 FROM member
                 WHERE organizationId = ? AND userId = ?`
              )
              .bind(organizationId, user.id)
              .first<{ organizationId: string }>();

            if (!membership) {
              throw new Error("The selected company is no longer available to this user.");
            }

            return membership.organizationId;
          }
        },
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId) {
            throw new Error("An authenticated user and company are required.");
          }

          const membership = await requireDatabase(env)
            .prepare(
              `SELECT organizationId
               FROM member
               WHERE organizationId = ? AND userId = ?`
            )
            .bind(referenceId, user.id)
            .first<{ organizationId: string }>();

          if (!membership) {
            throw new Error("The user is no longer a member of the selected company.");
          }

          return { orgId: membership.organizationId };
        }
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28"
      })
    ]
  } satisfies BetterAuthOptions;

  return betterAuth(options);
}

export { requireMcpAuth };
