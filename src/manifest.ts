import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expandFolders, type TargetConfig } from "./config.ts";

export type Target = { file: string; fn: string; param: "string" | "unknown"; limits: number[] };
type Callable = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

const omittedFolder = /^(?:__(?:tests?|fixtures?)__|tests?|fixtures?|node_modules)$/i;
const omittedFile = /\.(?:test|spec|fixtures?|d)\./i;
const reactHook = /^use[A-Z]/;

function* sourceFiles(folder: string): Iterable<string> {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory() && !omittedFolder.test(entry.name)) yield* sourceFiles(path);
    if (entry.isFile() && /\.m?ts$/.test(path) && !omittedFile.test(entry.name)) yield path;
  }
}

function unwrapType(type: ts.TypeNode | undefined): ts.TypeNode | undefined {
  while (type && ts.isParenthesizedTypeNode(type)) type = type.type;
  return type;
}

function parameter(fn: Callable): Target["param"] | undefined {
  if (!fn.body || fn.asteriskToken || fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return;
  const params = fn.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"));
  const [first, ...rest] = params;
  if (!first || first.questionToken || first.initializer || first.dotDotDotToken) return;
  if (rest.some((p) => !p.questionToken && !p.initializer && !optionalRest(p))) return;
  const kind = unwrapType(first.type)?.kind;
  if (kind === ts.SyntaxKind.StringKeyword) return "string";
  if (kind === ts.SyntaxKind.UnknownKeyword) return "unknown";
}

function optionalRest(p: ts.ParameterDeclaration): boolean {
  if (!p.dotDotDotToken) return false;
  const type = unwrapType(p.type);
  return !type || ts.isArrayTypeNode(type);
}

function unwrapExpression(expr: ts.Expression | undefined): ts.Expression | undefined {
  while (expr && (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr))) {
    expr = expr.expression;
  }
  return expr;
}

function limitsIn(source: ts.SourceFile): number[] {
  const limits = new Set<number>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const decl of statement.declarationList.declarations) {
      const expr = unwrapExpression(decl.initializer);
      if (!expr || !ts.isNumericLiteral(expr)) continue;
      const n = Number(expr.text);
      if (Number.isInteger(n) && n >= 4 && n <= 20_000) limits.add(n);
    }
  }
  return [...limits];
}

function* declaredFunctions(node: ts.Statement): Iterable<[string, Callable]> {
  if (ts.isFunctionDeclaration(node)) yield [node.name?.text ?? "default", node];
  if (!ts.isVariableStatement(node)) return;
  for (const decl of node.declarationList.declarations) {
    if (!ts.isIdentifier(decl.name)) continue;
    const expr = unwrapExpression(decl.initializer);
    if (expr && (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr))) yield [decl.name.text, expr];
  }
}

function* localExports(node: ts.Statement): Iterable<[string, string]> {
  if (ts.isExportAssignment(node) && !node.isExportEquals && ts.isIdentifier(node.expression)) {
    yield ["default", node.expression.text];
  }
  if (!ts.isExportDeclaration(node) || node.moduleSpecifier || node.isTypeOnly) return;
  if (!node.exportClause || !ts.isNamedExports(node.exportClause)) return;
  for (const specifier of node.exportClause.elements) {
    if (!specifier.isTypeOnly) yield [specifier.name.text, (specifier.propertyName ?? specifier.name).text];
  }
}

export function targetsIn(file: string): Target[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const limits = limitsIn(source);
  const locals = new Map<string, Target["param"]>();
  const exports = new Map<string, string>();
  for (const node of source.statements) {
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    const exported = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    for (const [name, fn] of declaredFunctions(node)) {
      const param = parameter(fn);
      if (!param || reactHook.test(name)) continue;
      locals.set(name, param);
      if (exported) exports.set(isDefault ? "default" : name, name);
    }
    for (const [exported, local] of localExports(node)) exports.set(exported, local);
  }
  return [...exports].flatMap(([fn, local]) => {
    const param = locals.get(local);
    return param && !reactHook.test(fn) ? [{ file, fn, param, limits }] : [];
  });
}

export function listTargets(repoDir: string, config: Pick<TargetConfig, "sources">): Target[] {
  const files = new Set(expandFolders(repoDir, config.sources).flatMap((folder) => [...sourceFiles(folder)]));
  return [...files].sort((a, b) => a < b ? -1 : a > b ? 1 : 0).flatMap(targetsIn);
}
