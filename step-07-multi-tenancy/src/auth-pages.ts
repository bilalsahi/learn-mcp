type Company = { id: string; name: string };

const PAGE_STYLES = `
:root {
  color-scheme: light;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #17243a;
  background: #f3f6fb;
  font-synthesis: none;
  text-rendering: optimizeLegibility;
}

* { box-sizing: border-box; }

body {
  min-height: 100vh;
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 16px;
  background:
    radial-gradient(ellipse at 12% 10%, rgba(107, 196, 180, .17), transparent 35%),
    radial-gradient(ellipse at 90% 92%, rgba(113, 145, 226, .15), transparent 38%),
    #f3f6fb;
}

.page-shell {
  width: min(100%, 500px);
  position: relative;
  padding: 32px;
  border: 1px solid #e4e9f1;
  border-radius: 24px;
  background: rgba(255, 255, 255, .96);
  box-shadow: 0 24px 70px rgba(28, 43, 68, .11), 0 2px 8px rgba(28, 43, 68, .04);
}

.brand-lockup {
  display: flex;
  align-items: center;
  gap: 11px;
  margin-bottom: 27px;
}

.brand-mark {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 13px;
  color: #fff;
  background: linear-gradient(145deg, #1d7f79, #315c91);
  box-shadow: 0 5px 12px rgba(36, 111, 123, .2);
  font-size: 19px;
  font-weight: 750;
}

.brand-name {
  color: #17243a;
  font-size: 15px;
  font-weight: 750;
  letter-spacing: -.02em;
}

.brand-label {
  margin-left: 5px;
  color: #7a8799;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .12em;
}

.page-shell > h1 {
  margin: 0;
  color: #142239;
  font-size: clamp(25px, 5vw, 30px);
  font-weight: 720;
  letter-spacing: -.045em;
  line-height: 1.2;
}

.auth-intro {
  margin: 10px 0 25px;
  color: #66748a;
  font-size: 14px;
  line-height: 1.65;
}

.auth-intro p { margin: 0; }

.auth-section h2 {
  margin: 0 0 16px;
  color: #24334a;
  font-size: 16px;
  font-weight: 680;
  letter-spacing: -.015em;
}

.auth-form {
  display: grid;
  gap: 14px;
}

.auth-form label {
  display: grid;
  gap: 7px;
  color: #45546a;
  font-size: 13px;
  font-weight: 600;
}

.auth-form input {
  width: 100%;
  min-height: 47px;
  padding: 0 13px;
  border: 1px solid #d8e0eb;
  border-radius: 10px;
  outline: none;
  color: #17243a;
  background: #fbfcfe;
  font: inherit;
  font-size: 14px;
  transition: border-color .16s ease, box-shadow .16s ease, background .16s ease;
}

.auth-form input::placeholder { color: #a0aabc; }

.auth-form input:focus {
  border-color: #3a8b8b;
  background: #fff;
  box-shadow: 0 0 0 4px rgba(58, 139, 139, .13);
}

.auth-form button,
.page-shell button {
  min-height: 46px;
  padding: 0 17px;
  border: 0;
  border-radius: 10px;
  color: #fff;
  background: linear-gradient(105deg, #176e70, #315b91);
  box-shadow: 0 7px 15px rgba(37, 97, 121, .17);
  font: inherit;
  font-size: 14px;
  font-weight: 680;
  cursor: pointer;
  transition: transform .16s ease, box-shadow .16s ease, filter .16s ease;
}

.auth-form button:hover,
.page-shell button:hover {
  filter: brightness(1.05);
  box-shadow: 0 9px 20px rgba(37, 97, 121, .22);
  transform: translateY(-1px);
}

.auth-form button:focus-visible,
.page-shell button:focus-visible,
.page-shell a:focus-visible {
  outline: 3px solid rgba(58, 139, 139, .35);
  outline-offset: 3px;
}

.auth-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 25px 0 22px;
  color: #8995a7;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .11em;
}

.auth-divider::before,
.auth-divider::after {
  height: 1px;
  flex: 1;
  background: #e8edf3;
  content: "";
}

.signup-section {
  padding: 20px;
  border: 1px solid #e9edf3;
  border-radius: 15px;
  background: #f8fafc;
}

.signup-section h2 { margin-bottom: 14px; }

.password-hint {
  margin: -5px 0 0;
  color: #77859a;
  font-size: 12px;
}

.page-shell > p,
.page-shell > ul,
.page-shell > input {
  color: #5e6d82;
  font-size: 14px;
  line-height: 1.65;
}

.page-shell > ul { padding-left: 20px; }

.page-shell li { margin: 8px 0; }

.page-shell a {
  color: #216f79;
  font-weight: 650;
  text-underline-offset: 3px;
}

.page-shell #status {
  min-height: 20px;
  margin: 14px 0 0;
  color: #9b3b38;
  font-size: 13px;
  line-height: 1.5;
}

.page-shell #status:empty { display: none; }

@media (max-width: 520px) {
  body { align-items: flex-start; padding: 16px 12px; }
  .page-shell { padding: 24px 20px; border-radius: 19px; }
  .brand-lockup { margin-bottom: 23px; }
  .signup-section { padding: 17px; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; transition-duration: .01ms !important; }
}
`;

