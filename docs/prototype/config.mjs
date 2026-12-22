// Everything that is specific to one project lives in targets/<name>/. The scripts themselves know no project.
// A target is picked by the "name" in the project's root package.json. An unknown project still works with sweep.mjs.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = realpathSync(dirname(fileURLToPath(import.meta.url)));
const DEFAULTS = { workspaces: ["packages/*"], sources: ["packages/*/src", "src"], expected: { sweep: [], chunks: [] } };
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const isDir = (path) => existsSync(path) && statSync(path).isDirectory();

export function loadTarget(root) {
  const file = join(root, "package.json");
  const packageName = existsSync(file) ? readJson(file).name : undefined;
  for (const name of readdirSync(join(HERE, "targets"))) {
    const dir = join(HERE, "targets", name);
    const config = readJson(join(dir, "counterexample.config.json"));
    if (packageName && config.packageName === packageName) return { ...DEFAULTS, ...config, name, adapters: join(dir, "adapters.mjs") };
  }
  return { ...DEFAULTS, name: packageName ?? "unknown" };
}

/** Folders that match patterns such as "packages/*" + "/src". Only a whole "*" segment is special. */
export function expand(root, patterns) {
  return patterns.flatMap((pattern) => pattern.split("/").reduce(
    (dirs, part) => dirs.flatMap((dir) => (part === "*" ? readdirSync(dir).sort().map((name) => join(dir, name)) : [join(dir, part)])).filter(isDir),
    [root]
  ));
}
