CREATE TABLE IF NOT EXISTS "ssoProvider" ("id" text not null primary key, "issuer" text not null, "oidcConfig" text, "samlConfig" text, "userId" text not null references "user" ("id") on delete cascade, "providerId" text not null unique, "organizationId" text, "domain" text not null);

CREATE INDEX IF NOT EXISTS "ssoProvider_organizationId_idx" on "ssoProvider" ("organizationId");

CREATE INDEX IF NOT EXISTS "ssoProvider_userId_idx" on "ssoProvider" ("userId");
