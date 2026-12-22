# Step 06-crew

Built by Tirion with chatgpt gpt-6.2-sol, session sess_61be804e427c3ebf, try 3. Prompt: docs/build/prompts/06-crew.md

Added the missing SIGKILL coverage in `test/crew-workflow.test.ts` and `test/fixtures/crew-crash.ts`. The tests kill a crew workflow subprocess during each of five steps, restart it, and verify that every effect occurs exactly once and the journal remains valid.

No existing tests were weakened. `npm run typecheck` passed, and all 34 tests passed.
