// Runs one of our scripts as a child that cannot write files, delete files, start commands or use the network.
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { HERE } from "./config.mjs";

/** Omega and many other projects use parameter properties. Node 22 and 24 can load them with a flag that Node 26 removed. */
function checkNode() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  const tooOld = major < 22 || (major === 22 && minor < 18);
  if (!tooOld && process.allowedNodeEnvironmentFlags.has("--experimental-transform-types")) return;
  console.error(`This needs Node 22 (22.18 or later). You are on ${process.version}.\nOn a Mac: brew install node@22 && export PATH="$(brew --prefix node@22)/bin:$PATH"`);
  process.exit(3);
}

export function targetFromArgv() {
  checkNode();
  const given = process.argv[2];
  const root = given && existsSync(given) ? realpathSync(given) : undefined;
  if (!root) {
    console.error(`Usage: node ${process.argv[1]} /path/to/project`);
    process.exit(2);
  }
  return root;
}

export function spawnSandboxed(script, root, args = []) {
  return spawn(process.execPath, [
    "--permission", `--allow-fs-read=${HERE}`, `--allow-fs-read=${root}`,
    "--no-warnings", "--experimental-transform-types", "--stack-size=900",
    "--import", join(HERE, "hook.mjs"), join(HERE, script), root, ...args.map(String)
  ], {
    cwd: HERE,
    stdio: ["pipe", "pipe", process.env.CX_DEBUG ? "inherit" : "ignore"],
    // An empty environment with a fake HOME: some functions write to the home folder when they are called.
    env: { PATH: process.env.PATH, HOME: join(HERE, "fake-home"), TARGET_ROOT: root, CX_CHILD: "1" }
  });
}

export const readLines = (stream) => createInterface({ input: stream });

/** Node's --permission does not cover the network, so it is cut here, before any target code loads. */
export function cutNetwork() {
  const refuse = () => { throw new Error("network is off in the fuzzer"); };
  net.Socket.prototype.connect = refuse;
  globalThis.fetch = refuse;
}
