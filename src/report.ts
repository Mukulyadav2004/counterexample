import { lstatSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { publishFile } from "./durable-file.ts";
import { askLocal, type ModelOptions } from "./local-model.ts";
import { readLog, type LogEntry } from "./log.ts";
import { cleanUpSection, closestCall, isCleanUp, tidied, type CleanUpRecord } from "./report-clean-up.ts";
import { bulletList, cell, code, comparisons, duration, fields, files, notTested, number, plain, plural, type Fields } from "./report-view.ts";
import type { Verdict } from "./verify-replay.ts";

const safeId = /^[a-zA-Z0-9_-]+$/;
type Finding = Fields & { id: string; function: string; file: string; rule: string; callers?: number };
type Event = LogEntry & { data: Fields };
const verdict = (value: unknown): value is Verdict => value === "PROCEED" || value === "HALT" || value === "UNKNOWN";

function latest(events: Event[], match: (event: Event) => boolean) {
  for (let i = events.length - 1; i >= 0; i--) if (match(events[i])) return events[i];
}
function readFindings(dir: string) {
  const visible: Finding[] = [];
  const cleanUps: CleanUpRecord[] = [];
  const privateIds = new Set<string>();
  for (const name of files(dir).filter((file) => file.endsWith(".json"))) {
    const data = fields(JSON.parse(readFileSync(join(dir, name), "utf8")));
    const id = name.slice(0, -5);
    if (data.private === true) {
      privateIds.add(id);
      if (typeof data.id === "string") privateIds.add(data.id);
      continue;
    }
    if (!safeId.test(id) || data.id !== id || typeof data.function !== "string" || typeof data.file !== "string" ||
        typeof data.rule !== "string") throw new Error("Invalid public finding record");
    if (isCleanUp(data)) { cleanUps.push({ ...data, id, function: data.function }); continue; }
    visible.push({ ...data, id, function: data.function, file: data.file, rule: data.rule,
      callers: typeof data.callers === "number" && Number.isSafeInteger(data.callers) && data.callers >= 0 ? data.callers : undefined });
  }
  return { visible, cleanUps, privateIds };
}

function facts(log: LogEntry[]) {
  let gap = 0;
  for (let i = 1; i < log.length; i++) gap = Math.max(gap, Date.parse(log[i].at) - Date.parse(log[i - 1].at));
  const restarts = log.filter(({ role, type }) => role === "crew" && type === "restart").length;
  const first = log[0]?.at, last = log.at(-1)?.at;
  const lasted = first && last ? duration(Date.parse(last) - Date.parse(first)) : "Not recorded";
  return bulletList([`Unattended for: ${lasted}`, `Start: ${first ?? "Not recorded"}`, `End: ${last ?? "Not recorded"}`,
    `Log: ${plural(log.length, "entry", "entries")}, longest gap ${log.length > 1 ? duration(gap) : "not available"}`, `Restarts: ${restarts}`]);
}

function fixLink(value: unknown) {
  if (typeof value !== "string") return "Link not recorded";
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !/[<>\s]/.test(url.href)) return `<${url.href}>`;
  } catch { /* Not a URL. */ }
  return "Link not recorded";
}

const ruleText: Record<string, string> = {
  "front-text": "more text in front changes the answer",
  chunks: "cutting the stream changes the events",
  crash: "ordinary text makes it crash",
};
const statusText: Record<string, string> = {
  "fix-merged": "fixed, proven, merged", "fix-rejected": "fix rejected", "needs-human": "needs you", closed: "closed by another fix",
};

function statusOf(f: Finding, events: Event[]) {
  const about = (...types: string[]) => latest(events, ({ type, data }) => data.findingId === f.id && types.includes(type))?.type;
  // A later fix can close a finding again. Its own merge says more.
  const status = about("fix-merged") ?? about("fix-rejected", "needs-human", "closed") ?? f.status ?? (verdict(f.verdict) ? "no fix yet" : "UNKNOWN");
  return typeof status === "string" && statusText[status] ? statusText[status] : cell(status);
}

