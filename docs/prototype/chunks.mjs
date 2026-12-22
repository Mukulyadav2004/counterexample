// Rule 2, "chunks": a stream parser must give the same events for one whole chunk, for every two-part split,
// and for one character (or byte) at a time.
//   node chunks.mjs /path/to/project
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { existsSync } from "node:fs";
import { loadTarget } from "./config.mjs";
import { cutNetwork, spawnSandboxed, targetFromArgv } from "./sandbox.mjs";

function* splits(input) {
  for (let i = 1; i < input.length; i += 1) yield [input.slice(0, i), input.slice(i)];
  yield Array.from({ length: input.length }, (_, i) => input.slice(i, i + 1));
}
const text = (part) => JSON.stringify(typeof part === "string" ? part : Buffer.from(part).toString("latin1"));
const attempt = async (run) => { try { return await run(); } catch (error) { return `threw ${error?.message ?? error}`; } };

async function child() {
  const { ADAPTERS } = await import(pathToFileURL(loadTarget(process.argv[2]).adapters).href);
  cutNetwork();
  let failed = 0;
  for (const { name, file, inputs, run } of ADAPTERS) {
    const module = await import(pathToFileURL(join(process.argv[2], file)).href).catch((error) => ({ error }));
    if (module.error) { console.log(`NOT TESTED ${name}: ${String(module.error.message).split("\n")[0]}`); continue; }
    for (const [label, input] of inputs) {
      const whole = await attempt(() => run(module, [input]));
      if (typeof whole === "string") { console.log(`NOT TESTED ${name} (${label}): ${whole}`); continue; }
      let total = 0, wrong = 0, first;
      for (const parts of splits(input)) {
        total += 1;
        const got = await attempt(() => run(module, parts));
        if (!isDeepStrictEqual(got, whole)) { wrong += 1; first ??= { parts, got }; }
      }
      console.log(`${wrong ? "SUSPECT" : "ok     "} ${name} (${label}): ${wrong} of ${total} splits wrong`);
      if (!first) continue;
      failed += 1;
      console.log(`  cut  ...${text(first.parts[0].slice(-24))} | ${text(first.parts[1].slice(0, 24))}...\n  want ${JSON.stringify(whole).slice(0, 120)}\n  got  ${JSON.stringify(first.got).slice(0, 120)}`);
    }
  }
  console.log(`\n${ADAPTERS.length} parsers, ${failed} suspect`);
  process.exit(0);
}

function main() {
  const root = targetFromArgv(), target = loadTarget(root);
  if (!target.adapters || !existsSync(target.adapters)) {
    console.error(`No parser adapters for "${target.name}". Copy targets/sample, set packageName, and describe its parsers in adapters.mjs.`);
    process.exit(2);
  }
  spawnSandboxed("chunks.mjs", root).stdout.pipe(process.stdout);
}

if (process.env.CX_CHILD) await child(); else main();
