Read AGENTS.md, src/run-worker.ts and src/rules/. Build src/verify.ts, which turns a suspect into a finding.
1. Run a control input first: the same rule with a small count or an uncut stream. If it fails, return UNKNOWN. Then re-run the suspect in 3 fresh processes: 3 of 3 the same wrong answer is PROCEED, 0 of 3 is HALT, anything else is UNKNOWN.
2. Shrink: the smallest count that fails while one less passes, then the shortest payload that still fails.
3. callers: number of non-test source files, other than its own, that name the function.
4. Link findings that share a rule and a count when one file imports the other. Keep the one that is imported, list the other in alsoAffects.
5. Write findings/<id>.json with { id, verdict, function, file, rule, input, want, got, runs, callers, alsoAffects, commit, private } and a failing test file made from the target's test template. Create targets/omega/test-template.txt (vitest) and targets/sample/test-template.txt (node:test). No model writes this test. Ids are F-001, F-002 and so on, and the same bug keeps its id when it is found again.
6. If the function or file name suggests redaction, masking, secrets, tokens or credentials, set private=true, write everything to the folder PRIVATE_DIR (default ~/counterexample-private) and return only a count for the log.
Tests: shrink finds 40 for the sample's findLink, a flaky function gives UNKNOWN, a private finding leaves no detail in the run folder.
