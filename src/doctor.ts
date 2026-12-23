import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTarget, type TargetConfig } from "./config.ts";
import { checkCheckouts, checkUpstream, type Report } from "./doctor-checkout.ts";
import { executable } from "./executable.ts";
import { repository } from "./gate-pr.ts";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const refreshToken = "read -rs SONAR_TOKEN && export SONAR_TOKEN";
const chooseTarget = "read -r TARGET && export TARGET";
const timeoutMs = 5_000;
type Options = { print?: (line: string) => void; platform?: NodeJS.Platform; ollamaHost?: string };

function run(command: string, args: string[], timeout = timeoutMs) {
  const { SONAR_TOKEN: _token, ...env } = process.env;
  const result = spawnSync(command, args, {
    env: { ...env, GH_PROMPT_DISABLED: "1", GH_DEBUG: "", GH_NO_UPDATE_NOTIFIER: "1" },
    encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"],
  });
  return result.status === 0 && !result.error ? result.stdout.trim() : undefined;
}

function checkTool(report: Report, tool: string, fix: string) {
  const ok = run(executable(tool), ["--version"]) !== undefined;
  report(ok ? "OK" : "FIX", `${tool} --version ${ok ? "works" : "failed"}`, fix);
  return ok;
}

function checkFork(config: TargetConfig, gh: boolean, repo: string | undefined, report: Report) {
  const fork = repository(config.fork ?? ""), upstream = repository(config.upstream ?? "");
  const slug = fork && /^[\w.-]+\/[\w.-]+$/.test(fork) ? fork : undefined;
  const distinct = !!slug && !!upstream && slug !== upstream;
  report(distinct ? "OK" : "FIX", distinct ? "Fork is distinct" : "Configure a distinct GitHub fork in the target config",
    '"${EDITOR:-vi}" "targets/$TARGET/counterexample.config.json"');
  if (repo) checkUpstream(repo, report);
  if (!gh) return;
  const signedIn = run(executable("gh"), ["auth", "status", "--hostname", "github.com"]) !== undefined;
  report(signedIn ? "OK" : "FIX", `gh ${signedIn ? "is signed in" : "is not signed in"}`, "gh auth login --hostname github.com");
  if (!distinct || !signedIn) return;
  const write = run(executable("gh"), ["api", `repos/${slug}`, "--jq", ".permissions.push", "--hostname", "github.com"]) === "true";
  report(write ? "OK" : "FIX", `Fork write access ${write ? "confirmed" : "not confirmed (use an account with Write access)"}`,
    "gh auth refresh --hostname github.com -s repo");
}

function checkAgent(report: Report) {
  checkTool(report, "tirion", 'curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh -s -- --no-app');
  const home = process.env.FIXER_TIRION_HOME;
  let found = false;
  try { found = !!home && statSync(join(home, "config/user-settings.toml"), { throwIfNoEntry: false })?.isFile() === true; }
  catch { /* An unreadable path is not a settings file. */ }
  const setHome = 'export FIXER_TIRION_HOME="$HOME/.tirion-fixer"';
  report(found ? "OK" : "FIX", `FIXER_TIRION_HOME ${found ? "has user settings" : "needs user settings"}`,
    `${home ? "" : `${setHome} && `}TIRION_HOME="$FIXER_TIRION_HOME" tirion config init --user`);
}

async function json<T>(url: URL, headers?: HeadersInit): Promise<T | undefined> {
  try {
    const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) return await response.json() as T;
    await response.body?.cancel();
  } catch { /* Do not expose request, response or credential details. */ }
}

function sonarHost() {
  try {
    const host = new URL(process.env.SONAR_HOST_URL || "https://sonarcloud.io");
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(host.hostname);
    if (host.protocol !== "https:" && !(local && host.protocol === "http:")) return;
    if (host.username || host.password || host.search || host.hash) return;
    if (process.env.SONAR_TOKEN && host.href.includes(process.env.SONAR_TOKEN)) return;
    if (!host.pathname.endsWith("/")) host.pathname += "/";
    return host;
  } catch { return undefined; }
}

async function checkSonar(config: TargetConfig, report: Report) {
  const host = sonarHost(), token = process.env.SONAR_TOKEN;
  if (!host) report("FIX", "SONAR_HOST_URL must be HTTPS or loopback HTTP without credentials", "unset SONAR_HOST_URL");
  const headers = { Authorization: `Bearer ${token}` };
  const auth = host && token?.trim() && await json<{ valid?: boolean }>(new URL("api/authentication/validate", host), headers);
  const valid = !!auth && auth.valid === true;
  report(valid ? "OK" : "FIX", `SONAR_TOKEN ${valid ? "is valid" : "could not be validated"}`, refreshToken);
  if (!valid || !host) return;
  const key = config.sonarProjectKey;
  if (!key || key.includes(token!)) {
    report("FIX", "Configure the Sonar project key in the target config", '"${EDITOR:-vi}" "targets/$TARGET/counterexample.config.json"');
    return;
  }
  const url = new URL("api/components/show", host);
  url.searchParams.set("component", key);
  const project = await json<{ component?: { key?: string } }>(url, headers);
  const visible = project?.component?.key === key;
  report(visible ? "OK" : "FIX", `Sonar project ${visible ? "is visible" : "not visible (enter a token from an account with Browse access)"}`,
    refreshToken);
}

