/**
 * Finds who asks a shared comparison of two texts ("do these say the same?"). word-judge-scan.ts sees the function that
 * folds and compares, not the one that calls it from another file: a new caller judges by words all the same.
 * Used by tests/core/no-word-judging-calls-ratchet.test.ts.
 */
import ts from 'typescript'

/** The callers in one file, `<file>#<top-level name> <comparison>`, each once. A name counts where the file imports it or declares it at its top. */
export function wordJudgeCallsIn(file: string, text: string, comparisons: ReadonlySet<string>): string[] {
  if (![...comparisons].some((name) => text.includes(name))) return []
  const sf = ts.createSourceFile(file, text, { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone }, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  /** What the file calls each comparison: its own name, or the one it imports it under. */
  const known = new Map<string, string>()
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
      for (const e of st.importClause.namedBindings.elements) {
        const from = (e.propertyName ?? e.name).text
        if (comparisons.has(from)) known.set(e.name.text, from)
      }
    }
    for (const name of declaredBy(st)) if (comparisons.has(name)) known.set(name, name)
  }
  const found = new Set<string>()
  if (!known.size) return []
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) continue
    const visit = (n: ts.Node, owner: string): void => {
      if (ts.isVariableStatement(st) && ts.isVariableDeclaration(n) && st.declarationList.declarations.includes(n) && ts.isIdentifier(n.name)) owner = n.name.text
      // Called, or handed on to be called: list.some(says).
      const asked = ts.isCallExpression(n) ? [n.expression, ...n.arguments].filter(ts.isIdentifier) : []
      for (const { text: name } of asked) if (known.has(name) && known.get(name) !== owner) found.add(`${file}#${owner} ${known.get(name)}`)
      ts.forEachChild(n, (c) => visit(c, owner))
    }
    visit(st, ts.isVariableStatement(st) ? '?' : declaredBy(st)[0] ?? '?')
  }
  return [...found]
}

/** The names a statement at the top of a file declares. */
function declaredBy(st: ts.Statement): string[] {
  if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) return [st.name.text]
  return ts.isVariableStatement(st) ? st.declarationList.declarations.flatMap((d) => ts.isIdentifier(d.name) ? [d.name.text] : []) : []
}
