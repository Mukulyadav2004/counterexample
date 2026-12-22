import { readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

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

function listTargets(): void {
  const dir = join(ROOT, "targets");
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => existsSync(join(dir, name, "counterexample.config.json")))
    .sort();
  for (const name of names) console.log(name);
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
