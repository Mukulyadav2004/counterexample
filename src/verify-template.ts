import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";
import type { Adapter, StreamPayload } from "./rules.ts";
import type { Suspect } from "./run-worker.ts";
import { controlInput, type ReplayOptions } from "./verify-replay.ts";

const literal = JSON.stringify;

export function importFrom(dir: string, path: string) {
  const name = relative(dir, resolve(path)).split(sep).join("/");
  return literal(isAbsolute(name) || name.startsWith("../") ? name : `./${name}`);
}

// Helpers of the adapter file that this code uses, directly or through another helper.
function helpersFor(path: string, code: string) {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const helpers = file.statements.filter(ts.isVariableStatement)
    .filter((node) => !node.modifiers?.length)
    .map((node) => ({ names: node.declarationList.declarations.map(({ name }) => name.getText(file)), text: node.getText(file) }));
  const used = new Set<(typeof helpers)[number]>();
  const uses = (text: string, names: string[]) => names.some((name) => new RegExp(`\\b${name}\\b`).test(text));
  for (let text = code, added = true; added;) {
    const next = helpers.filter((helper) => !used.has(helper) && uses(text, helper.names));
    next.forEach((helper) => used.add(helper));
    text = next.map((helper) => helper.text).join("\n");
    added = next.length > 0;
  }
  return helpers.filter((helper) => used.has(helper)).map((helper) => helper.text);
}

function streamLiteral(original: string | Uint8Array, payload?: StreamPayload) {
  const data = payload ?? original;
  if (typeof original === "string") return literal(data);
  return `${Buffer.isBuffer(original) ? "Buffer" : "Uint8Array"}.from(${literal([...data as Iterable<number>])})`;
}

// The test must run on any machine, so it carries the adapter instead of importing it.
function streamSetup(options: ReplayOptions, suspect: Suspect) {
  const input = suspect.input;
  if ("piece" in input) throw new Error("missing stream input");
  const { ADAPTERS } = createRequire(import.meta.url)(options.adapters) as { ADAPTERS: Adapter[] };
  const adapter = ADAPTERS.find(({ name, file }) => name === input.adapter && file === suspect.file);
  const original = adapter?.inputs.find(([label]) => label === input.label)?.[1];
  if (!adapter || original === undefined) throw new Error("unknown adapter input");
  const run = adapter.run.toString();
  const cut = input.cut === "each" ? "Array.from({ length: stream.length }, (_, i) => stream.slice(i, i + 1))"
    : input.cut === 0 ? "[stream]" : `[stream.slice(0, ${input.cut}), stream.slice(${input.cut})]`;
  const lines = [...helpersFor(options.adapters, run), `const run = ${run};`,
    `const stream = ${streamLiteral(original, input.payload)};`, `const parts = ${cut};`].map((line) => `  ${line}`);
  return { lines, actual: "run(subject, parts)", control: "run(subject, [stream])" };
}

function textSetup(suspect: Suspect) {
  const control = controlInput(suspect.input);
  if (!("piece" in control) || !("piece" in suspect.input)) throw new Error("missing text input");
  const call = ({ piece, count, tail }: typeof control) =>
    `subject[${literal(suspect.fn)}](${literal(piece)}.repeat(${count}) + ${literal(tail)})`;
  return { lines: [], actual: call(suspect.input), control: call(control) };
}

export function fillTemplate(template: string, values: Record<string, string>) {
  const seen = new Set<string>();
  const rendered = template.replace(/{{(\w+)}}/g, (_, key: string) => {
    if (!Object.hasOwn(values, key)) throw new Error("invalid test template placeholder");
    seen.add(key);
    return values[key];
  });
  if (seen.size !== Object.keys(values).length) throw new Error("missing test template placeholder");
  return rendered;
}

export function renderTest(template: string, options: ReplayOptions, dir: string, id: string, suspect: Suspect) {
  const { lines, actual, control } = "piece" in suspect.input ? textSetup(suspect) : streamSetup(options, suspect);
  const assertion = suspect.rule === "crash"
    ? [`  try { await ${actual}; }`, "  catch (error) { assert.ok(!(error instanceof TypeError || error instanceof RangeError), String(error)); }"]
    : [`  const want = await ${control};`, `  assert.deepStrictEqual(await ${actual}, want);`];
  return fillTemplate(template, {
    imports: `import * as subject from ${importFrom(dir, resolve(options.repoDir, suspect.file))};`,
    title: literal(`${id}: ${suspect.fn} obeys ${suspect.rule}`), body: [...lines, ...assertion].join("\n"),
  });
}
