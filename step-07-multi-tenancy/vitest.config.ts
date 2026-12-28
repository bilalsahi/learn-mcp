import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

if (!process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
    "postgres://test:test@localhost:5432/step07_test";
}
if (
  !process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE
) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE =
    "postgres://test:test@localhost:5432/step07_dedicated_test";
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        compatibilityDate: "2026-12-15",
        bindings: {
          BETTER_AUTH_URL: "https://example.com",
          BETTER_AUTH_SECRET: "step-07-auth-test-secret-not-for-deployment"
        }
      }
    })
  ],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 60000
  }
});