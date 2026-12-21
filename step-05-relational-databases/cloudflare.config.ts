import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-05",
    compatibilityDate: "2026-12-20",
    compatibilityFlags: ["global_fetch_strictly_public"],
    entrypoint: "src/index.ts",
    env: {
      AUTH_DB: bindings.d1({
        id: "0bcdff44-b760-4075-a2cb-3d8307893c77",
        name: "learn-mcp-step-05-auth"
      }),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      DATABASE_URL: bindings.secret()
    }
  }
});