Read AGENTS.md, src/crew.ts and src/verify.ts. Build src/fix.ts and add it to the crew's step table.
There are two built checkouts: BASE_REPO (never changed) and FIX_REPO.
1. Before each attempt reset the fix checkout: git checkout -- and git clean -fdq on config.resetPaths only, then git checkout --detach origin/main. Refuse if FIX_REPO equals BASE_REPO.
2. Copy the failing test in. The prompt for the agent holds the function, file, test path, the command that runs the test, and the last counterexample if there is one. Rules in the prompt: fix the root cause, change only that file, no new dependency, do not special-case the failing input, raising a limit is not a fix. Give paths, do not paste the file.
3. Run tirion --prompt <text> --cd FIX_REPO --mode build --access workspace --prompt-permission-mode fail-on-ask --format result-json --timeout 900 in its own process group, with TIRION_HOME from FIXER_TIRION_HOME. Write its pid to agent.pid. Keep stdout and stderr in the run folder. Exit 1 alone is not a failure: the diff decides.
4. Check the diff on config.resetPaths. HALT if it is empty, touches another file, or changes the generated test.
5. If 5 of the last 10 agent runs failed to reach the model, pause fix jobs for 5 minutes and do other jobs.
6. Never start a fix for a finding with private=true.
Tests use a fake tirion script that applies a given patch, hangs, or edits a forbidden file, in a temporary git repo.
