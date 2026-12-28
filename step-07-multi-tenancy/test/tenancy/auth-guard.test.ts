import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ensureControlPlaneSchema } from "./test-schema.js";

type TokenResult = {
  accessToken: string;
  userId: string;
  orgId: string;
  memberId: string;
};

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

async function issueAccessToken(): Promise<TokenResult> {
  const registrationResponse = await exports.default.fetch(
    new Request("https://example.com/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Tenant guard test client",
        redirect_uris: ["https://client.example/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none"
      })
    })
  );
  expect(registrationResponse.ok, await registrationResponse.clone().text()).toBe(true);
  const registration = (await registrationResponse.json()) as { client_id: string };

  const id = crypto.randomUUID();
  const signUpResponse = await exports.default.fetch(
    new Request("https://example.com/api/auth/sign-up/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://example.com"
      },
      body: JSON.stringify({
        email: `tenant-guard-${id}@example.test`,
        password: "Password123!",
        name: "Tenant Guard User"
      })
    })
  );
  expect(signUpResponse.ok, await signUpResponse.clone().text()).toBe(true);
  const cookie = cookieHeader(signUpResponse);
  expect(cookie).toContain("session_token");
  const signUp = (await signUpResponse.json()) as { user: { id: string } };

  const orgId = `org-${id}`;
  const memberId = `member-${id}`;
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `INSERT INTO organization (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`
    ).bind(orgId, "Tenant Guard Company", `tenant-guard-${id}`, now),
    env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, 'admin', ?)`
    ).bind(memberId, orgId, signUp.user.id, now)
  ]);

  const selectResponse = await exports.default.fetch(
    new Request("https://example.com/api/auth/organization/set-active", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://example.com",
        cookie
      },
      body: JSON.stringify({ organizationId: orgId })
    })
  );
  expect(selectResponse.ok, await selectResponse.clone().text()).toBe(true);

  const verifier = "v".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

  const authorizeUrl = new URL("/api/auth/oauth2/authorize", "https://example.com");
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: registration.client_id,
    redirect_uri: "https://client.example/callback",
    scope: "openid profile email offline_access",
    state: "tenant-guard-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: "https://example.com/mcp"
  }).toString();

  const authorizeResponse = await exports.default.fetch(
    new Request(authorizeUrl, { redirect: "manual", headers: { cookie } })
  );
  expect(authorizeResponse.status, await authorizeResponse.clone().text()).toBe(302);
  const location = authorizeResponse.headers.get("location");
  expect(location).toBeTruthy();

  let redirectUrl = new URL(location!, "https://example.com").href;
  if (location!.startsWith("/consent")) {
    const oauthQuery = location!.split("?")[1] ?? "";
    const consentResponse = await exports.default.fetch(
      new Request("https://example.com/api/auth/oauth2/consent", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://example.com",
          cookie
        },
        body: JSON.stringify({ accept: true, oauth_query: oauthQuery })
      })
    );
    expect(consentResponse.ok, await consentResponse.clone().text()).toBe(true);
    const consent = (await consentResponse.json()) as { url?: string };
    expect(consent.url).toBeTruthy();
    redirectUrl = consent.url!;
  }

  const code = new URL(redirectUrl).searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenResponse = await exports.default.fetch(
    new Request("https://example.com/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code!,
        client_id: registration.client_id,
        redirect_uri: "https://client.example/callback",
        code_verifier: verifier
      })
    })
  );
  expect(tokenResponse.ok, await tokenResponse.clone().text()).toBe(true);
  const token = (await tokenResponse.json()) as { access_token?: string };
  expect(token.access_token).toBeTruthy();

  return {
    accessToken: token.access_token!,
    userId: signUp.user.id,
    orgId,
    memberId
  };
}

async function callMcpTool(
  accessToken: string,
  name: string,
  args: Record<string, unknown>
): Promise<Response> {
  return exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": name
      },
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
}

function firstJsonRpcResult(text: string): {
  result?: { isError?: boolean; content?: Array<{ text?: string }> };
} {
  const jsonText = text
    .split(/\r?\n/)
    .find((line) => line.startsWith("data:"))
    ?.slice("data:".length)
    .trim();
  return JSON.parse(jsonText ?? text);
}

describe("MCP authorization guard with a real access token", () => {
  it("refuses a demoted admin on the next call", async () => {
    const { accessToken, orgId, userId } = await issueAccessToken();

    const adminCall = await callMcpTool(accessToken, "list_company_members", {});
    expect(adminCall.status, await adminCall.clone().text()).toBe(200);
    const adminResult = firstJsonRpcResult(await adminCall.text());
    expect(adminResult.result?.isError).toBeUndefined();
    expect(adminResult.result?.content?.[0]?.text).toContain("Found 1 company member");

    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, userId)
      .run();

    const demotedCall = await callMcpTool(accessToken, "list_company_members", {});
    expect(demotedCall.status, await demotedCall.clone().text()).toBe(200);
    const demotedResult = firstJsonRpcResult(await demotedCall.text());
    expect(demotedResult.result?.isError).toBe(true);
    expect(demotedResult.result?.content?.[0]?.text).toContain("403 Forbidden");
  }, 60000);
});
