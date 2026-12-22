# Step 07-report

Built by Tirion with chatgpt gpt-6.2-sol, session sess_827813bcdf67fce8, try 1. Prompt: docs/build/prompts/07-report.md

Implemented scout scoring and deep-job selection, including a 60-second model timeout, logged fallback to the top score, and a three-failure cutoff that survives restarts.

Run `npm run report -- <run-folder>` to generate `MORNING.md` and local issue drafts for non-private findings. The log and findings supply the facts; the model supplies only the optional summary. No drafts were posted.

The checkout had no `src/crew.ts`, so I added a crew entry point around the existing queue and workflow. Deep-job selection is wired into that entry point; the `night` and `resume` CLI commands remain stubs because there is no CLI run host.

`npm run typecheck` passed. `npm test` passed all 41 tests.

Changed: `src/cli.ts`, `src/crew.ts`, `src/local-model.ts`, `src/log.ts`, `src/report.ts`, `src/scout.ts`, `src/verify-source.ts`, `test/report.test.ts`, `test/scout.test.ts`, `docs/build/07-report.md`.
