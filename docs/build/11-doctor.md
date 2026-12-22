# Step 11-doctor

Built by Tirion with chatgpt gpt-6.2-sol, session sess_7bbab219df25f3c1, try 1. Prompt: docs/build/prompts/11-doctor.md

Implemented `npm run doctor`. It prints `OK`, `WARN`, or `FIX`, gives remediation commands, and exits 1 if any check reports `FIX`. It does not print tokens or apply fixes. The sample explicitly skips fork, Sonar, and agent checks; checkout checks still run.

`npm run typecheck` and all 87 tests passed. GitHub and Sonar were tested offline with fake commands and a local HTTP server, not against live services.

Changed: `src/doctor.ts`, `src/doctor-checkout.ts`, `src/cli.ts`, `src/gate-pr.ts`, `test/doctor.test.ts`, and `test/cli.test.ts`.