function findingsTable(visible: Finding[], events: Event[]) {
  if (!visible.length) return "None recorded.";
  const lines = visible.map((f) => `| ${cell(f.id)} | ${cell(f.function)} | ${ruleText[f.rule] ?? cell(f.rule)} | ${code(f.input)} | ${
    code(plain(f.want))} | ${code(plain(f.got))} | ${cell(f.callers)} | ${statusOf(f, events)} |`);
  return ["| | Function | What goes wrong | Smallest input | Want | Got | Callers | Status |",
    "| --- | --- | --- | --- | --- | --- | ---: | --- |", ...lines].join("\n");
}

function summaryText(text: string | undefined) {
  const answer = text?.trim() ?? "";
  if (answer.length > 600 || !/^[\p{L} ,;'.!?-]+$/u.test(answer)) return undefined;
  const sentences = answer.split(/[.!?]/);
  if (sentences.length !== 3 || sentences[2] !== "" || sentences.slice(0, 2).some((sentence) => !/^ *\p{Lu}/u.test(sentence)) ||
      /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion|first|second|third|dozen|single|double|twice|once)\b/i.test(answer)) return undefined;
  return answer;
}

function section(title: string, body: string) { return `## ${title}\n\n${body}`; }

function resultText(result: unknown) {
  if (result === "PROCEED") return "Result: PROCEED. Nothing was found.";
  if (result === "HALT") return "Result: HALT. There are findings, and a human must read them.";
  return "Result: UNKNOWN. Some checks could not run, so this does not mean that there are no bugs.";
}

function yourTurn(visible: Finding[], merged: number, human: number, tidy: number) {
  if (!visible.length && !human && !tidy) return "Nothing to decide.";
  const steps = [
    merged ? `Read the ${plural(merged, "merged fix", "merged fixes")} below. They are in the fork only.` : "",
    tidy ? `Skim the ${plural(tidy, "merged clean-up")}. The answers stayed the same, so read them for taste, not for bugs.` : "",
    human ? `Look at the ${plural(human, "item")} under "Needs a human".` : "",
    visible.length ? "Read the issue drafts in `drafts/`. File them upstream yourself if you agree. The crew files nothing there." : "",
  ].filter(Boolean);
  return steps.map((step, i) => `${i + 1}. ${step}`).join("\n");
}

function render(dir: string, log: LogEntry[], visible: Finding[], cleanUps: CleanUpRecord[], events: Event[], summary: string | undefined) {
  const tidyIds = new Set<unknown>(cleanUps.map(({ id }) => id));
  const of = (type: string) => events.filter((e) => e.type === type).map(({ data }) => data);
  const bugs = (type: string) => of(type).filter(({ findingId }) => !tidyIds.has(findingId));
  const tidy = tidied(cleanUps, events);
  const who = (data: Fields) => cell(data.findingId ?? data.function ?? data.file ?? "Subject not recorded");
  const human = new Map(of("needs-human").map((data) => [data.findingId, data.reason]));
  for (const f of visible) if (f.status === "needs_human" && !human.has(f.id)) human.set(f.id, undefined);
  const merged = new Set(bugs("fix-merged").map((data) => data.findingId));
  const closed = new Set(of("closed").map((data) => data.findingId).filter((id) => !merged.has(id))).size;
  const mergedLine = (data: Fields) => {
    const compared = comparisons(dir, data.findingId);
    return `${who(data)}: ${fixLink(data.url)}${compared === undefined ? "" : `, old and new compared ${number(compared)} times`}`;
  };
  const tidyLine = `**SonarQube clean-up: ${plural(tidy.merged, "function")} cleaned and merged, ${plural(tidy.issues, "issue")}, and every answer stayed the same. ${
    plural(tidy.refused, "attempt")} refused on the way, ${number(tidy.givenUp)} given up.**`;
  const call = closestCall([...visible, ...cleanUps], events);
  const onlyTidy = latest(events, ({ type }) => type === "start")?.data.duty === "clean-up";
  const bugParts = onlyTidy && !visible.length ? [] : [section("Findings", findingsTable(visible, events)),
    section("Merged fixes", bulletList(bugs("fix-merged").map(mergedLine)))];
  return ["# Morning report",
    onlyTidy ? "Good morning. This night the crew only cleaned up what SonarQube reports. It did not hunt for bugs." : "Good morning. This is what the crew did while nobody was watching.",
    ...(onlyTidy && !visible.length ? [] : [`**${plural(visible.length, "bug")} found. ${number(merged.size)} fixed, proven and merged. ${number(closed)} closed by one of those fixes. ${number(human.size)} for a human.**`]),
    ...(cleanUps.length ? [tidyLine] : []),
    ...(call ? [call] : []),
    ...(summary ? [summary] : []),
    ...(onlyTidy && !visible.length ? [] : [resultText(latest(events, ({ type }) => type === "run-result")?.data.verdict)]),
    section("Your turn", yourTurn(visible, merged.size, human.size, tidy.merged)),
    ...bugParts,
    ...(cleanUps.length || of("sonar-round").length ? [section("SonarQube clean-up", cleanUpSection(dir, cleanUps, events, fixLink))] : []),
    ...(bugParts.length ? [section("Rejected fixes", bulletList(bugs("fix-rejected").map((data) => `${who(data)}: counterexample ${code(data.counterexample)}`)))] : []),
    section("Needs a human", bulletList([...human].map(([id, reason]) => `${cell(id)}: ${cell(reason)}`))),
    section("What was not tested", notTested(dir, events)),
    section("Run facts", facts(log)), ""].join("\n\n");
}

function replaceFile(path: string, text: string) {
  publishFile(dirname(path), text, (temp) => renameSync(temp, path));
}

function failingTest(dir: string, id: string) {
  for (const name of [`${id}.test.ts`, `${id}.test.mts`, `${id}.test.js`, `${id}.test.mjs`]) {
    const path = join(dir, name);
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) return readFileSync(path, "utf8");
  }
}

