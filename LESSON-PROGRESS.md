# Lesson progress

- Step: 07 Multi-tenancy
- Finished: code, cross-tenant suite (17 tests, 89 total), deployed Worker, TENANCY.md, NOTES.md draft, fork synced with upstream and pushed.
- Next: add `claude.png` and `chatgpt.png` (plus extra screenshots showing two companies and a refused cross-company request) to `step-07-multi-tenancy/`; rewrite the three Reflection lines in NOTES.md in your own words; update TENANCY.md Prompt 8; then commit, tag `step-07-done`, push, and update the submission form.
- Check again: why RLS still blocks a query whose `WHERE org_id` clause is removed; how the tenant router hides shared vs. dedicated tier from tools; why membership and role are re-checked on every request.
- Next session: Step 08 Search by meaning with pgvector (start a new session and say hello).
