// Rule 1, "text in front": if 1, 3 and 7 pieces of junk in front of a payload give the same answer,
// then 64 or 1,024 pieces must give it too.
//   node sweep.mjs /path/to/project
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { expand, loadTarget } from "./config.mjs";
import { cutNetwork, readLines, spawnSandboxed, targetFromArgv } from "./sandbox.mjs";

const PAYLOADS = ['{"verdict":"ok"}', "answer: 42", '```json\n{"a":1}\n```', "<b>x</b>", "2024-01-02", "https://a.b/c"];
const CARRIES = /verdict|42|\\?"a\\?":1|\bx\b|2024|a\.b/;
const JUNK = ["[1] ", "a b\n", "{x} ", "( ", '"q" ', "# h\n"];
const LADDER = [8, 15, 16, 31, 32, 63, 64, 65, 127, 128, 129, 255, 256, 257, 1023, 1024, 1025];
const SIGNATURE = /^export function (\w+)\s*(?:<[^>]*>)?\(\s*\w+\s*:\s*string\s*(?:,\s*\w+\s*(?:\?\s*:|:[^=,()]*=)[^)]*)?\)\s*:/gm;
const LIMIT = /^(?:export )?const [A-Z][A-Z0-9_]*\s*=\s*([0-9][0-9_]*)\s*;/gm;

export function listTargets(root) {
  const targets = [];
  for (const source of expand(root, loadTarget(root).sources)) {
    const files = readdirSync(source, { recursive: true });
    for (const name of files.map(String).sort()) {
      if (!name.endsWith(".ts") || /\.(test|fixture|d)\./.test(name)) continue;
      const file = join(source, name);
      const text = readFileSync(file, "utf8");
      const limits = [...text.matchAll(LIMIT)].map((m) => Number(m[1].replaceAll("_", ""))).filter((n) => n > 3 && n <= 5000);
      // useX is a React hook: it only works inside a component.
      for (const m of text.matchAll(SIGNATURE)) if (!/^use[A-Z]/.test(m[1])) targets.push({ file, fn: m[1], limits: [...new Set(limits)].slice(0, 4) });
    }
  }
  return targets;
}

const show = (value) => { try { return JSON.stringify(value)?.slice(0, 90) ?? String(value); } catch { return typeof value; } };
function call(fn, input) {
  try {
    const value = fn(input);
    if (typeof value?.then === "function") { value.catch?.(() => {}); return { skip: true }; }
    return { value };
  } catch (error) { return { threw: error?.constructor?.name ?? "error" }; }
}

/** The first count at which the answer changes, or undefined. */
export function checkFrontText(fn, limits, budgetMs = 4000) {
  const counts = [...new Set([...LADDER, ...limits.flatMap((n) => [n - 1, n, n + 1])])].filter((n) => n > 7).sort((a, b) => a - b);
  const started = performance.now();
  let applied = false;
  for (const payload of PAYLOADS) for (const junk of JUNK) {
    if (performance.now() - started > budgetMs) return { applied };
    const at = (count) => call(fn, junk.repeat(count) + payload);
    const same = (result, value) => "value" in result && isDeepStrictEqual(result.value, value);
    const one = at(1);
    if (!("value" in one) || !CARRIES.test(show(one.value)) || !same(at(3), one.value) || !same(at(7), one.value)) continue;
    applied = true;
    for (const count of counts) {
      const result = at(count);
      if (!same(result, one.value)) return { applied, count, junk, payload, want: show(one.value), got: result.threw ?? show(result.value) };
    }
  }
  return { applied };
}

async function child() {
  cutNetwork();
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  let current, module;
  for await (const line of readLines(process.stdin)) {
    const target = JSON.parse(line);
    if (target.file !== current) { current = target.file; module = await import(pathToFileURL(current).href).catch(() => undefined); }
    const fn = module?.[target.fn];
    send(typeof fn === "function" ? { ran: true, ...checkFrontText(fn, target.limits) } : { ran: false });
  }
  process.exit(0);
}

async function main() {
  const root = targetFromArgv(), targets = listTargets(root), started = Date.now();
  let worker, lines, ran = 0, applied = 0, unknown = 0;
  const start = () => { worker = spawnSandboxed("sweep.mjs", root); worker.stdin.on("error", () => {}); lines = readLines(worker.stdout)[Symbol.asyncIterator](); };
  start();
  for (const target of targets) {
    worker.stdin.write(`${JSON.stringify(target)}\n`);
    let timer;
    const answer = await Promise.race([lines.next(), new Promise((done) => { timer = setTimeout(done, 20_000, undefined); })]);
    clearTimeout(timer);
    if (!answer || answer.done) { unknown += 1; worker.kill("SIGKILL"); start(); continue; } // hung or died: not tested, never "clean"
    const result = JSON.parse(answer.value);
    if (!result.ran) { unknown += 1; continue; }
    ran += 1;
    if (result.applied) applied += 1;
    if (result.count) console.log(`SUSPECT ${target.fn} (${relative(root, target.file)})\n  ${result.count} x ${JSON.stringify(result.junk)} + ${JSON.stringify(result.payload)}\n  want ${result.want}\n  got  ${result.got}`);
  }
  worker.kill();
  if (targets.length === 0) { console.log("No functions found. Check \"sources\" in the target config."); process.exitCode = 1; }
  console.log(`\n${targets.length} functions found, ${ran} ran, ${unknown} not tested, rule applied to ${applied}, ${((Date.now() - started) / 1000).toFixed(0)} s`);
}

if (process.env.CX_CHILD) await child(); else await main();