const ACCOUNT_SCRIPT = `
const status = document.querySelector("#status");
document.querySelectorAll(".auth-form").forEach((form) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "Working…";
    const data = Object.fromEntries(new FormData(form));
    const endpoint = form.dataset.endpoint;
    const created = form.dataset.created === "true";
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Sign-in failed.");

      const oauthQuery = form.querySelector("[data-oauth-query]").value;
      if (oauthQuery) {
        const continuation = await fetch("/api/auth/oauth2/continue", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ oauth_query: oauthQuery, ...(created ? { created: true } : {}) })
        });
        const next = await continuation.json();
        if (!continuation.ok || typeof next.url !== "string") {
          throw new Error(next.message || "Could not continue connector sign-in.");
        }
        location.assign(next.url);
        return;
      }

      status.textContent = created
        ? "Your account is ready. You may close this page."
        : "You are signed in. You may close this page.";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Sign-in failed.";
    }
  });
});
document.querySelectorAll("[data-sso-form]").forEach((form) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "Redirecting to your company sign-in…";
    const email = new FormData(form).get("email");
    const oauthQuery = form.querySelector("[data-oauth-query]").value;
    const callbackPath = oauthQuery
      ? \`/select-company?\${oauthQuery}\`
      : "/select-company";
    try {
      const response = await fetch("/api/auth/sign-in/sso", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          callbackURL: new URL(callbackPath, location.origin).href
        })
      });
      const result = await response.json();
      if (!response.ok || typeof result.url !== "string") {
        throw new Error(result.message || "Could not start company sign-in.");
      }
      location.assign(result.url);
    } catch (error) {
      status.textContent =
        error instanceof Error ? error.message : "Could not start company sign-in.";
    }
  });
});
`;

const SSO_PROVIDER_SCRIPT = `
const status = document.querySelector("#status");
const form = document.querySelector("[data-sso-provider-form]");
const resultBox = document.querySelector("#sso-provider-result");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  status.textContent = "Linking identity provider…";
  const fields = Object.fromEntries(new FormData(form));
  try {
    const response = await fetch("/api/auth/sso/register", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: fields.providerId,
        issuer: fields.issuer,
        domain: fields.domain,
        organizationId: fields.organizationId,
        oidcConfig: {
          clientId: fields.clientId,
          clientSecret: fields.clientSecret,
          skipDiscovery: true,
          authorizationEndpoint: fields.authorizationEndpoint,
          tokenEndpoint: fields.tokenEndpoint,
          userInfoEndpoint: fields.userInfoEndpoint,
          jwksEndpoint: fields.jwksEndpoint,
          pkce: true
        }
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "Could not link the identity provider.");
    status.textContent = "Identity provider linked to this company.";
    resultBox.hidden = false;
    resultBox.querySelector("[data-redirect-uri]").textContent = result.redirectURI || "";
  } catch (error) {
    status.textContent =
      error instanceof Error ? error.message : "Could not link the identity provider.";
  }
});
`;

const COMPANY_SCRIPT = `
const status = document.querySelector("#status");
document.querySelectorAll("[data-company-id]").forEach((button) => {
  button.addEventListener("click", async () => {
    status.textContent = "Selecting company…";
    try {
      const oauthQuery = document.querySelector("#oauth-query").value;
      const selected = await fetch("/api/auth/organization/set-active", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId: button.dataset.companyId })
      });
      const selectedResult = await selected.json();
      if (!selected.ok) throw new Error(selectedResult.message || "Could not select this company.");

      if (!oauthQuery) {
        status.textContent = "Company selected. You may close this page.";
        return;
      }

      const continuation = await fetch("/api/auth/oauth2/continue", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery })
      });
      const next = await continuation.json();
      if (!continuation.ok || typeof next.url !== "string") {
        throw new Error(next.message || "Could not continue connector sign-in.");
      }
      location.assign(next.url);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Company selection failed.";
    }
  });
});
`;

