# Step 08-fix

Built by Tirion with chatgpt gpt-6.2-sol, session sess_f4c3646bc252381f, try 1. Prompt: docs/build/prompts/08-fix.md

Implemented `src/fix.ts` and registered it in the crew’s step table. It refuses private findings and checkouts that alias or overlap `BASE_REPO`, resets only the configured paths before detaching at `origin/main`, and runs Tirion in a separate process group with PID tracking and per-attempt logs. Exit 1 does not reject a valid source-only diff. Empty diffs, generated-test changes, and changes to other files halt the attempt.

Five model-reach failures in the last ten runs pause fix jobs for five minutes while other jobs continue. The generated test is placed beside the source, so both must be covered by `resetPaths`. Automatic fix-job creation still waits for the remaining pipeline steps.

`npm run typecheck` and `npm test` passed: **71 tests**, with no network or real model calls. Test concurrency was capped at four after the existing night-restart test missed its time budget at default concurrency; no tests were skipped.

Changed: `package.json`, `src/{fix,fix-agent,fix-checkout,crew,crew-agent,crew-queue,crew-steps}.ts`, `test/fix.test.ts`, and `test/fixtures/fake-tirion.sh`.
