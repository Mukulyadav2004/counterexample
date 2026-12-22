import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Suspect } from "./run-worker.ts";
import { controlInput, type ReplayOptions } from "./verify-replay.ts";

const literal = JSON.stringify;

function importFrom(dir: string, path: string) {
  const name = relative(dir, resolve(path)).split(sep).join("/");
  return literal(isAbsolute(name) || name.startsWith("../") ? name : `./${name}`);
}

function streamSetup(options: ReplayOptions, dir: string, suspect: Suspect) {
  const input = suspect.input;
  if ("piece" in input) throw new Error("missing stream input");
  const imports = `import { ADAPTERS } from ${importFrom(dir, options.adapters)};`;
  const lines = [
    `  const adapter = ADAPTERS.find(({ name, file }) => name === ${literal(input.adapter)} && file === ${literal(suspect.file)});`,
    `  const original = adapter.inputs.find(([label]) => label === ${literal(input.label)})[1];`,
    `  const payload = ${literal(input.payload) ?? "undefined"};`,
    "  const stream = Array.isArray(payload) ? (Buffer.isBuffer(original) ? Buffer.from(payload) : Uint8Array.from(payload)) : payload ?? original;",
    `  const cut = ${literal(input.cut)};`,
    '  const parts = cut === "each" ? Array.from({ length: stream.length }, (_, i) => stream.slice(i, i + 1))',
    "    : cut === 0 ? [stream] : [stream.slice(0, cut), stream.slice(cut)];",
    '  const copy = (part) => typeof part === "string" ? part : Buffer.isBuffer(part) ? Buffer.from(part) : part.slice();',
  ];
  return { imports, lines, actual: "adapter.run(subject, parts.map(copy))", control: "adapter.run(subject, [copy(stream)])" };
}

function textSetup(suspect: Suspect) {
  const control = controlInput(suspect.input);
  if (!("piece" in control) || !("piece" in suspect.input)) throw new Error("missing text input");
  const call = ({ piece, count, tail }: typeof control) =>
    `subject[${literal(suspect.fn)}](${literal(piece)}.repeat(${count}) + ${literal(tail)})`;
  return { imports: "", lines: [], actual: call(suspect.input), control: call(control) };
}

export function renderTest(template: string, options: ReplayOptions, dir: string, id: string, suspect: Suspect) {
  const { imports, lines, actual, control } = "piece" in suspect.input ? textSetup(suspect) : streamSetup(options, dir, suspect);
  const assertion = suspect.rule === "crash"
    ? [`  try { await ${actual}; }`, "  catch (error) { assert.ok(!(error instanceof TypeError || error instanceof RangeError), String(error)); }"]
    : [`  const want = await ${control};`, `  assert.deepStrictEqual(await ${actual}, want);`];
  const values: Record<string, string> = {
    imports: [`import * as subject from ${importFrom(dir, resolve(options.repoDir, suspect.file))};`, imports].filter(Boolean).join("\n"),
    title: literal(`${id}: ${suspect.fn} obeys ${suspect.rule}`), body: [...lines, ...assertion].join("\n"),
  };
  const seen = new Set<string>();
  const rendered = template.replace(/{{(\w+)}}/g, (_, key: string) => {
    if (!Object.hasOwn(values, key)) throw new Error("invalid test template placeholder");
    seen.add(key);
    return values[key];
  });
  if (seen.size !== Object.keys(values).length) throw new Error("missing test template placeholder");
  return rendered;
}