function fenced(text: string, language: string) {
  const fence = "`".repeat(Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  return `${fence}${language}\n${text.trimEnd()}\n${fence}`;
}

function draft(f: Finding, test: string | undefined) {
  const line = typeof f.line === "number" && Number.isSafeInteger(f.line) && f.line > 0 ? `:${f.line}` : " (line not recorded)";
  return [`# ${cell(f.function)} violates ${cell(f.rule)}`,
    section("What happens", `${cell(f.function)} in ${cell(f.file)} produces a different outcome for the recorded input.`),
    section("Smallest reproduction", f.input === undefined ? "Not recorded." : fenced(JSON.stringify(f.input, null, 2), "json")),
    section("Expected", code(plain(f.want), 2000)), section("Actual", code(plain(f.got), 2000)), section("Suspected line", `${cell(f.file)}${line}`),
    section("Failing test", test === undefined ? "No failing test artifact was recorded." : fenced(test, "typescript")), ""].join("\n\n");
}

export async function writeReport(dir: string, options: ModelOptions = {}) {
  const log = readLog(dir);
  const findingsDir = join(dir, "findings");
  const { visible, cleanUps, privateIds } = readFindings(findingsDir);
  const events = log.map((entry) => ({ ...entry, data: fields(entry.data) })).filter(({ data }) =>
    data.private !== true && !(typeof data.findingId === "string" && privateIds.has(data.findingId)));
  const result = latest(events, ({ type }) => type === "run-result")?.data.verdict;
  const prompt = `Write exactly two short plain-text sentences introducing a software test report. No numbers, links, names, or claims beyond the supplied facts. Run result: ${verdict(result) ? result : "UNKNOWN"}. Public findings ${visible.length ? "are" : "are not"} recorded. Refer readers to the recorded evidence.`;
  const summary = summaryText(await askLocal(prompt, 96, options));
  const draftsDir = join(dir, "drafts");
  if (visible.length) mkdirSync(draftsDir, { recursive: true, mode: 0o700 });
  for (const f of visible) replaceFile(join(draftsDir, `${f.id}.md`), draft(f, failingTest(findingsDir, f.id)));
  replaceFile(join(dir, "MORNING.md"), render(dir, log, visible, cleanUps, events, summary));
}
