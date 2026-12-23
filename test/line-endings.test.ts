import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkLineEndings, renderLineEndings, shapeOf } from "../src/line-endings.ts";
import { createTestTexts, textsIn } from "../src/test-texts.ts";

function project(t: TestContext, files: Record<string, string>) {
  const dir = mkdtempSync(join(process.cwd(), ".test-lines-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

test("texts come from the constants of a test, whole and with at least two lines", () => {
  const source = String.raw`
    const joined = ["x", "y" + "z"].join("\n");
    const added = "q\n" + "r";
    const template = ${"`m\nn`"};
    const single = "one\n\n";
    const windows = "x\r\ny";
    const open = [name, "k"].join("\n");
    call({ deep: ["v\nw"] });
  `;
  assert.deepEqual(textsIn(source).sort(), ["m\nn", "q\nr", "v\nw", "x\nyz"]);
  assert.deepEqual(textsIn(`const long = "${"a".repeat(7000)}\\nb";`), []);
});

test("a function gets the texts of the tests in its own package that name it", (t) => {
  const dir = project(t, {
    "packages/a/package.json": "{}", "packages/b/package.json": "{}",
    "packages/a/src/deep/one.ts": "", "packages/a/test/one.test.ts": 'one("a\\nb");',
    "packages/a/test/other.test.ts": 'oneMore("c\\nd");', "packages/a/dist/one.test.ts": 'one("e\\nf");',
    "packages/b/test/one.test.ts": 'one("g\\nh");',
  });
  const textsFor = createTestTexts(dir);
  assert.deepEqual(textsFor(join(dir, "packages/a/src/deep/one.ts"), "one"), ["a\nb"]);
  assert.deepEqual(textsFor(join(dir, "packages/a/src/deep/one.ts"), "one"), ["a\nb"]);
  assert.deepEqual(textsFor(join(dir, "src/none.ts"), "$none"), []);
});

test("a shape keeps what an answer holds and drops texts, numbers and empty parts", () => {
  assert.deepEqual(shapeOf({ type: "object", entries: [["at", 3], ["name", "x"], ["gone", null], ["blank", " "], ["ok", true],
    ["list", ["a", { type: "undefined" }]]] }), { at: "number", name: "text", ok: "true", list: ["text", "nothing"] });
  assert.deepEqual(shapeOf({ type: "set", values: ["a", "b"] }), ["text", "text"]);
  assert.deepEqual(shapeOf({ type: "map", entries: [["key", 1]] }), ["number"]);
  assert.equal(shapeOf({ type: "bigint", value: "7" }), "bigint");
  assert.equal(shapeOf({ type: "object", entries: [["0", 1], ["1", 2]] }), "bytes");
});

const parsers = String.raw`
export function items(text: string) { return { items: text.split("\n").flatMap((line) => /^- (.+)$/.exec(line)?.[1] ?? []) }; }
export function good(text: string) { return text.split(/\r?\n/).map((line) => ({ line })); }
export function offsets(text: string) { return { at: text.indexOf("b"), length: text.length }; }
export function echo(text: string) { return text; }
export function strict(text: string) { if (text.includes("\r")) throw new Error("no"); return [text]; }
export function never(text: string): string[] { throw new Error(text); }
export function untested(text: string) { return text.split("\n"); }
export function maskSecret(text: string) { return text.split("\n").map((line) => /^-.*$/.test(line)); }
`;
const files = { "package.json": '{"name":"sample-lines","type":"module"}', "src/parsers.ts": parsers,
  "test/parsers.test.ts": String.raw`const text = ["- a", "- b", "- c"].join("\n"); items(text); good(text); offsets(text); echo(text); strict(text); never(text); maskSecret(text);` };

test("the check finds answers that lose a part, and shows nothing of sensitive code", { timeout: 60_000 }, async (t) => {
  const dir = project(t, files);
  const result = await checkLineEndings(dir, { name: "sample-lines", packageName: "sample-lines", workspaces: ["."], sources: ["src"],
    resetPaths: [], testTemplate: "", expected: { sweep: [], chunks: [] }, commands: {}, strict: false });
  assert.deepEqual(result.findings.map((finding) => finding.function).sort(), ["items", "strict"]);
  assert.deepEqual({ ...result, findings: 0 }, { functions: 8, checked: 5, unknown: 2, privateCount: 1, findings: 0 });
  const text = renderLineEndings(result);
  for (const expected of ["**2 functions lose part", "Checked 5 of 8 functions", '"- a\\n- b\\n- c"', '{"items":["a","b","c"]}', '{"items":["c"]}', "a human decides"]) {
    assert.ok(text.includes(expected), expected);
  }
  assert.doesNotMatch(JSON.stringify(result) + text, /maskSecret/);
});

test("the command writes both files and needs a folder", { timeout: 60_000 }, (t) => {
  const out = project(t, {});
  const run = (...args: string[]) => spawnSync(process.execPath, ["src/cli.ts", "line-endings", ...args],
    { encoding: "utf8", env: { ...process.env, TARGET: "sample" }, timeout: 50_000 });
  const done = run(join(out, "result"));
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /^Checked 0 of \d+ functions, unknown 0, private 0\. Findings: none/);
  assert.equal(JSON.parse(readFileSync(join(out, "result/line-endings.json"), "utf8")).checked, 0);
  assert.match(readFileSync(join(out, "result/LINE-ENDINGS.md"), "utf8"), /# Line endings/);
  assert.equal(run().status, 2);
});
