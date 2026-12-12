import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    compatibilityDate: "2026-12-12",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "" })
    }
  }
});
