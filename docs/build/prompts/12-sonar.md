Read AGENTS.md. SonarQube Cloud reported these points in our code. Fix all of them without changing behaviour.

1. Commands are started by name, so the first match in PATH decides which program runs (rule S4036). Create src/executable.ts with executable(name): it walks PATH, skips entries that are not absolute or whose directory is writable for everyone (mode & 0o002), and returns the full path of the first executable file. If there is none it returns the name, so that starting it fails with ENOENT as before. PATH is read at every call, because tests change it. Use it wherever src/ starts git, gh, ps, tirion or npx: src/gate-pr.ts, src/gate-sonar.ts, src/fix-agent.ts, src/fix-checkout.ts, src/scout.ts, src/crew-agent.ts, src/pinned-repo.ts, src/doctor.ts. A command that runs through a shell stays as it is.
2. src/selftest.ts and src/manifest.ts: sort() needs a compare function (S2871). Compare by code unit, so that the order stays what it is today.
3. src/proof-checks.ts, src/report.ts, src/crew-agent.ts: simplify the regular expressions with super-linear backtracking (S8786). They must accept the same text as before.
4. src/verify-source.ts: group the alternatives of the regular expression (S5850).
5. src/proof-worker.ts: Number.NaN instead of NaN (S7773). src/crew-steps.ts: Math.trunc or an equal expression instead of | 0 (S7767); the seed must stay a 32 bit integer.

Add test/executable.test.ts: the first match wins, a relative entry and a directory writable for everyone are skipped, an unknown name comes back unchanged.
You are finished when npm run typecheck and npm test both pass. Do not commit.
