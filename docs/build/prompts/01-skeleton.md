Read AGENTS.md and package.json. Create the skeleton of this repo.
1. package.json: keep the dependencies. type module, private true, engines.node ">=22.18 <23". Scripts: test, coverage, typecheck, and targets, selftest, doctor, night, resume, report, which run node src/cli.ts <name>. Add .nvmrc with 22.
2. test script: node --test over test/**/*.test.ts.
3. coverage script: node --test --experimental-test-coverage --test-coverage-include='src/**' with the spec reporter on stdout and the lcov reporter to coverage/lcov.info.
4. tsconfig.json for type checking only: strict, noEmit, erasableSyntaxOnly, allowImportingTsExtensions, module nodenext, include src and test.
5. sonar-project.properties: organization mukulyadav2004, project key Mukulyadav2004_counterexample, sources src, tests test, lcov path coverage/lcov.info, exclusions runs/**,docs/**,targets/**.
6. .github/workflows/ci.yml on push to main and on pull_request: checkout with fetch-depth 0, setup-node from .nvmrc, npm ci, typecheck, coverage, then SonarSource/sonarqube-scan-action with SONAR_TOKEN from secrets. The scan step runs only when that secret is set.
7. src/config.ts: loadTarget(name) reads targets/<name>/counterexample.config.json, validates it by hand and returns a typed object, with defaults for optional fields (workspaces, sources, resetPaths, commands, strict). env(name) returns a required environment value or fails with one clear line. A command asks only for the values it uses.
8. src/cli.ts: dispatches the commands. A command that is not built yet prints "not built yet" and exits 2. An unknown command prints the list and exits 2.
Tests: config loading for both targets, a missing field, a missing environment value, the CLI on an unknown command.
