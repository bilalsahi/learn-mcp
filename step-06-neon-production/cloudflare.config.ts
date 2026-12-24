import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-06",
    compatibilityDate: "2026-12-22",
    compatibilityFlags: ["global_fetch_strictly_public"],
    entrypoint: "src/index.ts",
    env: {
      AUTH_DB: bindings.d1({
        id: "879136b9-9f6a-4fed-9900-6f2e65061a6c",
        name: "learn-mcp-step-06-auth"
      }),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      HYPERDRIVE: bindings.hyperdrive({
        id: "258657878cd54fc8bd279b17ee0183c9",
        ...(process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
          ? {
              dev: {
                connectionString:
                  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
              }
            }
          : {})
      })
    }
  }
});