# Step 13-sorting

Built by Tirion with chatgpt gpt-6.2-sol, session sess_ceec3cae7a65593c. Prompt: docs/build/prompts/13-sorting.md

Fixed the four reported findings. The sorts in `src/config.ts`, `src/night.ts`, and `src/prove.ts` now use `localeCompare` with `"en"`. Run folders still sort newest first, and `test/night.test.ts` now verifies that resume selects the newest unfinished run. `src/proof-checks.ts` now passes `tmpdir()` as the child’s `TMPDIR`.

`npm run typecheck` passed. `npm test` passed all 101 tests on rerun after an initial failure in the existing process-group timeout test. SonarQube Cloud was not checked offline.
