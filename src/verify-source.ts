import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { expandFolders, type TargetConfig } from "./config.ts";
import type { Suspect } from "./run-worker.ts";
import { countOf } from "./verify-replay.ts";

export type Affected = { function: string; file: string };
export type Group = { suspect: Suspect; alsoAffects: Affected[]; callers: number; private: boolean };
type Source = { names: Set<string>; imports: Set<string> };

const sensitive = /redact|mask|secret|token|credential/i;
const testFolder = /^(?:__tests?__|__fixtures?__|tests?|fixtures?|node_modules)$/i;
const testFile = /(?:(?:^|[._-])(?:test|spec|fixtures?)[._-]|\.d\.[cm]?ts$)/i;

export function isPrivate(file: string, fn: string) { return sensitive.test(file) || sensitive.test(fn); }

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !testFolder.test(entry.name)) yield* sourceFiles(path);
    if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path) && !testFile.test(entry.name)) yield path;
  }
}

function workspacePaths(repo: string, config: TargetConfig) {
  const paths: Record<string, string[]> = Object.create(null);
  for (const dir of expandFolders(repo, config.workspaces)) {
    const manifest = ts.sys.readFile(join(dir, "package.json"));
    if (!manifest) continue;
    const { name, exports } = JSON.parse(manifest);
    if (typeof name !== "string") continue;
    paths[name] = [join(dir, "src/index")];
    paths[`${name}/*`] = [join(dir, "src/*")];
    const entries = exports && typeof exports === "object" && !Object.keys(exports).some((key) => key.startsWith("."))
      ? [[".", exports]] : typeof exports === "object" && exports ? Object.entries(exports) : [[".", exports]];
    for (const [key, value] of entries) {
      let entry: unknown = value;
      while (entry && typeof entry === "object") {
        const conditions = entry as Record<string, unknown>;
        entry = conditions.import ?? conditions.default ?? conditions.types;
      }
      if (typeof entry === "string" && key.startsWith(".")) {
        paths[`${name}${key.slice(1)}`] = [join(dir, entry.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts"))];
      }
    }
  }
  return paths;
}

function scan(file: string, repo: string, resolveImport: (specifier: string, file: string) => string | undefined): Source {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  const imports = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) names.add(node.text);
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) ? node.moduleReference.expression
      : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === "require")
        ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const imported = resolveImport(specifier.text, file);
      if (imported) imports.add(relative(repo, imported));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { names, imports };
}

const indexes = new Map<string, Map<string, Source>>();

function buildIndex(repo: string, config: TargetConfig) {
  const options: ts.CompilerOptions = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true, paths: workspacePaths(repo, config) };
  const cache = ts.createModuleResolutionCache(repo, (file) => file, options);
  const resolveImport = (specifier: string, file: string) =>
    ts.resolveModuleName(specifier, file, options, ts.sys, cache).resolvedModule?.resolvedFileName;
  const files = new Set(expandFolders(repo, config.sources).flatMap((dir) => [...sourceFiles(dir)]));
  return new Map([...files].map((file) => [relative(repo, file), scan(file, repo, resolveImport)]));
}

function related(a: Suspect, b: Suspect, sources: Map<string, Source>) {
  return a.file !== b.file && a.rule === b.rule && countOf(a.input) === countOf(b.input)
    && sources.get(a.file)?.imports.has(b.file) === true;
}

function componentGroups(suspects: Suspect[], sources: Map<string, Source>) {
  const remaining = new Set(suspects);
  const components: Suspect[][] = [];
  for (const suspect of remaining) {
    const component = [suspect];
    remaining.delete(suspect);
    for (const member of component) {
      for (const other of remaining) {
        if (!related(member, other, sources) && !related(other, member, sources)) continue;
        remaining.delete(other);
        component.push(other);
      }
    }
    components.push(component);
  }
  return components;
}

function countCallers(sources: Map<string, Pick<Source, "names">>, ownFile: string, fn: string) {
  let count = 0;
  for (const [file, source] of sources) if (file !== ownFile && source.names.has(fn)) count++;
  return count;
}

export function indexCallers(repo: string, config: Pick<TargetConfig, "sources">) {
  const files = new Set(expandFolders(repo, config.sources).flatMap((dir) => [...sourceFiles(dir)]));
  const sources = new Map([...files].map((file) => [relative(repo, file), scan(file, repo, () => undefined)]));
  return (file: string, fn: string) => countCallers(sources, relative(repo, resolve(repo, file)), fn);
}

export function groupFindings(repo: string, config: TargetConfig, suspects: Suspect[]): Group[] {
  if (!suspects.length) return [];
  repo = resolve(repo);
  const key = JSON.stringify([repo, config.sources, config.workspaces]);
  let sources = indexes.get(key);
  if (!sources) {
    sources = buildIndex(repo, config);
    indexes.set(key, sources);
  }
  const unique = new Map<string, Suspect>();
  for (const suspect of suspects) {
    const file = relative(repo, resolve(repo, suspect.file));
    const key = JSON.stringify([file, suspect.fn, suspect.rule, countOf(suspect.input)]);
    if (!unique.has(key)) unique.set(key, { ...suspect, file });
  }
  return componentGroups([...unique.values()], sources).map((members) => {
    const sorted = members.sort((a, b) => a.file.localeCompare(b.file) || a.fn.localeCompare(b.fn));
    const suspect = sorted.find((a) => !sorted.some((b) => related(a, b, sources))) ?? sorted[0];
    const callers = countCallers(sources, suspect.file, suspect.fn);
    return { suspect, callers, private: sorted.some(({ file, fn }) => isPrivate(file, fn)),
      alsoAffects: sorted.filter((member) => member !== suspect).map(({ file, fn }) => ({ file, function: fn })) };
  });
}
