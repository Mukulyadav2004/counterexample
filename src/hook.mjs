// Load target TypeScript without a build or workspace links.
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const packages = new Map();
for (const dir of JSON.parse(process.env.CX_WORKSPACES ?? "[]")) {
  const file = join(dir, "package.json");
  if (!existsSync(file)) continue;
  const { name, exports } = JSON.parse(readFileSync(file, "utf8"));
  if (typeof name === "string") packages.set(name, { dir, exports });
}

const isFile = (path) => existsSync(path) && statSync(path).isFile();
const toSource = (path) => [path, path.replace(/\.js$/, ".ts"), path.replace(/\.js$/, ".tsx"),
  path.replace(/\.mjs$/, ".mts"), `${path}.ts`, join(path, "index.ts")].find(isFile);

function workspaceSource(specifier) {
  for (const [name, { dir, exports }] of packages) {
    if (specifier !== name && !specifier.startsWith(`${name}/`)) continue;
    const subpath = `.${specifier.slice(name.length)}`;
    let target = subpath === "." && typeof exports === "string" ? exports : exports?.[subpath];
    while (target && typeof target === "object") target = target.import ?? target.default ?? target.types;
    const guess = typeof target === "string"
      ? join(dir, target.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts"))
      : join(dir, "src", subpath === "." ? "index.ts" : `${subpath.slice(2)}.ts`);
    return toSource(guess);
  }
}

function sourceFor(specifier, parent) {
  return specifier.startsWith(".") && parent
    ? toSource(resolve(dirname(parent), specifier))
    : workspaceSource(specifier);
}

function parse(file, text) {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
}

const typeNames = new Map();
function typesOnlyIn(file) {
  if (!/\.m?ts$/.test(file ?? "")) return new Set();
  if (typeNames.has(file)) return typeNames.get(file);
  const types = new Set();
  const values = new Set();
  for (const node of parse(file, readFileSync(file, "utf8")).statements) {
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const item of node.exportClause.elements) {
        (node.isTypeOnly || item.isTypeOnly ? types : values).add(item.name.text);
      }
    }
    if (!node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) types.add(node.name.text);
    else if (node.name && ts.isIdentifier(node.name)) values.add(node.name.text);
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) values.add(decl.name.text);
      }
    }
  }
  for (const name of values) types.delete(name);
  typeNames.set(file, types);
  return types;
}

function dropTypeImports(file, text) {
  const edits = [];
  const source = parse(file, text);
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const imports = node.importClause?.namedBindings;
    if (node.importClause?.isTypeOnly || !imports || !ts.isNamedImports(imports)) continue;
    const dependency = sourceFor(node.moduleSpecifier.text, file);
    const types = typesOnlyIn(dependency);
    const kept = imports.elements.filter((item) => item.isTypeOnly || !types.has((item.propertyName ?? item.name).text));
    if (kept.length !== imports.elements.length) {
      edits.push([imports.getStart(source), imports.end, `{ ${kept.map((item) => item.getText(source)).join(", ")} }`]);
    }
  }
  for (const [start, end, replacement] of edits.reverse()) text = text.slice(0, start) + replacement + text.slice(end);
  return text;
}

registerHooks({
  load(url, context, next) {
    if (!url.startsWith("file:") || !/\.m?ts$/.test(url) || url.includes("/node_modules/")) return next(url, context);
    const file = fileURLToPath(url);
    const text = readFileSync(file, "utf8");
    const source = dropTypeImports(file, text);
    return text === source ? next(url, context) : { format: "module-typescript", source, shortCircuit: true };
  },
  resolve(specifier, context, next) {
    const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : undefined;
    const file = sourceFor(specifier, parent);
    return file ? { url: pathToFileURL(file).href, shortCircuit: true } : next(specifier, context);
  },
});
