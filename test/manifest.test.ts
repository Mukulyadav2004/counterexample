import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listTargets } from "../src/manifest.ts";

const repo = fileURLToPath(new URL("./fixtures/loader/", import.meta.url));
const file = join(repo, "packages/caller/src/functions.ts");

test("lists only matching exported functions and in-range constants from configured sources", () => {
  const targets = listTargets(repo, { sources: ["missing/*/src", "packages/*/src", "packages/caller/src"] });
  assert.deepEqual(targets, [
    ["clean", "string"], ["counted", "unknown"], ["write", "string"], ["loop", "string"],
    ["throws", "string"], ["special", "unknown"], ["network", "unknown"],
    ["environment", "unknown"], ["alias", "unknown"],
  ].map(([fn, param]) => ({ file, fn, param, limits: [4, 20_000] })));
  assert.deepEqual(listTargets(repo, { sources: ["packages/library/src"] }), []);
});
