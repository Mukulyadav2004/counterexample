# Step 06a-steps

Built by Tirion with chatgpt gpt-6.2-sol, session sess_7b7f8df073a3ec75, try 1. Prompt: docs/build/prompts/06a-steps.md

Implemented sweep and deep crew steps. Sweep jobs run adapters first, then batch functions in groups of 40 with numeric-limit files first. Deep jobs use seeded fast-check inputs and stop at the job deadline. Untested functions are counted by reason without stopping the batch, and checkpoints retain only compact results.

Tests confirm that `runWorkflow` writes findings for `findLink` and `LineReader`, and that a deep job on `findLinkSafely` finds nothing and respects its deadline.

`npm run typecheck` passed. `npm test` passed all 56 tests.

Files changed: `src/crew-steps.ts`, `src/cli.ts`, `src/config.ts`, `src/rules.ts`, `src/run-worker.ts`, `src/worker.mjs`, `src/verify-replay.ts`, and `test/crew-steps.test.ts`.
