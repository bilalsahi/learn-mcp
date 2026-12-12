import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    compatibilityDate: "2026-12-12",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "a18468817d1344e4b82df90fcd7689bc" })
    }
  }
});
