import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { StepName } from "./crew-workflow.ts";
import { publishFile } from "./durable-file.ts";
import { readLog, type LogEntry } from "./log.ts";
import { refusalText } from "./report-clean-up.ts";
import { cell, duration, fields, number, plural, type Fields } from "./report-view.ts";
import { roles } from "./roles.ts";

type Row = { at: string; job: string; step: StepName; said?: string; until?: string };
type End = { at: string; text: string };
type Chapter = { id: string; title: string; about: string; at: string; rows: Row[]; ends: End[] };

const does: Partial<Record<StepName, string>> = {
  fix: "lets Tirion change the one file it may change", prove: "compares the old and the new function", open_pr: "opens a pull request in the fork",
  gate: "has SonarQube read the pull request", merge: "merges it into fork main",
};
const passedThroughMs = 100;
const agentMs = 2_000;
const clock = (at: string) => at.slice(11, 19);
const link = (url: unknown) => typeof url === "string" && /^https:\/\/[\w./-]+$/.test(url) ? `<${url}>` : "link not recorded";
const between = (from: string, to: string) => Date.parse(to) - Date.parse(from);
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

const endings: Record<string, (data: Fields) => string> = {
  "fix-merged": ({ url }) => `**Merged**, ${link(url)}`,
  "fix-rejected": ({ counterexample }) => `**Sent back**: ${refusalText(counterexample)}`,
  "fix-unclear": ({ reason }) => `No verdict, so it is tried again: ${cell(reason)}`,
  closed: () => "**Closed**: an earlier fix already covers it",
  "needs-human": ({ reason }) => `**Left to a human**: ${cell(reason)}`,
};

function chapterOf({ type, at, data }: LogEntry): Chapter | undefined {
  const { findingId, function: name, file, rule, issues } = fields(data);
  if ((type !== "finding" && type !== "clean-up") || typeof findingId !== "string") return;
  const about = type === "finding" ? `The Verifier confirmed a wrong answer in ${cell(file)} (rule: ${cell(rule)}) and hands it to the Fixer.`
    : `The Inspector picked ${plural(Number(issues), "SonarQube issue")} in ${cell(file)} and hands the function to the Fixer.`;
  return { id: findingId, title: `${cell(findingId)}: ${cell(name)}`, about, at, rows: [], ends: [] };
}

function addStep(chapter: Chapter, entry: LogEntry, job: string) {
  const { step } = fields(entry.data);
  const name = typeof step === "string" ? step : entry.text;
  const last = chapter.rows.at(-1);
  if (entry.type === "said") {
    if (last?.job === job && last.step === name) last.said = entry.text.slice(entry.text.indexOf(": ") + 2);
    return;
  }
  if (last && !last.until) last.until = entry.at;
  if (Object.hasOwn(roles, name)) chapter.rows.push({ at: entry.at, job, step: name as StepName });
}

export function chaptersIn(log: LogEntry[]): Chapter[] {
  const chapters = new Map<string, Chapter>();
  for (const entry of log) {
    const opened = chapterOf(entry);
    if (opened && !chapters.has(opened.id)) chapters.set(opened.id, opened);
    const { findingId, jobId } = fields(entry.data);
    const job = /^fix-([FC]-\d{3,})-/.exec(typeof jobId === "string" ? jobId : "");
    const chapter = chapters.get(job?.[1] ?? String(findingId));
    if (!chapter) continue;
    if (job && (entry.type === "step" || entry.type === "said")) addStep(chapter, entry, job[0]);
    const ending = endings[entry.type];
    if (!ending) continue;
    const last = chapter.rows.at(-1);
    if (last && !last.until) last.until = entry.at;
    // A finding that is already merged can be closed once more by the next fix. That is no news.
    if (entry.type !== "closed" || !chapter.ends.some(({ text }) => text.startsWith("**Merged**"))) {
      chapter.ends.push({ at: entry.at, text: ending(fields(entry.data)) });
    }
  }
  return [...chapters.values()];
}

function whatIn({ step, at, until }: Row) {
  // Without a call of the agent the Fixer only looked whether the bug is still there.
  if (step === "fix" && until && between(at, until) < agentMs) return "looks whether an earlier fix already covers it";
  return does[step] ?? step;
}

function rowsOf({ rows, ends }: Chapter) {
  let before = "";
  // In older logs a refused job still ran through its later steps, each within a few milliseconds.
  const worked = rows.filter(({ at, until, said }) => said || !until || between(at, until) >= passedThroughMs).map((row) => {
    const who = capital(roles[row.step]);
    const time = row.until ? ` (${duration(between(row.at, row.until))})` : "";
    const line = `| ${clock(row.at)} | ${who === before ? "" : who} | ${row.said ? cell(row.said) : whatIn(row)}${time} |`;
    before = who;
    return { at: row.at, line };
  });
  const ended = ends.map(({ at, text }) => ({ at, line: `| ${clock(at)} | | ${text} |` }));
  return [...worked, ...ended].sort((a, b) => a.at.localeCompare(b.at, "en")).map(({ line }) => line);
}

export function renderStory(log: LogEntry[]): string {
  const start = fields(log.find(({ type }) => type === "start")?.data);
  const chapters = chaptersIn(log);
  const jobs = new Set(log.filter(({ type }) => type === "step").map(({ data }) => String(fields(data).jobId))).size;
  const merged = chapters.filter(({ ends }) => ends.some(({ text }) => text.startsWith("**Merged**"))).length;
  const lasted = log.length ? duration(between(log[0].at, log[log.length - 1].at)) : "no time";
  return ["# The night, step by step",
    "Made from `night.jsonl` with `npm run story -- <run-folder>`. The log itself is not changed. Times are UTC. A name on the left means that somebody else took over.",
    `${cell(start.target ?? "The project")} at ${cell(start.commit ?? "an unrecorded commit")}, ${number(Number(start.functions ?? 0))} functions. ${
      number(jobs)} jobs in ${lasted}. ${plural(chapters.length, "chapter")}, ${number(merged)} merged.`,
    ...chapters.map((chapter) => [`## ${chapter.title}`, chapter.about,
      ["| Time | Who | What |", "| --- | --- | --- |", ...rowsOf(chapter)].join("\n")].join("\n\n")), ""].join("\n\n");
}

export function writeStory(dir: string) {
  mkdirSync(dir, { recursive: true });
  publishFile(dir, renderStory(readLog(dir)), (temp) => renameSync(temp, join(dir, "STORY.md")));
}
