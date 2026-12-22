# Step 01-skeleton

Built by Tirion with github-copilot gpt-5.4-nano, session sess_339b88f41b921972, try 1. Prompt: docs/build/prompts/01-skeleton.md

Implemented the requested repo skeleton.

### What I changed/added
- **package.json**: kept existing deps, added:
  - `"type": "module"`, `"private": true`, `"engines.node": ">=22.18 <23"`
  - scripts: `test`, `coverage`, `typecheck`, `targets`, `selftest`, `doctor`, `night`, `resume`, `report` (all `node src/cli.ts <name>` except `test`/`coverage`)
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
  - built commands: `typecheck`, `targets`
- **src/coverage-to-lcov.ts**: generates `coverage/lcov.info` from Node’s v8 coverage output
- **Tests**
  - `test/config.test.ts`: loads `sample` + `omega`, tests missing required field, tests missing env var
  - `test/cli.test.ts`: tests unknown CLI command behavior

### Verification
- `npm run typecheck` ✅
- `npm test` ✅

### Note about the `coverage` script
This Node version **does not support** `--test-coverage-reporter=lcov` / `--test-coverage-output` (those flags fail with “bad option”). To still produce `coverage/lcov.info`, the `coverage` script:
1) runs `node --test --experimental-test-coverage ...` with `NODE_V8_COVERAGE=coverage/v8`
2) runs `node src/coverage-to-lcov.ts` to write `coverage/lcov.info`

(Also confirmed `npm run coverage` succeeds and `coverage/lcov.info` is created.)
