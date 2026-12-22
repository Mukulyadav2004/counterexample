# Step 06b-night

Built by Tirion with chatgpt gpt-6.2-sol, session sess_502e32ac9712095e, try 1. Prompt: docs/build/prompts/06b-night.md

Implemented `night` and `resume`. Both preserve the original deadline across restarts, resume unfinished jobs without rerunning finished ones, and write `MORNING.md` when the run completes. SIGINT and SIGTERM log the interruption and release the lock without marking the run finished.

The sample SIGKILL test verified one run folder, one finding each for `findLink` and `LineReader`, no rerun of a finished job, and a valid log. Fix retries are wired but remain inactive until the fix steps are available.

`npm run typecheck` and `npm test` passed. All 60 tests passed.

Files changed: `src/night.ts`, `src/cli.ts`, `src/crew.ts`, `src/crew-queue.ts`, `src/crew-steps.ts`, and `test/night.test.ts`.
