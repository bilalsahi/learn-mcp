import { type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createAuth, getOrganizationAdapter } from "./auth.js";
import type { TenantContext } from "./tenant.js";

type Auth = ReturnType<typeof createAuth>;

const reconnectGuidance =
  "This connector works in one company at a time. To work in another company, reconnect the connector and choose that company; no tool can switch the company for an existing token.";

const emailInputSchema = z
  .string()
  .trim()
  .min(3)
  .max(320)
  .pipe(z.email())
  .describe("Email address of the person.");

const companyListOutputSchema = z.object({
  currentCompanyId: z.string(),
  companies: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      role: z.enum(["admin", "member"]),
      current: z.boolean()
    })
  ),
  guidance: z.string()
});

const inviteOutputSchema = z.object({
  invitationId: z.string(),
  email: z.string(),
  role: z.enum(["admin", "member"]),
  status: z.literal("pending"),
  expiresAt: z.string(),
  acceptancePath: z.string(),
  acceptanceUrl: z.string(),
  emailSent: z.literal(false)
});

const removeOutputSchema = z.object({
  removed: z.literal(true),
  email: z.string(),
  role: z.enum(["admin", "member"])
});

function toolText(summary: string, data: unknown): string {
  return `${summary}\n\n${JSON.stringify(data)}`;
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true
  };
}

function hasRole(role: string | null | undefined, expected: "admin"): boolean {
  return (role ?? "")
    .split(",")
    .map((part) => part.trim())
    .includes(expected);
}

function validIsoDate(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new Error("The invitation expiry is not a valid date.");
  }
  return date.toISOString();
}

async function organizationAdapter(auth: Auth) {
  return getOrganizationAdapter(auth);
}

type MemberToolDependencies = {
  auth: Auth;
  authDatabase: Env["AUTH_DB"];
  baseUrl: string;
};

