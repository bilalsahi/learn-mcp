import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    compatibilityDate: "2026-12-19",
    compatibilityFlags: ["global_fetch_strictly_public"],
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "6521d2825a5f4ee78d07716b241957d0" }),
      AUTH_DB: bindings.d1({
        id: "1b5d80bd-2dc7-4901-85d2-6505b0094b12",
        name: "learn-mcp-step-04-auth"
      }),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret()
    }
  }
});