import { existsSync, statSync } from "node:fs";
import { join, dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { env, loadTarget } from "./config.ts";
import { listTargets } from "./manifest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const COMMANDS = [
  "targets",
  "selftest",
  "doctor",
  "night",
  "resume",
  "report",
] as const;

type Command = (typeof COMMANDS)[number];

function printCommands(): void {
  console.log(COMMANDS.join("\n"));
}

function printTargets(): void {
  const config = loadTarget(env("TARGET"));
  const bundledRepo = join(ROOT, "targets", config.name, "repo");
  const repoDir = resolve(existsSync(bundledRepo) ? bundledRepo : env("BASE_REPO"));
  if (!statSync(repoDir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Not a repository directory: ${repoDir}`);
  for (const { file, fn, limits } of listTargets(repoDir, config)) {
    console.log(`${fn} ${relative(repoDir, file)} limits=${limits.join(",")}`);
  }
}

function notBuiltYet(): void {
  console.log("not built yet");
  process.exit(2);
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (!cmd || !COMMANDS.includes(cmd as Command)) {
    printCommands();
    process.exit(2);
  }

  switch (cmd) {
    case "targets":
      printTargets();
      return;

    case "selftest":
      await (await import("./selftest.ts")).selftestCommand(process.argv.slice(3));
      return;

    case "doctor":
    case "night":
    case "resume":
    case "report":
      notBuiltYet();
      return;
  }
}

await main();
