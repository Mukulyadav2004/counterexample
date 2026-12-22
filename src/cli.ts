import { readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const COMMANDS = [
  "targets",
  "typecheck",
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

function listTargets(): void {
  const dir = join(ROOT, "targets");
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => existsSync(join(dir, name, "counterexample.config.json")))
    .sort();
  for (const name of names) console.log(name);
}

function typecheck(): void {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const tscPath = join(HERE, "..", "node_modules", "typescript", "bin", "tsc");
  const result = spawnSync(process.execPath, [tscPath, "-p", "tsconfig.json"], {
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}

function notBuiltYet(): void {
  console.log("not built yet");
  process.exit(2);
}

function main(): void {
  const cmd = process.argv[2];
  if (!cmd || !COMMANDS.includes(cmd as Command)) {
    printCommands();
    process.exit(2);
  }

  switch (cmd) {
    case "typecheck":
      typecheck();
      return;
    case "targets":
      listTargets();
      return;

    case "selftest":
    case "doctor":
    case "night":
    case "resume":
    case "report":
      notBuiltYet();
      return;
  }
}

main();
