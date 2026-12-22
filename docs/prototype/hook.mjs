// Loads a project's TypeScript source directly in Node: no build and no install.
// Relative ".js" imports resolve to the ".ts" file, and workspace packages resolve to their src folder.
// Usage: TARGET_ROOT=/path/to/project node --experimental-transform-types --import ./hook.mjs your-script.mjs
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expand, loadTarget } from "./config.mjs";

const root = process.env.TARGET_ROOT;
const packages = new Map();
for (const dir of expand(root, loadTarget(root).workspaces)) {
  const file = join(dir, "package.json");
  if (!existsSync(file)) continue;
  const json = JSON.parse(readFileSync(file, "utf8"));
  packages.set(json.name, { dir, exports: json.exports });
}

const isFile = (path) => existsSync(path) && statSync(path).isFile();
const toSource = (path) =>
  [path, path.replace(/\.js$/, ".ts"), path.replace(/\.js$/, ".tsx"), `${path}.ts`, join(path, "index.ts")].find(isFile);

function workspaceSource(specifier) {
  for (const [name, { dir, exports }] of packages) {
    if (specifier !== name && !specifier.startsWith(`${name}/`)) continue;
    const subpath = `.${specifier.slice(name.length)}`;
    let target = exports?.[subpath];
    while (target && typeof target === "object") target = target.import ?? target.default ?? target.types;
    const guess = target
      ? join(dir, target.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts"))
      : join(dir, "src", subpath === "." ? "index.ts" : `${subpath.slice(2)}.ts`);
    return toSource(guess);
  }
  return undefined;
}

// Node only erases types. An import such as `import { SomeInterface } from "./x.js"`, without the word "type", then asks
// for something that does not exist at run time and stops every file above it. Those names are dropped here.
const typeNames = new Map();
function typesOnlyIn(file) {
  if (!typeNames.has(file)) {
    const text = file ? readFileSync(file, "utf8") : "";
    const names = new Set([...text.matchAll(/^export (?:declare )?(?:interface|type) (\w+)/gm)].map((match) => match[1]));
    for (const match of text.matchAll(/^export (?:async |abstract )?(?:function\*?|class|const|let|enum) (\w+)/gm)) names.delete(match[1]);
    typeNames.set(file, names);
  }
  return typeNames.get(file);
}
function dropTypeImports(file, source) {
  return source.replace(/^import \{([^}]*)\} from "(\.[^"]+)";/gm, (whole, list, specifier) => {
    const types = typesOnlyIn(toSource(resolve(dirname(file), specifier)));
    const names = list.split(",").map((name) => name.trim()).filter(Boolean);
    const kept = names.filter((name) => !types.has(name.split(" as ")[0]));
    return kept.length === names.length ? whole : `import { ${kept.join(", ")} } from "${specifier}";`;
  });
}

registerHooks({
  load(url, context, next) {
    if (!url.startsWith("file:") || !url.endsWith(".ts") || url.includes("/node_modules/")) return next(url, context);
    const file = fileURLToPath(url), source = readFileSync(file, "utf8"), fixed = dropTypeImports(file, source);
    return fixed === source ? next(url, context) : { format: "module-typescript", source: fixed, shortCircuit: true };
  },
  resolve(specifier, context, next) {
    const fromFile = context.parentURL?.startsWith("file:");
    const found = specifier.startsWith(".") && fromFile
      ? toSource(resolve(dirname(fileURLToPath(context.parentURL)), specifier))
      : workspaceSource(specifier);
    return found ? { url: pathToFileURL(found).href, shortCircuit: true } : next(specifier, context);
  }
});