const INVITATION_SCRIPT = `
const status = document.querySelector("#status");
const acceptButton = document.querySelector("[data-accept-invitation]");
acceptButton.addEventListener("click", async () => {
  status.textContent = "Accepting invitation…";
  acceptButton.disabled = true;
  try {
    const response = await fetch("/api/auth/organization/accept-invitation", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invitationId: acceptButton.dataset.acceptInvitation })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "Could not accept this invitation.");
    status.textContent =
      "Invitation accepted. Reconnect your connector and choose this company to work in it.";
  } catch (error) {
    acceptButton.disabled = false;
    status.textContent = error instanceof Error ? error.message : "Could not accept this invitation.";
  }
});
`;

const CONSENT_SCRIPT = `
const status = document.querySelector("#status");
document.querySelectorAll("[data-accept]").forEach((button) => {
  button.addEventListener("click", async () => {
    status.textContent = "Working…";
    try {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accept: button.dataset.accept === "true",
          oauth_query: document.querySelector("#oauth-query").value
        })
      });
      const result = await response.json();
      if (!response.ok || typeof result.url !== "string") {
        throw new Error(result.message || "Could not finish connector authorization.");
      }
      location.assign(result.url);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Authorization failed.";
    }
  });
});
`;

export function getSignedOAuthQuery(params: URLSearchParams): string {
  const signedParams = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  return new URLSearchParams([...params].filter(([key]) => signedParams.has(key))).toString();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(title: string, content: string, script: string, pageClass = ""): Response {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
    <style nonce="${nonce}">${PAGE_STYLES}</style>
  </head>
  <body>
    <main class="page-shell ${escapeHtml(pageClass)}">
      <header class="brand-lockup">
        <span class="brand-mark" aria-hidden="true">S</span>
        <span class="brand-name">Stockroom <span class="brand-label">SALES</span></span>
      </header>
      <h1>${escapeHtml(title)}</h1>
      ${content}
      <p id="status" role="status" aria-live="polite"></p>
    </main>
    <script nonce="${nonce}">${script}</script>
  </body>
</html>`;

  return new Response(html, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

export function renderAccountPage(
  mode: "sign-in" | "sign-up",
  oauthQuery: string
): Response {
  const isSignUp = mode === "sign-up";
  const signInSection = `<section class="auth-section" id="sign-in">
      <h2>${isSignUp ? "Already have an account? Sign in" : "Welcome back"}</h2>
      <form class="auth-form" data-endpoint="/api/auth/sign-in/email" data-created="false">
        <label>Email address
          <input name="email" type="email" autocomplete="email" placeholder="you@company.com" required>
        </label>
        <label>Password
          <input name="password" type="password" autocomplete="current-password" required>
        </label>
        <input type="hidden" data-oauth-query value="${escapeHtml(oauthQuery)}">
        <button type="submit">Sign in</button>
      </form>
    </section>`;
  const signUpSection = `<section class="auth-section signup-section" id="create-account">
      <h2>${isSignUp ? "Create your account" : "New here? Create an account"}</h2>
      <form class="auth-form" data-endpoint="/api/auth/sign-up/email" data-created="true">
        <label>Name
          <input name="name" autocomplete="name" placeholder="Your name" required>
        </label>
        <label>Email address
          <input name="email" type="email" autocomplete="email" placeholder="you@company.com" required>
        </label>
        <label>Password
          <input name="password" type="password" autocomplete="new-password" minlength="8" required>
        </label>
        <p class="password-hint">Use at least 8 characters.</p>
        <input type="hidden" data-oauth-query value="${escapeHtml(oauthQuery)}">
        <button type="submit">Create account</button>
      </form>
    </section>`;
  const ssoSection = `<section class="auth-section" id="company-sso">
      <h2>Sign in with your company</h2>
      <form class="auth-form" data-sso-form>
        <label>Work email address
          <input name="email" type="email" autocomplete="email" placeholder="you@company.com" required>
        </label>
        <input type="hidden" data-oauth-query value="${escapeHtml(oauthQuery)}">
        <button type="submit">Continue with single sign-on</button>
      </form>
    </section>`;
  const sections = isSignUp
    ? `${signUpSection}<div class="auth-divider" aria-hidden="true"></div>${signInSection}<div class="auth-divider" aria-hidden="true"></div>${ssoSection}`
    : `${signInSection}<div class="auth-divider" aria-hidden="true"></div>${ssoSection}<div class="auth-divider"><span>NEW TO STOCKROOM</span></div>${signUpSection}`;
  const description = isSignUp
    ? "Create an account to connect your AI app to your Stockroom notes."
    : "An AI app wants to connect to your Stockroom notes.";
  const content = `<div class="auth-intro"><p>${description}</p></div>${sections}`;

  return page(
    isSignUp ? "Create your Stockroom account" : "Sign in to Stockroom",
    content,
    ACCOUNT_SCRIPT,
    "account-page"
  );
}

export function renderCompanyPage(companies: Company[], oauthQuery: string): Response {
  const options = companies
    .map(
      (company) =>
        `<li><button type="button" data-company-id="${escapeHtml(company.id)}">${escapeHtml(company.name)}</button></li>`
    )
    .join("");
  const content = `<p>Choose the company this connector will access.</p>
    <ul>${options}</ul>
    <input id="oauth-query" type="hidden" value="${escapeHtml(oauthQuery)}">`;

  return page("Choose a company", content, COMPANY_SCRIPT);
}

export function renderInvitationPage(invitation: {
  invitationId: string;
  companyName: string;
  email: string;
  role: "admin" | "member";
}): Response {
  const content = `<p>You have been invited to join <strong>${escapeHtml(invitation.companyName)}</strong> as <strong>${escapeHtml(invitation.role)}</strong>.</p>
    <p>This invitation was issued to <strong>${escapeHtml(invitation.email)}</strong>. Accepting adds your account to the company; you can then reconnect your connector and choose it.</p>
    <button type="button" data-accept-invitation="${escapeHtml(invitation.invitationId)}">Accept invitation</button>`;

  return page("Accept company invitation", content, INVITATION_SCRIPT);
}

export function renderSsoProviderPage(input: {
  organizationId: string;
  companyName: string;
}): Response {
  const content = `<p>Link <strong>${escapeHtml(input.companyName)}</strong>'s OIDC identity provider. Staff who sign in through it join this company with the <strong>member</strong> role. Only a company admin can link or change this provider.</p>
    <form class="auth-form" data-sso-provider-form>
      <input type="hidden" name="organizationId" value="${escapeHtml(input.organizationId)}">
      <label>Provider ID
        <input name="providerId" placeholder="acme-oidc" required>
      </label>
      <label>Email domain
        <input name="domain" placeholder="acme.com" required>
      </label>
      <label>Issuer URL
        <input name="issuer" type="url" placeholder="https://idp.acme.com" required>
      </label>
      <label>Client ID
        <input name="clientId" required>
      </label>
      <label>Client secret
        <input name="clientSecret" type="password" autocomplete="off" required>
      </label>
      <label>Authorization endpoint
        <input name="authorizationEndpoint" type="url" required>
      </label>
      <label>Token endpoint
        <input name="tokenEndpoint" type="url" required>
      </label>
      <label>UserInfo endpoint
        <input name="userInfoEndpoint" type="url" required>
      </label>
      <label>JWKS endpoint
        <input name="jwksEndpoint" type="url" required>
      </label>
      <button type="submit">Link identity provider</button>
    </form>
    <p id="sso-provider-result" hidden>Redirect URI to register at the identity provider: <code data-redirect-uri></code></p>`;

  return page("Link a company identity provider", content, SSO_PROVIDER_SCRIPT);
}

export function renderConsentPage(
  clientHost: string,
  redirectTarget: string,
  scopes: string[],
  oauthQuery: string
): Response {
  const scopeList = scopes.length
    ? `<ul>${scopes.map((scope) => `<li>${escapeHtml(scope)}</li>`).join("")}</ul>`
    : "<p>No additional permissions were requested.</p>";
  const content = `<p>An application hosted at <strong>${escapeHtml(clientHost)}</strong> requests access for the selected company.</p>
    <p>After authorization, your browser will return to <strong>${escapeHtml(redirectTarget)}</strong>.</p>
    <p>Requested permissions:</p>
    ${scopeList}
    <input id="oauth-query" type="hidden" value="${escapeHtml(oauthQuery)}">
    <button type="button" data-accept="true">Allow</button>
    <button type="button" data-accept="false">Deny</button>`;

  return page("Authorize this connector", content, CONSENT_SCRIPT);
}
