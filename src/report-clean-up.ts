import { bulletList, cell, code, comparisons, fields, number, plain, plural, type Fields } from "./report-view.ts";

export type CleanUpRecord = Fields & { id: string; function: string };
type Event = { type: string; at: string; data: Fields };
export const isCleanUp = (data: Fields) => data.rule === "sonarqube";
const list = (value: unknown) => Array.isArray(value) ? value.map(fields) : [];
const about = (events: Event[], id: string, type: string) => events.filter((event) => event.type === type && event.data.findingId === id);
const clock = (at: string) => `${at.slice(11, 16)} UTC`;
const rule = (value: unknown) => cell(String(value).replace(/^typescript:/, ""));

export function tidied(records: CleanUpRecord[], events: Event[]) {
  const merged = records.filter(({ id }) => about(events, id, "fix-merged").length);
  return { merged: merged.length, issues: merged.reduce((sum, { issues }) => sum + list(issues).length, 0),
    givenUp: records.filter(({ id }) => about(events, id, "needs-human").length).length,
    refused: records.reduce((sum, { id }) => sum + about(events, id, "fix-rejected").length, 0) };
}

/** The refused attempt that looked best: it had passed the type check and every test, and still changed an answer. */
export function closestCall(records: { id: string; function: string }[], events: Event[]) {
  const wrong = events.filter(({ type, data }) => type === "fix-rejected" && "input" in fields(data.counterexample));
  if (!wrong.length) return undefined;
  const [{ data }] = [...wrong].sort((a, b) => JSON.stringify(a.data.counterexample).length - JSON.stringify(b.data.counterexample).length);
  const name = records.find(({ id }) => id === data.findingId)?.function ?? data.findingId;
  const again = events.some((event) => event.type === "fix-merged" && event.data.findingId === data.findingId);
  return `**Closest call:** ${cell(name)}. Tirion's change passed the type check and every test of the project. Then ${refusalText(data.counterexample)}. ${
    again ? "It went back, and the next version was right." : "It was not merged."}${
    wrong.length > 1 ? ` ${number(wrong.length)} changes failed this way tonight. Tests alone would have let all of them through.` : ""}`;
}

/** Why an attempt was sent back, in words. The whole counterexample stays in the log. */
export function refusalText(counterexample: unknown): string {
  const example = fields(counterexample);
  if (example.check === "SonarQube") {
    const found = list(example.issues);
    return `SonarQube said no: ${plural(found.length, "new issue")}${found.length ? ` (${[...new Set(found.map((issue) => rule(issue.rule)))].join(", ")})` : ""}`;
  }
  if ("input" in example) return `the answer changed for ${code(plain(example.input), 90)}: before ${code(plain(example.old), 90)}, after ${code(plain(example.new), 90)}`;
  return typeof example.check === "string" ? `failed check: ${cell(example.check)}` : "reason not recorded";
}

function state(events: Event[], id: string, link: (url: unknown) => string) {
  const [merged] = about(events, id, "fix-merged");
  if (merged) {
    const later = events.filter((event) => event.type === "sonar-round" && event.at > merged.at).at(-1)?.data ?? {};
    const includes = (value: unknown) => Array.isArray(value) && value.includes(id);
    const seen = includes(later.gone) ? ", gone in SonarQube" : includes(later.left) ? ", but SonarQube still lists a part" : "";
    return `merged${seen}, ${link(merged.data.url)}`;
  }
  if (about(events, id, "needs-human").length) return "given up, needs you";
  return about(events, id, "fix-rejected").length ? "refused, not finished" : "not finished";
}

export function cleanUpSection(dir: string, records: CleanUpRecord[], events: Event[], link: (url: unknown) => string) {
  const rounds = events.filter(({ type }) => type === "sonar-round");
  const first = rounds[0]?.data ?? {};
  const table = records.map((record) => {
    const compared = comparisons(dir, record.id);
    const rules = [...new Set(list(record.issues).map((issue) => rule(issue.rule)))].join(", ");
    return `| ${cell(record.id)} | ${cell(record.function)} | ${number(list(record.issues).length)} (${rules}) | ${
      compared === undefined ? "" : number(compared)} | ${about(events, record.id, "fix-rejected").length} | ${state(events, record.id, link)} |`;
  });
  const refusals = records.flatMap(({ id }) => about(events, id, "fix-rejected")
    .map(({ data }) => `${cell(id)}, attempt ${number(Number(data.attempt ?? 1))}: ${refusalText(data.counterexample)}`));
  const alone = new Map<string, number>();
  for (const { data } of rounds) for (const [reason, n] of Object.entries(fields(data.leftAlone))) alone.set(reason, Math.max(alone.get(reason) ?? 0, Number(n)));
  return [
    rounds.length ? `SonarQube read ${number(Number(first.files))} files of the fork and found ${number(Number(first.open))} open issues. ${
      number(Number(first.inReach))} of them are inside ${number(Number(first.functions))} functions that the crew can compare before and after a change. It touches no others.` : "SonarQube was not read.",
    ...(rounds.length > 1 ? [`Open issues, round by round: ${rounds.map(({ at, data }) => `${number(Number(data.open))} at ${clock(at)}`).join(", ")}.`] : []),
    ...(records.length ? [["| | Function | Issues | Answers compared | Refused | Status |", "| --- | --- | --- | ---: | ---: | --- |", ...table].join("\n")] : []),
    ...(refusals.length ? [`What went wrong on the way:\n\n${bulletList(refusals)}`] : []),
    ...(alone.size ? [`Left alone:\n\n${bulletList([...alone].map(([reason, n]) => `${plural(n, "function")}: ${cell(reason)}.`))}`] : []),
  ].join("\n\n");
}
