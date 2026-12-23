import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, sep } from "node:path";

export function executable(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    try {
      const stat = statSync(dir);
      if (!stat.isDirectory() || (stat.mode & 0o002) !== 0) continue;
      // Keep the directory spelling: resolving `..` lexically can cross a symlink differently.
      const file = `${dir.endsWith(sep) ? dir : dir + sep}${name}`;
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch { /* Skip missing or inaccessible PATH entries and files. */ }
  }
  return name;
}