async function checkOllama(report: Report, host: string) {
  const model = process.env.OLLAMA_MODEL?.trim();
  if (!model) {
    report("WARN", "OLLAMA_MODEL is unset; the crew will use its fallback (enter an installed model name)",
      "ollama list && read -r OLLAMA_MODEL && export OLLAMA_MODEL");
    return;
  }
  const tags = await json<{ models?: { name?: string; model?: string }[] }>(new URL("/api/tags", host));
  if (!Array.isArray(tags?.models)) {
    report("WARN", "Ollama did not answer with a model list; the crew will use its fallback", "ollama serve");
    return;
  }
  const canonical = model.split("/").at(-1)?.includes(":") ? model : `${model}:latest`;
  const present = tags.models.some((entry) => [entry?.name, entry?.model].some((name) => name === model || name === canonical));
  report(present ? "OK" : "WARN", present ? "Ollama has OLLAMA_MODEL" : "Ollama lacks OLLAMA_MODEL; the crew will use its fallback",
    'ollama pull "$OLLAMA_MODEL"');
}

function diskPath() {
  let path = resolve(process.env.RUNS_DIR || "runs");
  while (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) path = dirname(path);
  return path;
}

function checkDisk(report: Report) {
  let enough = false;
  try {
    const output = run("df", ["-Pk", diskPath()]);
    const blocks = output?.split("\n").at(-1)?.match(/\s\d+\s+\d+\s+(\d+)\s+\d+%\s/);
    enough = !!blocks && Number(blocks[1]) >= Math.ceil(10_000_000_000 / 1024);
  } catch { /* An unreadable filesystem is not ready. */ }
  report(enough ? "OK" : "FIX", enough ? "At least 10 GB free on the run filesystem" :
    "Cannot confirm 10 GB free; free space or enter a RUNS_DIR on a larger volume", "df -h && read -r RUNS_DIR && export RUNS_DIR");
}

function checkCharger(report: Report) {
  const power = run("pmset", ["-g", "batt"]);
  const plugged = /^Now drawing from 'AC Power'/m.test(power ?? "");
  report(plugged ? "OK" : "WARN", plugged ? "Charger connected" : "Connect the charger; AC power not detected", "pmset -g batt");
}

function reporter(print: (line: string) => void) {
  const secrets = Object.entries(process.env).filter(([key, value]) => value && /(?:TOKEN|API_KEY|PASSWORD)$/.test(key))
    .map(([, value]) => value!).sort((a, b) => b.length - a.length);
  let failed = false;
  const report: Report = (status, check, command) => {
    failed ||= status === "FIX";
    let line = `${check}${status !== "OK" && command ? ` — run: ${command}` : ""}`;
    for (const secret of secrets) line = line.replaceAll(secret, "[redacted]");
    print(`${status} ${line.replace(/[\r\n\u2028\u2029]/g, " ")}`);
  };
  return { report, exitCode: () => failed ? 1 : 0 };
}

function target(report: Report) {
  try {
    const name = process.env.TARGET;
    if (name && /^[\w-]+$/.test(name)) return loadTarget(name);
  } catch { /* Do not include raw config or environment data in output. */ }
  report("FIX", "TARGET does not name a readable target config (enter a name from targets/)", `ls targets && ${chooseTarget}`);
}

export async function runDoctor({ print = console.log, platform = process.platform,
  ollamaHost = "http://localhost:11434" }: Options = {}): Promise<number> {
  const { report, exitCode } = reporter(print);
  const [major, minor] = process.versions.node.split(".").map(Number);
  const nodeOk = major === 22 && minor >= 18;
  report(nodeOk ? "OK" : "FIX", `Node 22.18+ ${nodeOk ? "is active" : "is required (major 22)"}`, "nvm install 22 && nvm use 22");
  const install = platform === "darwin" ? "brew install" : "sudo apt-get install";
  checkTool(report, "git", `${install} git`);
  const gh = checkTool(report, "gh", `${install} gh`);
  const config = target(report);
  const fix = config && checkCheckouts(config, report);
  if (config?.fork) {
    checkFork(config, gh, fix, report);
    checkAgent(report);
    await checkSonar(config, report);
  } else if (config) {
    report("OK", "Skipped fork, Sonar and agent checks (target has no fork)");
  }
  const selftest = run(process.execPath, [cli, "selftest", "--sample-only"], 30_000) !== undefined;
  report(selftest ? "OK" : "FIX", `Sample self-test ${selftest ? "passed" : "failed"}`, "npm run selftest -- --sample-only");
  checkDisk(report);
  if (platform === "darwin") checkCharger(report);
  await checkOllama(report, ollamaHost);
  return exitCode();
}
