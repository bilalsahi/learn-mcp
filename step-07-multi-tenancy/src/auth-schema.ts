import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./auth.js";

export const auth = createAuth({
  BETTER_AUTH_URL: "https://schema-generation.invalid"
}, new DatabaseSync(":memory:"));
