import { mkdirSync, renameSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { env, loadTarget, targetRepoDir, type TargetConfig } from "./config.ts";
import { publishFile } from "./durable-file.ts";
import { listTargets } from "./manifest.ts";
import { bulletList, cell, code, number, plain } from "./report-view.ts";
import { startWorker, type EncodedValue, type WorkerResult } from "./run-worker.ts";
import { createTestTexts } from "./test-texts.ts";
import { isPrivate } from "./verify-source.ts";

const callLimitMs = 20_000; // the first call also loads the module
const functionBudgetMs = 200;
const confirmations = 3;
type Shape = string | Shape[] | { [key: string]: Shape };
export type LineFinding = { file: string; function: string; input: string; want: EncodedValue; got: EncodedValue };
type Worker = ReturnType<typeof startWorker>;
type Subject = { file: string; fn: string; texts: string[] };
type Answer = { value: EncodedValue; shape: Shape };

// What an answer holds, without its texts and numbers: those may change with the line endings, a missing part may not.
export function shapeOf(value: EncodedValue): Shape {
  if (typeof value === "string") return value.trim() ? "text" : "nothing";
  if (value === null) return "nothing";
  if (typeof value !== "object") return typeof value === "boolean" ? String(value) : typeof value;
  if (Array.isArray(value)) return value.map(shapeOf);
  if (value.type === "undefined") return "nothing";
  if (value.type === "map") return value.entries.map(([, item]) => shapeOf(item));
  if (value.type === "set") return value.values.map(shapeOf);
  if (value.type !== "object") return value.type;
  if (value.entries.length && value.entries.every(([key], i) => key === String(i))) return "bytes";
  return Object.fromEntries(value.entries.map(([key, item]) => [key, shapeOf(item)]).filter(([, shape]) => shape !== "nothing"));
}

function answer(reply: WorkerResult): Answer | undefined {
  if (reply.status !== "PROCEED") return;
  if ("value" in reply) return { value: reply.value, shape: shapeOf(reply.value) };
  if ("error" in reply) return { value: reply.error, shape: "error" };
}

async function compare(worker: Worker, { file, fn }: Subject, input: string) {
  const run = async (text: string) => answer(await worker.run({ file, fn, input: text }, { timeoutMs: callLimitMs }));
  const want = await run(input);
  // A function that returns the text itself, or rejects it, says nothing about line endings.
  if (!want || want.shape === "error" || want.shape === "text") return;
  const got = await run(input.replaceAll("\n", "\r\n"));
  return got && { want, got, same: equal(want.shape, got.shape) };
}

async function confirmed(repoDir: string, config: TargetConfig, subject: Subject, input: string) {
  for (let i = 0; i < confirmations; i++) {
    const worker = startWorker(repoDir, config);
    try { if ((await compare(worker, subject, input))?.same !== false) return false; }
    finally { worker.close(); }
  }
  return true;
}

async function checkFunction(repoDir: string, config: TargetConfig, worker: Worker, subject: Subject) {
  const deadline = Date.now() + functionBudgetMs;
  let checked = false;
  for (const input of subject.texts) {
    if (Date.now() > deadline) break;
    const result = await compare(worker, subject, input);
    if (!result) continue;
    checked = true;
    if (result.same || !await confirmed(repoDir, config, subject, input)) continue;
    return { checked, finding: { file: subject.file, function: subject.fn, input, want: result.want.value, got: result.got.value } };
  }
  return { checked };
}

export async function checkLineEndings(repoDir: string, config: TargetConfig) {
  const textsFor = createTestTexts(repoDir);
  const targets = listTargets(repoDir, config);
  const findings: LineFinding[] = [];
  let checked = 0, unknown = 0, privateCount = 0;
  const worker = startWorker(repoDir, config);
  try {
    for (const { file, fn } of targets) {
      const texts = textsFor(file, fn);
      if (!texts.length) continue;
      const result = await checkFunction(repoDir, config, worker, { file: relative(repoDir, file), fn, texts });
      if (result.checked) checked++;
      else unknown++;
      if (!result.finding) continue;
      if (isPrivate(result.finding.file, fn)) privateCount++;
      else findings.push(result.finding);
    }
  } finally { worker.close(); }
  return { functions: targets.length, checked, unknown, privateCount, findings };
}

type Result = Awaited<ReturnType<typeof checkLineEndings>>;

export function renderLineEndings({ functions, checked, unknown, privateCount, findings }: Result) {
  const lines = findings.map((f) => `${cell(f.function)} in ${cell(f.file)}\n  - Input: ${code(f.input)}\n  - With \\n: ${
    code(plain(f.want))}\n  - With \\r\\n: ${code(plain(f.got))}`);
  return ["# Line endings", `**${number(findings.length)} functions lose part of their answer when the same text has Windows line endings.**`,
    `Checked ${number(checked)} of ${number(functions)} functions, with the texts of the project's own tests. For ${number(unknown)} more there were texts, but no answer to compare. ${number(privateCount)} findings are in sensitive code and not shown.`,
    "This rule reports only. A function may refuse `\\r` on purpose, so a human decides, and the crew fixes nothing here.",
    `## To read\n\n${bulletList(lines)}`, ""].join("\n\n");
}

export async function lineEndingsCommand(dir: string) {
  const config = loadTarget(env("TARGET"));
  const result = await checkLineEndings(targetRepoDir(config.name), config);
  mkdirSync(dir, { recursive: true });
  const write = (name: string, text: string) => publishFile(dir, text, (temp) => renameSync(temp, join(dir, name)));
  write("line-endings.json", `${JSON.stringify(result, null, 2)}\n`);
  write("LINE-ENDINGS.md", renderLineEndings(result));
  const names = result.findings.map((f) => f.function).join(", ") || "none";
  console.log(`Checked ${result.checked} of ${result.functions} functions, unknown ${result.unknown}, private ${result.privateCount}. Findings: ${names}`);
}
