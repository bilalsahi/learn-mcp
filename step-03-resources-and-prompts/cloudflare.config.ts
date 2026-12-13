import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-03",
    compatibilityDate: "2026-12-12",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "dbcf2231a64743b99ab363231f5690fb" })
    }
  }
});