import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { executable } from "../src/executable.ts";

function fixture(t: TestContext) {
  const path = process.env.PATH;
  const root = mkdtempSync(join(process.cwd(), ".test-executable-"));
  t.after(() => {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
  });
  return (name: string, mode = 0o700) => {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "tool"), "", { mode });
    return dir;
  };
}

test("executable takes the first match in the current PATH", (t) => {
  const bin = fixture(t);
  const first = bin("first"), second = bin("second");
  process.env.PATH = [first, second].join(delimiter);
  assert.equal(executable("tool"), join(first, "tool"));
  process.env.PATH = [second, first].join(delimiter);
  assert.equal(executable("tool"), join(second, "tool"));
});

test("executable skips relative and world-writable directories and non-executable files", (t) => {
  const bin = fixture(t);
  const local = bin("relative"), shared = bin("shared"), noExecute = bin("non-executable", 0o600), trusted = bin("trusted");
  chmodSync(shared, 0o777);
  process.env.PATH = [relative(process.cwd(), local), shared, noExecute, trusted].join(delimiter);
  assert.equal(executable("tool"), join(trusted, "tool"));
});

test("executable checks the same directory the OS resolves through a symlink", (t) => {
  const bin = fixture(t);
  const trusted = bin("trusted"), other = bin("other");
  mkdirSync(join(trusted, "nested"));
  symlinkSync(join(trusted, "nested"), join(other, "link"));
  const path = `${other}/link/..`;
  process.env.PATH = path;
  assert.equal(executable("tool"), `${path}/tool`);
});

test("executable returns the name unchanged for an unknown command", (t) => {
  process.env.PATH = fixture(t)("bin");
  assert.equal(executable("missing"), "missing");
});
