import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        compatibilityDate: "2026-12-15",
        bindings: {
          BETTER_AUTH_URL: "https://example.com",
          BETTER_AUTH_SECRET: "step-05-auth-test-secret-not-for-deployment"
        }
      }
    })
  ],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 60000
  }
});