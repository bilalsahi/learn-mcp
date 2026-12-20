import { env } from "cloudflare:workers";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import {
  McpServer,
  ResourceTemplate,
  ResourceNotFoundError
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth, findOrganizations, requireMcpAuth } from "./auth.js";
import {
  getSignedOAuthQuery,
  renderAccountPage,
  renderCompanyPage,
  renderConsentPage
} from "./auth-pages.js";

const NOTE_CATEGORIES = ["general", "sales", "support", "billing"] as const;

const noteCategorySchema = z.enum(NOTE_CATEGORIES);

const noteSchema = z.object({
  id: z.string(),
  text: z.string(),
  category: noteCategorySchema,
  createdAt: z.string()
});

const noteMetadataSchema = z.object({
  preview: z.string(),
  category: noteCategorySchema,
  createdAt: z.string()
});

export type TenantContext = {
  userId: string;
  orgId: string;
  role: "member" | "admin";
};

const notePrefix = (tenant: TenantContext) =>
  `org:${tenant.orgId}:user:${tenant.userId}:note:`;
const noteKey = (tenant: TenantContext, id: string) => `${notePrefix(tenant)}${id}`;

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

function createMcpServer(tenant: TenantContext) {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0"
  });

  // LIST NOTES — returns short previews; does NOT return full text
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List account notes as short previews with their IDs. Use this when the user asks what notes exist, wants to browse notes, or needs an ID before calling get_note or delete_note. This does not return the full text of a note.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("The maximum number of notes to return, from 1 to 50."),
        cursor: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .describe("The nextCursor value from a previous list_notes result, to fetch the next page.")
      }),
      outputSchema: z.object({
        notes: z.array(
          z.object({
            id: z.string(),
            preview: z.string(),
            category: noteCategorySchema,
            createdAt: z.string()
          })
        ),
        nextCursor: z.string().optional()
      }),
      annotations: { readOnlyHint: true }
    },
    async ({ limit, cursor }) => {
      const page = await env.NOTES.list({
        prefix: notePrefix(tenant),
        limit,
        cursor
      }).catch(() => null);

      if (page === null) {
        return errorResult(
          "Could not list notes because the notes store is unavailable. Try again in a moment."
        );
      }

      const notes = page.keys.flatMap((key) => {
        const metadata = noteMetadataSchema.safeParse(key.metadata);
        if (!metadata.success) return [];

        return [{
          id: key.name.slice(notePrefix(tenant).length),
          ...metadata.data
        }];
      });

      const nextCursor = page.list_complete ? undefined : page.cursor;
      const lines = notes.map(
        (note) => `${note.id} [${note.category}] ${note.preview}`
      );
      const summary =
        notes.length === 0
          ? "No notes found."
          : [`Found ${notes.length} note${notes.length === 1 ? "" : "s"}.`, ...lines].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: {
          notes,
          ...(nextCursor ? { nextCursor } : {})
        }
      };
    }
  );

  // GET NOTE — returns one note's full text by ID
  server.registerTool(
    "get_note",
    {
      title: "Get note",
      description:
        "Get one note's full text by its ID. Use this when the user asks to read a specific note or after list_notes returns the note's ID. If the ID does not exist, returns a recoverable error that suggests list_notes.",
      inputSchema: z.object({
        id: z
          .string()
          .min(1)
          .max(100)
          .describe("The note ID returned by list_notes or create_note.")
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true }
    },
    async ({ id }) => {
      const raw = await env.NOTES.get(noteKey(tenant, id)).catch(() => undefined);

      if (raw === undefined) {
        return errorResult(
          `Could not read note "${id}" because the notes store is unavailable. Try again in a moment.`
        );
      }

      if (raw === null) {
        return errorResult(
          `No note with ID "${id}" exists. Use list_notes to find the right note.`
        );
      }

      let note: z.infer<typeof noteSchema>;

      try {
        const parsed = noteSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) {
          return errorResult(
            `Note "${id}" is stored in an unexpected format. Use list_notes to find another note.`
          );
        }
        note = parsed.data;
      } catch {
        return errorResult(
          `Note "${id}" could not be read. Use list_notes to find another note.`
        );
      }

      return {
        content: [{
          type: "text",
          text: `[${note.category}] ${note.createdAt}\n${note.text}`
        }],
        structuredContent: note
      };
    }
  );

  // CREATE NOTE — saves a new note from what the user says
  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description:
        "Create a new account note from what the user says. Use this when the user asks to save, add, or jot down a note. Returns the new note's ID so it can be read or deleted later.",
      inputSchema: z.object({
        text: z
          .string()
          .min(1)
          .max(4000)
          .describe("The note text to save, in the user's own words."),
        category: noteCategorySchema
          .default("general")
          .describe(
            "The kind of note: sales for customer and deal updates, support for problems and requests, billing for invoices and payments, or general for anything else."
          )
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    async ({ text, category }) => {
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      const note = { id, text, category, createdAt };

      try {
        await env.NOTES.put(noteKey(tenant, id), JSON.stringify(note), {
          metadata: {
            preview: text.slice(0, 140),
            category,
            createdAt
          }
        });
      } catch {
        return errorResult(
          "Could not save the note because the notes store is unavailable. Nothing was saved; try again in a moment."
        );
      }

      return {
        content: [{ type: "text", text: `Created note ${id}.` }],
        structuredContent: note
      };
    }
  );

  // DELETE NOTE — permanently deletes one note by ID
  server.registerTool(
    "delete_note",
    {
      title: "Delete note",
      description:
        "Permanently delete one note by its ID. Use this only when the user explicitly asks to delete a note and has confirmed which one. If the ID does not exist, returns a recoverable error that suggests list_notes.",
      inputSchema: z.object({
        id: z
          .string()
          .min(1)
          .max(100)
          .describe("The ID of the note to delete, from list_notes or create_note.")
      }),
      outputSchema: z.object({
        id: z.string(),
        deleted: z.boolean()
      }),
      annotations: { readOnlyHint: false, destructiveHint: true }
    },
    async ({ id }) => {
      const existing = await env.NOTES.get(noteKey(tenant, id)).catch(() => undefined);

      if (existing === undefined) {
        return errorResult(
          `Could not check note "${id}" because the notes store is unavailable. Nothing was deleted; try again in a moment.`
        );
      }

      if (existing === null) {
        return errorResult(
          `No note with ID "${id}" exists, so nothing was deleted. Use list_notes to find the right note.`
        );
      }

      try {
        await env.NOTES.delete(noteKey(tenant, id));
      } catch {
        return errorResult(
          `Could not delete note "${id}" because the notes store is unavailable. The note may still exist; use list_notes to check before retrying.`
        );
      }

      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true }
      };
    }
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the signed-in user's company members. Only a company admin can use this tool; the company is taken from the verified access token.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20)
      }),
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

      return {
        content: [{ type: "text", text: `Found ${parsed.data.length} company member(s).` }],
        structuredContent: { members: parsed.data }
      };
    }
  );

  // RESOURCE TEMPLATE: publish each note as note://{id}
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", { list: undefined }),
    {
      title: "Account notes",
      description:
        "Read-only copies of saved notes, one per note://{id} URI. The client lists and reads these; the model uses the list_notes tool instead.",
      mimeType: "text/plain",
      annotations: { audience: ["user"] }
    },
    async (uri, variables) => {
      const id = Array.isArray(variables.id) ? variables.id[0] : variables.id;

      if (id === undefined) {
        throw new ResourceNotFoundError(uri.href, "The note URI has no ID.");
      }

      const raw = await env.NOTES.get(noteKey(tenant, id)).catch(() => undefined);

      if (raw === undefined) {
        throw new Error(
          `Could not read note "${id}" because the notes store is unavailable.`
        );
      }

      if (raw === null) {
        throw new ResourceNotFoundError(
          uri.href,
          `No note with ID "${id}" exists. Use the list_notes tool to find the right note.`
        );
      }

      let note: z.infer<typeof noteSchema> | null = null;

      try {
        const parsed = noteSchema.safeParse(JSON.parse(raw));
        if (parsed.success) note = parsed.data;
      } catch {
        note = null;
      }

      if (note === null) {
        throw new ResourceNotFoundError(
          uri.href,
          `Note "${id}" is stored but could not be read.`
        );
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: note.text
          }
        ]
      };
    }
  );

  // PROMPT: summarize_notes with optional tag argument
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize notes",
      description:
        "Prepare a summary of saved notes, optionally focused on a category or keyword.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .optional()
          .describe(
            "Optional category (sales, support, billing or general) or keyword to focus the summary on."
          )
      })
    },
    ({ tag }) => {
      const scope = tag ? `the notes tagged or about "${tag}"` : "all saved notes";

      return {
        description: tag
          ? `Summarize the notes about "${tag}".`
          : "Summarize all saved notes.",
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: `Summarize ${scope}.

Use the notes tools to gather the data, then check what you cite against the resources:
- Call list_notes${tag ? `, passing "${tag}" as category when it is one of sales, support, billing or general` : ""}. If the result is paged, keep listing until you have the notes you need.
- Read each note you plan to cite with get_note, or by reading its note://{id} resource, before you summarize it.
- Group the summary by category and name the note IDs you used. Keep what the notes say separate from anything you infer.

If no notes match, say so plainly. Do not invent notes, customers, amounts or dates.`
            }
          }
        ]
      };
    }
  );

  return server;
}

export function createMcpProtocolHandler(tenant: TenantContext) {
  return createMcpHandler(() => createMcpServer(tenant), {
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
          const userId = typeof claims.sub === "string" ? claims.sub : undefined;
          const orgId = typeof claims.orgId === "string" ? claims.orgId : undefined;
          if (!userId || !orgId) {
            return textResponse("The access token is missing its user or company identity.", 403);
          }

          const membership = await workerEnv.AUTH_DB.prepare(
            `SELECT role
             FROM member
             WHERE organizationId = ? AND userId = ?`
          )
            .bind(orgId, userId)
            .first<{ role: string }>();

          if (!membership || (membership.role !== "admin" && membership.role !== "member")) {
            return textResponse("The signed-in user is not an active member of this company.", 403);
          }

          const tenant: TenantContext = { userId, orgId, role: membership.role };
          return createMcpProtocolHandler(tenant)(authenticatedRequest, workerEnv, ctx);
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