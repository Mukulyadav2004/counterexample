Read AGENTS.md. SonarQube Cloud still shows four open issues. Fix them without changing what the code does.

1. typescript:S2871, sorting without a compare function: src/config.ts line 138, src/night.ts line 32, src/prove.ts line 83. Compare with String.localeCompare and the locale "en", as src/scout.ts does. In src/night.ts the newest run folder must still come first: the names are dates, such as 2026-12-23-06-10-39.939.
2. typescript:S5443, src/proof-checks.ts line 70: runCheck hands process.env.TMPDIR to the child process. Hand over tmpdir() from node:os instead. The child keeps getting the same folder on macOS.

Add a test for the order of the run folders if there is none. Change nothing else.
