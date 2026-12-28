import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import authSchema from "../migrations/0001_auth.sql?raw";
import ssoSchema from "../migrations/0003_sso.sql?raw";

beforeAll(async () => {
  await env.AUTH_DB.exec(authSchema);
  await env.AUTH_DB.exec(ssoSchema);
});

describe("OAuth sign-in flow", () => {
  it("routes an offline-access authorization request to Stockroom sign-in", async () => {
    const registrationResponse = await exports.default.fetch(
      new Request("https://example.com/api/auth/oauth2/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "OAuth landing flow test",
          redirect_uris: ["https://client.example/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none"
        })
      })
    );
    expect(registrationResponse.ok, await registrationResponse.clone().text()).toBe(true);

    const registration = (await registrationResponse.json()) as { client_id?: string };
    expect(registration.client_id).toBeTruthy();

    const authorizationUrl = new URL("/api/auth/oauth2/authorize", "https://example.com");
    authorizationUrl.search = new URLSearchParams({
      response_type: "code",
      client_id: registration.client_id!,
      redirect_uri: "https://client.example/callback",
      scope: "openid profile email offline_access",
      state: "test-state",
      code_challenge: "A".repeat(43),
      code_challenge_method: "S256",
      resource: "https://example.com/mcp"
    }).toString();

    const authorizationResponse = await exports.default.fetch(
      new Request(authorizationUrl, { redirect: "manual" })
    );
    expect(authorizationResponse.status).toBe(302);

    const signInLocation = authorizationResponse.headers.get("location");
    expect(signInLocation).toMatch(/^\/sign-in\?/);

    const signInResponse = await exports.default.fetch(
      new Request(new URL(signInLocation!, "https://example.com"))
    );
    expect(signInResponse.status).toBe(200);
    const signInHtml = await signInResponse.text();
    expect(signInHtml).toContain("Sign in to Stockroom");
    expect(signInHtml).toContain("An AI app wants to connect to your Stockroom notes.");
    expect(signInHtml).toContain('data-endpoint="/api/auth/sign-in/email"');
    expect(signInHtml).toContain('data-endpoint="/api/auth/sign-up/email"');
    expect(signInHtml.match(/type="hidden" data-oauth-query/g)).toHaveLength(3);
    expect(signInHtml).toContain("New here? Create an account");
    expect(signInHtml).toContain("Sign in with your company");

    const styleNonce = signInResponse.headers
      .get("Content-Security-Policy")
      ?.match(/style-src 'nonce-([^']+)'/)?.[1];
    expect(styleNonce).toBeTruthy();
    expect(signInHtml).toContain(`<style nonce="${styleNonce}">`);
  }, 60000);
});
