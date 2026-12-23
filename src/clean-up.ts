import { mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { targetRepoDir, type TargetConfig } from "./config.ts";
import { readJson } from "./crew-queue.ts";
import type { CrewStep, StepResult } from "./crew-workflow.ts";
import { publishFile } from "./durable-file.ts";
import { startWorker, type EncodedValue, type WorkerResult } from "./run-worker.ts";
import type { Candidate, SonarIssue } from "./sonar-issues.ts";
import { createTestTexts } from "./test-texts.ts";
import { fillTemplate, importFrom } from "./verify-template.ts";

export const cleanUpRule = "sonarqube";
export const roundSize = 8;
const maxTexts = 200;
const minAnswers = 5;
const maxPins = 8;
const callLimitMs = 60_000; // the first call also loads the module
const functionBudgetMs = 90_000;
const targets = fileURLToPath(new URL("../targets/", import.meta.url));
type Answer = { ok: boolean; value: EncodedValue };
export type CleanUp = { id: string; function: string; file: string; rule: typeof cleanUpRule; issues: SonarIssue[]; texts: string[] };

/** A JavaScript literal for a recorded answer, or undefined when a test cannot spell it. */
export function spell(value: EncodedValue): string | undefined {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items = value.map(spell);
    return items.includes(undefined) ? undefined : `[${items.join(", ")}]`;
  }
  if (value.type === "undefined") return "undefined";
  if (value.type !== "object") return undefined;
  const entries = value.entries.map(([key, item]) => ({ key, item: spell(item) }));
  if (entries.some(({ key, item }) => item === undefined || key === "__proto__")) return undefined;
  return `{${entries.map(({ key, item }) => `${JSON.stringify(key)}: ${item}`).join(", ")}}`;
}

function answer(reply: WorkerResult): Answer | undefined {
  if (reply.status !== "PROCEED") return;
  if ("value" in reply) return { ok: true, value: reply.value };
  if ("error" in reply) return { ok: false, value: reply.error };
}

async function answersOf(repo: string, config: TargetConfig, { file, fn }: Candidate, texts: string[], deadline: number) {
  const worker = startWorker(repo, config);
  const until = Math.min(deadline, Date.now() + functionBudgetMs);
  const answers = new Map<string, Answer>();
  try {
    for (const input of texts) {
      if (Date.now() >= until) break;
      const found = answer(await worker.run({ file, fn, input }, { timeoutMs: Math.min(callLimitMs, Math.max(1, until - Date.now())) }));
      if (!found) return; // a promise, a time-out or a value that cannot be compared
      answers.set(input, found);
    }
    return answers;
  } finally { worker.close(); }
}

function pinsOf(answers: Map<string, Answer>) {
  const seen = new Set<string>();
  const pins: { input: string; want: string }[] = [];
  for (const [input, { ok, value }] of [...answers].sort(([a], [b]) => a.length - b.length)) {
    const want = ok && input.length <= 400 ? spell(value) : undefined;
    if (want === undefined || want.length > 600 || seen.has(want)) continue;
    seen.add(want);
    pins.push({ input, want });
    if (pins.length === maxPins) break;
  }
  return pins;
}

/** The answers of today, or why the crew leaves this function alone. */
async function pinned(repo: string, config: TargetConfig, candidate: Candidate, texts: string[], deadline: number) {
  const first = await answersOf(repo, config, candidate, texts, deadline);
  if (!first) return "its answers cannot be compared";
  const distinct = new Set([...first.values()].map((item) => JSON.stringify(item))).size;
  const pins = pinsOf(first);
  if (distinct < minAnswers || pins.length < 2) return "the texts of the tests do not reach enough different answers";
  const second = await answersOf(repo, config, candidate, texts, deadline);
  if (JSON.stringify([...first]) !== JSON.stringify([...second ?? []])) return "it does not answer the same twice";
  return { pins, texts: [...first.keys()] };
}

function pinnedTest(template: string, repo: string, dir: string, id: string, { file, fn }: Candidate, pins: { input: string; want: string }[]) {
  const cases = pins.map(({ input, want }) => `    [${JSON.stringify(input)}, ${want}],`);
  return fillTemplate(template, {
    imports: `import * as subject from ${importFrom(dir, resolve(repo, file))};`,
    title: JSON.stringify(`${id}: ${fn} answers as before`),
    body: ["  const cases = [", ...cases, "  ];",
      `  for (const [input, want] of cases) assert.deepStrictEqual(subject[${JSON.stringify(fn)}](input), want);`].join("\n"),
  });
}

function known(dir: string) {
  const records = readdirSync(dir).filter((name) => /^C-\d{3,}\.json$/.test(name)).map((name) => readJson<CleanUp>(join(dir, name))!);
  return { last: Math.max(0, ...records.map(({ id }) => Number(id.slice(2)))),
    tried: new Set(records.map((record) => `${record.file}#${record.function}`)) };
}

// One of each kind of issue in turn, the cheap ones first, so that a night does not spend itself on one rule.
export function mixed(candidates: Candidate[]): Candidate[] {
  const cost = ({ issues }: Candidate) => issues.reduce((sum, issue) => sum + issue.minutes, 0);
  const groups = new Map<string, Candidate[]>();
  for (const candidate of [...candidates].sort((a, b) => cost(a) - cost(b) || a.file.localeCompare(b.file, "en") || a.fn.localeCompare(b.fn, "en"))) {
    const rule = candidate.issues[0].rule;
    groups.set(rule, [...groups.get(rule) ?? [], candidate]);
  }
  const order: Candidate[] = [];
  for (let i = 0; order.length < candidates.length; i++) for (const group of groups.values()) if (group[i]) order.push(group[i]);
  return order;
}

export function createPickStep(config: TargetConfig): CrewStep {
  return async (input, { dir, deadline, job }): Promise<StepResult> => {
    if (input.verdict !== "PROCEED") return input;
    const { candidates: listed, ...counts } = input;
    if (job.payload?.last === true) return { ...counts, verdict: "PROCEED", picked: [], leftAlone: {} };
    const repo = targetRepoDir(config.name);
    const folder = join(dir, "findings");
    const template = readFileSync(resolve(targets, config.name, config.testTemplate), "utf8");
    const textsFor = createTestTexts(repo, 1);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const { last, tried } = known(folder);
    const candidates = mixed((Array.isArray(listed) ? listed as unknown as Candidate[] : []).filter(({ file, fn }) => !tried.has(`${file}#${fn}`)));
    const picked: string[] = [];
    const leftAlone: Record<string, number> = {};
    for (const candidate of candidates) {
      if (picked.length === roundSize || Date.now() >= deadline) break;
      const found = await pinned(repo, config, candidate, textsFor(join(repo, candidate.file), candidate.fn).slice(0, maxTexts), deadline);
      if (typeof found === "string") { leftAlone[found] = (leftAlone[found] ?? 0) + 1; continue; }
      const id = `C-${String(last + picked.length + 1).padStart(3, "0")}`;
      const record: CleanUp = { id, function: candidate.fn, file: candidate.file, rule: cleanUpRule, issues: candidate.issues, texts: found.texts };
      const test = pinnedTest(template, repo, folder, id, candidate, found.pins);
      // Publish the test first. The JSON is the commit marker; an orphan test can be replaced on retry.
      publishFile(folder, test, (temp) => renameSync(temp, join(folder, `${id}.test.ts`)));
      publishFile(folder, `${JSON.stringify(record, null, 2)}\n`, (temp) => renameSync(temp, join(folder, `${id}.json`)));
      picked.push(id);
    }
    return { ...counts, verdict: "PROCEED", picked, leftAlone };
  };
}
