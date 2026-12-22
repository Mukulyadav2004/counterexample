import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadTarget } from "../src/config.ts";
import { runDoctor } from "../src/doctor.ts";

const config = loadTarget("omega");
const token = "doctor-test-token-do-not-print";
const fake = `#!/bin/sh
printf '%s %s\n' "\$\{0##*/}" "$*" >> "$DOCTOR_CALLS"
printf 'ignored diagnostic %s\n' "$DOCTOR_SECRET" >&2
case "\$\{0##*/}:$*" in
  'git:--version'|'gh:--version'|'tirion:--version') echo 1.2.3 ;;
  'gh:auth status --hostname github.com') exit "\$\{DOCTOR_AUTH_FAIL:-0}" ;;
  'gh:api repos/'*' --jq .permissions.push --hostname github.com') echo "\$\{DOCTOR_PUSH:-true}" ;;
  'git:'*' rev-parse --show-toplevel') echo "$PWD" ;;
  'git:'*' status --porcelain=v1 --untracked-files=all --ignore-submodules=none -- packages')
    if [ "$DOCTOR_DIRTY" = "$PWD" ]; then echo '?? packages/untracked.ts'; fi ;;
  'git:'*' rev-parse --verify --end-of-options '*'^\{commit\}') echo hash ;;
  'git:'*' rev-parse HEAD') echo "\$\{DOCTOR_HEAD:-hash}" ;;
  'git:'*' remote') printf 'origin\nupstream\n' ;;
  'git:'*' remote get-url --push --all upstream') printf '%s\n' "\$\{DOCTOR_UPSTREAM:-DISABLED}" ;;
  'df:-Pk '*) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 20000000 10 %s 10%% /test\n' "\$\{DOCTOR_FREE:-10000000}" ;;
  'pmset:-g batt') printf "Now drawing from '%s'\n" "\$\{DOCTOR_POWER:-AC Power}" ;;
  *) exit 99 ;;
esac
`;

