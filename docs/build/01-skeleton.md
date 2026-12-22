# Step 01-skeleton

Built by Tirion with github-copilot gpt-5.4-nano, session sess_339b88f41b921972, try 1. Prompt: docs/build/prompts/01-skeleton.md

Implemented the requested repo skeleton.

### What I changed/added
- **package.json**: kept existing deps, added:
  - `"type": "module"`, `"private": true`, `"engines.node": ">=22.18 <23"`
  - scripts: `test`, `coverage`, `typecheck`, `targets`, `selftest`, `doctor`, `night`, `resume`, `report` (`typecheck` runs `tsc` directly; `test` and `coverage` use Node’s test runner)
- **.nvmrc**: `22`
- **tsconfig.json**: typecheck-only (`strict`, `noEmit`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, `module: nodenext`, includes `src` + `test`)
- **sonar-project.properties**: set org/key/sources/tests/lcov/exclusions as requested
- **.github/workflows/ci.yml**: runs on push to `main` and `pull_request`:
  - checkout (fetch-depth 0), setup-node from `.nvmrc`, `npm ci`, `npm run typecheck`, `npm run coverage`, then Sonar scan only if `secrets.SONAR_TOKEN` is set
- **src/config.ts**
  - `loadTarget(name)` loads `targets/<name>/counterexample.config.json`, validates fields “by hand”, applies defaults for optional fields: `workspaces`, `sources`, `resetPaths`, `commands`, `strict`
  - `env(name)` throws with one clear line if missing
- **src/cli.ts**
  - dispatches commands
  - known-but-not-built commands print **`not built yet`** and exit **2**
  - unknown command prints the command list and exits **2**
  - built command: `targets`
- **Tests**
  - `test/config.test.ts`: loads `sample` + `omega`, tests missing required field, tests missing env var
  - `test/cli.test.ts`: tests unknown CLI command behavior

### Verification
- `npm run typecheck` ✅
- `npm test` ✅

### Note about the `coverage` script
`npm run coverage` creates `coverage/`, then uses Node 22’s `spec` reporter for stdout and its `lcov` reporter for `coverage/lcov.info`. Both `test` and `coverage` pass the quoted test glob to Node so it discovers top-level and nested tests.
