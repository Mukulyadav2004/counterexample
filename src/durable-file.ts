import { closeSync, fsyncSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export function writeDurably(path: string, contents: string, flags: string): void {
  const fd = openSync(path, flags, 0o600);
  try {
    writeFileSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function publishFile(dir: string, contents: string, publish: (temp: string) => void): void {
  const scratch = mkdtempSync(join(dir, ".write-"));
  try {
    const temp = join(scratch, "value");
    writeDurably(temp, contents, "wx");
    publish(temp);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
