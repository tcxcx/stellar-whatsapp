import { expect, test } from 'bun:test';
import ts from 'typescript';

/** `helper` used by a drawing function that stands above it in the file. */
function usedTooEarly(path: string, text: string) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declared = new Map<string, number>();
  const worklets: ts.Node[] = [];
  const isWorklet = (node: ts.Node | undefined): node is ts.FunctionLikeDeclaration =>
    node !== undefined &&
    (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)) &&
    node.body !== undefined &&
    ts.isBlock(node.body) &&
    /^(['"])worklet\1/.test(node.body.statements[0]?.getText(file) ?? '');
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      declared.set(statement.name.text, statement.pos);
      if (isWorklet(statement)) worklets.push(statement);
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name)) declared.set(name.text, statement.pos);
      if (isWorklet(initializer)) worklets.push(statement);
    }
  }
  const early = new Set<string>();
  for (const worklet of worklets) {
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node)) return visit(node.expression);
      if (ts.isPropertyAssignment(node)) return visit(node.initializer);
      if (ts.isTypeNode(node)) return;
      if (ts.isIdentifier(node) && (declared.get(node.text) ?? 0) > worklet.pos)
        early.add(`${path}: ${node.text}`);
      ts.forEachChild(node, visit);
    };
    visit(worklet);
  }
  return [...early];
}

test('a drawing function only uses what stands above it, because its helpers are copied when the file loads', async () => {
  const paths = [...new Bun.Glob('**/*.{ts,tsx}').scanSync(import.meta.dir)];
  const early = await Promise.all(
    paths.map(async (path) =>
      usedTooEarly(path, await Bun.file(`${import.meta.dir}/${path}`).text())
    )
  );
  expect(early.flat()).toEqual([]);
});

test('that check notices a helper that stands below', () => {
  const text = `function draw() { 'worklet'; return half(4); }\nconst half = (n) => { 'worklet'; return n / 2; };`;
  expect(usedTooEarly('sample.ts', text)).toEqual(['sample.ts: half']);
});