function setEnv(t: TestContext, vars: NodeJS.ProcessEnv) {
  for (const [name, value] of Object.entries(vars)) {
    const previous = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
}

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(process.cwd(), ".test-doctor-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [base, fix, home, bin, calls] = ["base", "fix", "home", "bin", "calls"].map((name) => join(root, name));
  for (const dir of [join(base, "node_modules"), join(fix, "node_modules"), join(home, "config"), bin]) {
    mkdirSync(dir, { recursive: true });
  }
  const settings = join(home, "config/user-settings.toml");
  writeFileSync(settings, "");
  for (const tool of ["git", "gh", "tirion", "df", "pmset"]) writeFileSync(join(bin, tool), fake, { mode: 0o700 });
  const env = { BASE_REPO: base, FIX_REPO: fix, FIXER_TIRION_HOME: home, PATH: bin, DOCTOR_CALLS: calls,
    TARGET: config.name, RUNS_DIR: join(root, "runs/subfolder"), DOCTOR_SECRET: token, SONAR_TOKEN: token, OLLAMA_MODEL: "test-model" };
  setEnv(t, env);
  return { base, fix, root, settings, bin, env, calls: () => readFileSync(calls, "utf8") };
}

async function services(t: TestContext, options: { valid?: unknown; browse?: boolean; models?: boolean; ollamaDown?: boolean } = {}) {
  const requests: { path: string; auth?: string }[] = [];
  const server = createServer((req, res) => {
    const path = req.url!;
    requests.push({ path, auth: req.headers.authorization });
    if (path === "/sonar/api/authentication/validate") res.end(JSON.stringify({ valid: options.valid ?? true }));
    else if (path === `/sonar/api/components/show?component=${config.sonarProjectKey}` && options.browse !== false) {
      res.end(JSON.stringify({ component: { key: config.sonarProjectKey } }));
    } else if (path === "/api/tags" && !options.ollamaDown) {
      res.end(JSON.stringify({ models: options.models === false ? [] : [{ name: "test-model:latest" }] }));
    } else { res.writeHead(403); res.end(token); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const host = `http://127.0.0.1:${address.port}`;
  setEnv(t, { SONAR_HOST_URL: `${host}/sonar` });
  return { host, requests };
}

async function doctor(options: { platform?: NodeJS.Platform; ollamaHost?: string } = {}) {
  const lines: string[] = [];
  const code = await runDoctor({ platform: "linux", ...options, print: (line) => lines.push(line) });
  const output = lines.join("\n");
  assert.ok(lines.every((line) => /^(OK|WARN|FIX) [^\r\n]+$/.test(line)), output);
  assert.ok(lines.every((line) => line.startsWith("OK ") || line.includes(" — run: ")), output);
  assert.ok(!output.includes(token));
  return { code, output };
}

test("doctor confirms checkout, fork, Sonar and local readiness", async (t) => {
  const f = fixture(t);
  const { host, requests } = await services(t);
  const { code, output } = await doctor({ ollamaHost: host, platform: "darwin" });
  assert.equal(code, 0, output);
  assert.doesNotMatch(output, /^(FIX|WARN) /m);
  for (const text of ["BASE_REPO is at the configured commit", "Fork write access confirmed", "Charger connected",
    "Sample self-test passed", "Sonar project is visible", "Ollama has OLLAMA_MODEL"]) assert.ok(output.includes(`OK ${text}`), output);
  assert.deepEqual(requests, [
    { path: "/sonar/api/authentication/validate", auth: `Bearer ${token}` },
    { path: `/sonar/api/components/show?component=${config.sonarProjectKey}`, auth: `Bearer ${token}` },
    { path: "/api/tags", auth: undefined },
  ]);
  assert.match(f.calls(), /gh api repos\/[^ ]+ --jq \.permissions\.push --hostname github\.com/);
  assert.ok(f.calls().includes(`df -Pk ${f.root}`));
  assert.ok(!f.calls().includes(token));
});

test("doctor reports actionable fixes and warnings without leaking diagnostics", async (t) => {
  const f = fixture(t);
  const { host } = await services(t, { browse: false, models: false });
  rmSync(join(f.fix, "node_modules"), { recursive: true });
  rmSync(f.settings);
  setEnv(t, { DOCTOR_DIRTY: f.fix, DOCTOR_PUSH: "false", DOCTOR_HEAD: "other", DOCTOR_FREE: "9765624",
    DOCTOR_UPSTREAM: "DISABLED\nanother-push-url", DOCTOR_POWER: "Battery Power" });
  const { code, output } = await doctor({ ollamaHost: host, platform: "darwin" });
  assert.equal(code, 1, output);
  for (const text of ["FIX_REPO resetPaths", "FIX_REPO node_modules", "BASE_REPO is not at", "FIX_REPO upstream push",
    "Fork write access not confirmed", "FIXER_TIRION_HOME needs", "Sonar project not visible", "Cannot confirm 10 GB"]) {
    assert.ok(output.includes(`FIX ${text}`), output);
  }
  assert.match(output, /stash push --include-untracked -- 'packages'/);
  assert.match(output, /config --replace-all remote\.upstream\.pushurl DISABLED/);
  assert.match(output, /^WARN Connect the charger.*pmset -g batt$/m);
  assert.match(output, /^WARN Ollama lacks OLLAMA_MODEL.*ollama pull/m);
});

test("doctor rejects invalid credentials and follows neither permission check", async (t) => {
  const f = fixture(t);
  const { host, requests } = await services(t, { valid: "true", ollamaDown: true });
  const alias = join(f.root, "alias");
  symlinkSync(f.base, alias);
  setEnv(t, { DOCTOR_AUTH_FAIL: "1", FIX_REPO: alias });
  const { code, output } = await doctor({ ollamaHost: host });
  assert.equal(code, 1, output);
  assert.match(output, /^FIX gh is not signed in.*gh auth login/m);
  assert.match(output, /^FIX SONAR_TOKEN could not be validated/m);
  assert.match(output, /^FIX BASE_REPO and FIX_REPO overlap/m);
  assert.doesNotMatch(f.calls(), /gh api|pmset/);
  assert.match(output, /^WARN Ollama did not answer.*ollama serve/m);
  assert.deepEqual(requests.map(({ path }) => path), ["/sonar/api/authentication/validate", "/api/tags"]);
});

test("doctor CLI skips fork, Sonar and agent checks for the sample, and WARN alone is nonfatal", (t) => {
  const f = fixture(t);
  const result = spawnSync(process.execPath, ["src/cli.ts", "doctor"], {
    env: { ...process.env, ...f.env, TARGET: "sample", OLLAMA_MODEL: "" }, encoding: "utf8", timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /^OK Skipped fork, Sonar and agent checks/m);
  assert.match(result.stdout, /^WARN OLLAMA_MODEL is unset/m);
  assert.doesNotMatch(result.stdout, /^FIX |SONAR_TOKEN|FIXER_TIRION_HOME|tirion --version|gh is signed in/m);
  assert.doesNotMatch(f.calls(), /gh auth|gh api|tirion|remote get-url/);
});

test("doctor exits 1 through the CLI on missing checkouts and missing tools", (t) => {
  const f = fixture(t);
  rmSync(join(f.bin, "gh"));
  const result = spawnSync(process.execPath, ["src/cli.ts", "doctor"], {
    env: { ...process.env, ...f.env, TARGET: "sample", BASE_REPO: "", FIX_REPO: "", OLLAMA_MODEL: "" },
    encoding: "utf8", timeout: 15_000,
  });
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /^FIX gh --version failed/m);
  assert.match(result.stdout, /^FIX BASE_REPO /m);
  assert.match(result.stdout, /^FIX FIX_REPO /m);
});
