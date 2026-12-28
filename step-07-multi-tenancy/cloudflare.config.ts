import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-07",
    compatibilityDate: "2026-12-22",
    compatibilityFlags: ["global_fetch_strictly_public"],
    entrypoint: "src/index.ts",
    env: {
      AUTH_DB: bindings.d1({
        id: "474c9d1a-182c-4352-bd16-d4bca21dde05",
        name: "learn-mcp-step-07-auth"
      }),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      HYPERDRIVE: bindings.hyperdrive({
        id: "89872545b7a940b2b45e4cda85273f2b",
        ...(process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
          ? {
              dev: {
                connectionString:
                  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
              }
            }
          : {})
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "2b5e63171686476396038d73db93e2e3",
        ...(process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE
          ? {
              dev: {
                connectionString:
                  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE
              }
            }
          : {})
      }),
      SETTINGS_KV: bindings.kv({
        id: "2914ba9de19d4dac93d0864c589f2427"
      })
    }
  }
});