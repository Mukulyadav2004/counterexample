import ts from "typescript";

type Statement = { name?: string; params: number; first: number; last: number; text: string; exported: boolean; local: boolean };

function callable(expr: ts.Expression | undefined): ts.ArrowFunction | ts.FunctionExpression | undefined {
  while (expr && (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr))) expr = expr.expression;
  return expr && (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) ? expr : undefined;
}

function functionIn(node: ts.Statement): { name?: string; params: number } {
  if (ts.isFunctionDeclaration(node)) return { name: node.name?.text, params: node.parameters.length };
  if (!ts.isVariableStatement(node) || node.declarationList.declarations.length !== 1) return { params: 0 };
  const [{ name, initializer }] = node.declarationList.declarations;
  const fn = callable(initializer);
  return fn && ts.isIdentifier(name) ? { name: name.text, params: fn.parameters.length } : { params: 0 };
}

function statements(source: string) {
  const file = ts.createSourceFile("subject.ts", source, ts.ScriptTarget.Latest, true);
  const line = (position: number) => file.getLineAndCharacterOfPosition(position).line + 1;
  const list = file.statements.map((node): Statement => {
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    return { ...functionIn(node), first: line(node.getStart()), last: line(node.getEnd()), text: node.getFullText().trim(),
      exported: modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false,
      local: ts.isFunctionDeclaration(node) || ts.isVariableStatement(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) };
  });
  return { list, end: file.endOfFileToken.getFullText().trim() };
}

/** Where a function of a file starts and ends, how many parameters it has, and its text. */
export function functionSpan(source: string, fn: string) {
  const found = statements(source).list.filter(({ name }) => name === fn);
  return found.length === 1 ? found[0] : undefined;
}

/** Only the one function may change. It may get new helpers of its own, which nothing else can use yet. */
export function changedOutside(before: string, after: string, fn: string): string | undefined {
  const old = statements(before), next = statements(after);
  if (next.list.filter(({ name }) => name === fn).length !== 1) return "The function is gone or declared twice";
  const kept = old.list.filter(({ name }) => name !== fn);
  let position = 0;
  for (const statement of next.list) {
    if (statement.name === fn) continue;
    if (statement.text === kept[position]?.text) { position++; continue; }
    if (statement.exported || !statement.local) return "Something outside the function changed";
  }
  if (position !== kept.length || old.end !== next.end) return "Something outside the function changed";
  if (functionSpan(before, fn)?.exported !== functionSpan(after, fn)?.exported) return "The export of the function changed";
}
