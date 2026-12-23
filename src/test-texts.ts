import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

const maxLength = 6000;
const maxFiles = 4;
type TestFile = { path: string; text: string };

function* testFiles(folder: string): Iterable<string> {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory() && !/^(?:node_modules|dist|\..*)$/.test(entry.name)) yield* testFiles(path);
    else if (entry.isFile() && /\.(?:test|spec)\.m?ts$/.test(entry.name)) yield path;
  }
}

function joined(node: ts.CallExpression): string | undefined {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "join" || !ts.isArrayLiteralExpression(callee.expression)) return;
  const parts = callee.expression.elements.map(constant);
  const separator = node.arguments.length === 1 ? constant(node.arguments[0]) : undefined;
  if (separator === undefined || parts.some((part) => part === undefined)) return;
  return parts.join(separator);
}

function constant(node: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isCallExpression(node)) return joined(node);
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return;
  const left = constant(node.left), right = constant(node.right);
  return left === undefined || right === undefined ? undefined : left + right;
}

// Texts of at least two lines, written with \n. A test of the project knows what its functions read.
export function textsIn(source: string): string[] {
  const texts = new Set<string>();
  const visit = (node: ts.Node) => {
    const text = ts.isExpression(node) ? constant(node) : undefined;
    if (text === undefined) return void ts.forEachChild(node, visit);
    if (text.length <= maxLength && !text.includes("\r") && text.split("\n").filter((line) => line.trim()).length > 1) texts.add(text);
  };
  visit(ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest));
  return [...texts];
}

function packageFolder(file: string, repoDir: string): string {
  for (let dir = dirname(file); dir.length > repoDir.length; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
  }
  return repoDir;
}

export function createTestTexts(repoDir: string) {
  const folders = new Map<string, TestFile[]>();
  const texts = new Map<string, string[]>();
  return (file: string, fn: string): string[] => {
    const folder = packageFolder(file, repoDir);
    let tests = folders.get(folder);
    if (!tests) folders.set(folder, tests = Array.from(testFiles(folder), (path) => ({ path, text: readFileSync(path, "utf8") })));
    const name = new RegExp(String.raw`(?<![\w$])${fn.replaceAll("$", String.raw`\$`)}(?![\w$])`);
    const found = tests.filter(({ text }) => text.includes(fn) && name.test(text)).slice(0, maxFiles).flatMap(({ path, text }) => {
      if (!texts.has(path)) texts.set(path, textsIn(text));
      return texts.get(path)!;
    });
    return [...new Set(found)];
  };
}
