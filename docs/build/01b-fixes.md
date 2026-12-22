# Step 01b-fixes

Built by Tirion with chatgpt gpt-6.2-sol, session sess_09b1be87ff2e82c2, try 1. Prompt: docs/build/prompts/01b-fixes.md

Fixed all six review findings. Node 22 now writes `coverage/lcov.info` directly, both test scripts pass a quoted glob to Node, and typechecking runs `tsc` without going through the CLI. CI now checks the job-level `SONAR_TOKEN` and uses the SonarQube action at `@v6`.

The config test uses a temporary directory outside `targets/`, and the CLI tests cover both `targets` and an unbuilt command.

Verified locally: `npm run typecheck`, `npm test` (6 passed), and `npm run coverage` all passed. The hosted workflow was not run.

Changed: `package.json`, `src/cli.ts`, `src/config.ts`, `.github/workflows/ci.yml`, `test/config.test.ts`, `test/cli.test.ts`, and `docs/build/01-skeleton.md`. Deleted `src/coverage-to-lcov.ts`.
