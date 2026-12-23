import { relative } from "node:path";
import { env, loadTarget, targetRepoDir } from "./config.ts";
import { listTargets } from "./manifest.ts";
import { verifyLog } from "./log.ts";

const COMMANDS = [
  "targets",
  "selftest",
  "doctor",
  "night",
  "resume",
  "report",
  "story",
  "verify-log",
  "line-endings",
] as const;

type Command = (typeof COMMANDS)[number];

function printCommands(): void {
  console.log(COMMANDS.join("\n"));
}

function printTargets(): void {
  const config = loadTarget(env("TARGET"));
  const repoDir = targetRepoDir(config.name);
  for (const { file, fn, limits } of listTargets(repoDir, config)) {
    console.log(`${fn} ${relative(repoDir, file)} limits=${limits.join(",")}`);
  }
}

function verifyLogCommand(args: string[]): void {
  if (args.length !== 1) {
    console.error("Usage: verify-log <path>");
    process.exitCode = 2;
    return;
  }
  try {
    const result = verifyLog(args[0]);
    if (result.ok) {
      console.log(`OK: ${result.count} log entries`);
    } else {
      console.error(`Invalid log at line ${result.line}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Cannot verify log: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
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

    case "verify-log":
      verifyLogCommand(process.argv.slice(3));
      return;

    case "report": {
      const [dir, extra] = process.argv.slice(3);
      if (!dir || extra) { console.error("Usage: report <run-folder>"); process.exitCode = 2; return; }
      await (await import("./report.ts")).writeReport(dir);
      return;
    }

    case "story": {
      const [dir, extra] = process.argv.slice(3);
      if (!dir || extra) { console.error("Usage: story <run-folder>"); process.exitCode = 2; return; }
      (await import("./story.ts")).writeStory(dir);
      return;
    }

    case "line-endings": {
      const [dir, extra] = process.argv.slice(3);
      if (!dir || extra) { console.error("Usage: line-endings <folder>"); process.exitCode = 2; return; }
      await (await import("./line-endings.ts")).lineEndingsCommand(dir);
      return;
    }

    case "night":
    case "resume":
      process.exitCode = await (await import("./night.ts")).runNight({ resumeOnly: cmd === "resume" });
      return;

    case "doctor":
      process.exitCode = await (await import("./doctor.ts")).runDoctor();
      return;
  }
}

await main();
