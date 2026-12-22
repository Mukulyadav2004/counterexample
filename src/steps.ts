import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { hasCode, publishFile } from "./durable-file.ts";

function readStep(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

/** Cache a JSON value. The run lock serializes crews using the same directory. */
export async function once<T>(dir: string, key: string, fn: () => T | Promise<T>): Promise<{ value: T; reused: boolean }> {
  if (!key || key.includes("/") || key.includes("\\") || key.includes("\0")) throw new Error("Invalid step key");
  const path = join(dir, `${key}.json`);
  const saved = readStep(path);
  if (saved !== undefined) return { value: JSON.parse(saved) as T, reused: true };

  mkdirSync(dir, { recursive: true });
  const value = await fn();
  const contents = JSON.stringify(value);
  if (contents === undefined) throw new TypeError("Step must return a JSON value");
  publishFile(dir, `${contents}\n`, (temp) => renameSync(temp, path));
  return { value, reused: false };
}