export function registerMemberTools(
  server: McpServer,
  tenant: TenantContext,
  { auth, authDatabase, baseUrl }: MemberToolDependencies
): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to and explain how to reconnect to work in another company. This tool never switches the company that the current token speaks for and never accepts a company or user ID.",
      inputSchema: z.object({}).strict(),
      outputSchema: companyListOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async () => {
      try {
        const result = await authDatabase
          .prepare(
            `SELECT organization.id AS id, organization.name AS name, member.role AS role
             FROM member
             JOIN organization ON organization.id = member.organizationId
             WHERE member.userId = ?
             ORDER BY member.createdAt`
          )
          .bind(tenant.userId)
          .all();

        const parsed = z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              role: z.enum(["admin", "member"])
            })
          )
          .safeParse(result.results);
        if (!parsed.success) {
          return errorResult("Company membership records could not be read in the expected format.");
        }

        const companies = parsed.data.map((company) => ({
          ...company,
          current: company.id === tenant.orgId
        }));
        const structured = {
          currentCompanyId: tenant.orgId,
          companies,
          guidance: reconnectGuidance
        };
        const list = companies
          .map(
            (company) =>
              `- ${company.name} (${company.role}${company.current ? ", current connection" : ""})`
          )
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text: toolText(
                `You belong to ${companies.length} company membership(s):\n${list}\n${reconnectGuidance}`,
                structured
              )
            }
          ],
          structuredContent: structured
        };
      } catch (error) {
        console.error("list_my_companies failed while reading memberships.");
        return errorResult("Could not list your companies. Try again later.");
      }
    }
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a company member",
      description:
        "Create an invitation for a person to join the signed-in company with the admin or member role. Only a company admin can use this tool. The server sends no email; share the returned acceptance link with the invitee, who must sign in with a verified email address matching the invitation.",
      inputSchema: z
        .object({
          email: emailInputSchema,
          role: z.enum(["admin", "member"]).default("member")
        })
        .strict(),
      outputSchema: inviteOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async ({ email, role }) => {
      if (tenant.role !== "admin") {
        return errorResult("403 Forbidden: only a company admin can invite company members.");
      }

      const normalizedEmail = email.toLowerCase();
      try {
        const { context, adapter } = await organizationAdapter(auth);
        const caller = await adapter.findMemberByOrgId({
          userId: tenant.userId,
          organizationId: tenant.orgId
        });
        if (!caller || !hasRole(caller.role, "admin")) {
          return errorResult("403 Forbidden: only a company admin can invite company members.");
        }

        const organization = await adapter.findOrganizationById(tenant.orgId);
        if (!organization) {
          return errorResult("The company could not be found.");
        }

        const existingMember = await adapter.findMemberByEmail({
          email: normalizedEmail,
          organizationId: tenant.orgId
        });
        if (existingMember) {
          return errorResult("This email address is already a member of this company.");
        }

        // Cancel an older pending invitation so a fresh link is issued.
        const pending = await adapter.findPendingInvitation({
          email: normalizedEmail,
          organizationId: tenant.orgId
        });
        for (const invitation of pending) {
          await adapter.updateInvitation({
            invitationId: invitation.id,
            status: "canceled",
            fromStatus: "pending"
          });
        }

        const inviter = await context.adapter.findOne({
          model: "user",
          where: [{ field: "id", value: tenant.userId }]
        });
        if (!inviter) {
          return errorResult("The signed-in user could not be found.");
        }

        const invitation = await adapter.createInvitation({
          invitation: {
            email: normalizedEmail,
            role,
            organizationId: tenant.orgId,
            teamIds: []
          },
          // The adapter reads only the inviter's identity from this user.
          user: inviter as unknown as Parameters<typeof adapter.createInvitation>[0]["user"]
        });

        const acceptancePath = `/accept-invitation?id=${encodeURIComponent(invitation.id)}`;
        const structured = {
          invitationId: invitation.id,
          email: normalizedEmail,
          role,
          status: "pending" as const,
          expiresAt: validIsoDate(invitation.expiresAt),
          acceptancePath,
          acceptanceUrl: new URL(acceptancePath, baseUrl).href,
          emailSent: false as const
        };
        return {
          content: [
            {
              type: "text",
              text: toolText(
                `Created a pending invitation for ${normalizedEmail} as ${role}. No email was sent. Share the acceptance link with the invitee; they must sign in with a verified email address matching the invitation and open the link before it expires.`,
                structured
              )
            }
          ],
          structuredContent: structured
        };
      } catch (error) {
        console.error("invite_member failed while creating an invitation.");
        return errorResult(
          "Could not create the invitation. Check the invitation details and try again."
        );
      }
    }
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a company member",
      description:
        "Remove a member from the signed-in company by email. Only a company admin can use this tool; admins cannot remove themselves, and the last admin cannot be removed. The removed member loses access on their next request.",
      inputSchema: z.object({ email: emailInputSchema }).strict(),
      outputSchema: removeOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async ({ email }) => {
      if (tenant.role !== "admin") {
        return errorResult("403 Forbidden: only a company admin can remove company members.");
      }

      const normalizedEmail = email.toLowerCase();
      try {
        const { adapter } = await organizationAdapter(auth);
        const caller = await adapter.findMemberByOrgId({
          userId: tenant.userId,
          organizationId: tenant.orgId
        });
        if (!caller || !hasRole(caller.role, "admin")) {
          return errorResult("403 Forbidden: only a company admin can remove company members.");
        }

        const target = await adapter.findMemberByEmail({
          email: normalizedEmail,
          organizationId: tenant.orgId
        });
        if (!target || target.organizationId !== tenant.orgId) {
          return errorResult("No member with that email address was found in this company.");
        }
        if (target.userId === tenant.userId) {
          return errorResult(
            "An admin cannot remove themselves. Ask another company admin to remove your membership."
          );
        }

        const targetIsAdmin = hasRole(target.role, "admin");
        if (targetIsAdmin) {
          const adminCountRow = await authDatabase
            .prepare(
              `SELECT count(*) AS count
               FROM member
               WHERE organizationId = ? AND role = 'admin'`
            )
            .bind(tenant.orgId)
            .first<{ count: number | string }>();
          if (Number(adminCountRow?.count ?? 0) <= 1) {
            return errorResult("403 Forbidden: the company must keep at least one admin.");
          }
        }

        const pending = await adapter.findPendingInvitation({
          email: normalizedEmail,
          organizationId: tenant.orgId
        });
        for (const invitation of pending) {
          await adapter.updateInvitation({
            invitationId: invitation.id,
            status: "canceled",
            fromStatus: "pending"
          });
        }

        await adapter.deleteMember({
          memberId: target.id,
          organizationId: tenant.orgId,
          userId: target.userId
        });

        // Clear active-company selection and revoke connector grants for the
        // removed company only. The per-request membership check still blocks
        // any token the removed member already holds.
        try {
          const now = new Date().toISOString();
          await authDatabase.batch([
            authDatabase
              .prepare(
                `UPDATE session
                 SET activeOrganizationId = NULL
                 WHERE userId = ? AND activeOrganizationId = ?`
              )
              .bind(target.userId, tenant.orgId),
            authDatabase
              .prepare(
                `UPDATE oauthRefreshToken
                 SET revoked = ?
                 WHERE userId = ? AND referenceId = ? AND revoked IS NULL`
              )
              .bind(now, target.userId, tenant.orgId),
            authDatabase
              .prepare(
                `UPDATE oauthAccessToken
                 SET revoked = ?
                 WHERE userId = ? AND referenceId = ? AND revoked IS NULL`
              )
              .bind(now, target.userId, tenant.orgId),
            authDatabase
              .prepare(
                `DELETE FROM oauthConsent
                 WHERE userId = ? AND referenceId = ?`
              )
              .bind(target.userId, tenant.orgId)
          ]);
        } catch {
          console.error("remove_member could not clear the removed member's sessions or grants.");
        }

        const structured = {
          removed: true as const,
          email: normalizedEmail,
          role: targetIsAdmin ? ("admin" as const) : ("member" as const)
        };
        return {
          content: [
            {
              type: "text",
              text: toolText(
                `Removed ${normalizedEmail} from the company. They lose access on their next request.`,
                structured
              )
            }
          ],
          structuredContent: structured
        };
      } catch (error) {
        console.error("remove_member failed while removing a member.");
        return errorResult("Could not remove the member. Try again later.");
      }
    }
  );
}
