/**
 * The scanner behind tests/providers/whole-state-writes-ratchet.test.ts: every call in a source
 * text that writes a file as a whole (not an append), and how:
 *
 *   in-place       the file is written where it stands. A writeFile truncates it and then writes,
 *                  so a reader, or the next process after this one was killed between the two,
 *                  finds it empty or cut. A copy over it, a truncate, a write stream and an open
 *                  with a truncating flag are the same.
 *   temp-renamed   the file written is a temp that the same function then renames into place: a
 *                  reader finds the last whole content or the new one.
 *
 * A call counts by its name, whatever it is called on (fs, fs.promises, fs/promises, a file
 * handle, an fs handed in): writeFile, copyFile, truncate, ftruncate (and their Sync forms),
 * createWriteStream, and open / openSync with a literal flag that truncates ('w', 'w+', 'wx',
 * 'wx+', or O_TRUNC). An append (`flag: 'a'`, `flags: 'a'`, an open for append) is not one.
 * What it cannot see: an open whose flag is not a literal (a wrapper that takes it as an argument),
 * and a write a shell makes (a `>` in a script's text).
 */
import ts from 'typescript'

export interface WholeFileWrite {
  line: number
  /** The callee as written (`fs.promises.writeFile`). */
  call: string
  /** The file written, as written (`f.meta`). */
  target: string
  how: 'in-place' | 'temp-renamed'
}

const WRITERS = new Set(['writeFile', 'writeFileSync', 'copyFile', 'copyFileSync', 'truncate', 'truncateSync', 'ftruncate', 'ftruncateSync', 'createWriteStream'])
const OPENS = new Set(['open', 'openSync'])
const RENAMES = new Set(['rename', 'renameSync'])
const TRUNCATING_FLAG = /^(?:w|w\+|wx|wx\+|xw|xw\+)$/
const APPEND_FLAG = /^(?:a|a\+|ax|ax\+|xa|xa\+|as|as\+)$/

/** What a file's named imports from node:fs and node:fs/promises are called there: `{ writeFileSync as wf }` reads wf as writeFileSync. */
function fsImportNames(sf: ts.SourceFile): Map<string, string> {
  const names = new Map<string, string>()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !/^(node:)?fs(\/promises)?$/.test(st.moduleSpecifier.text)) continue
    const named = st.importClause?.namedBindings
    if (named && ts.isNamedImports(named)) for (const el of named.elements) names.set(el.name.text, (el.propertyName ?? el.name).text)
  }
  return names
}

/** The literal `flag` (or `flags`) an options object names; null when it names none, or not as a literal. */
function optionsFlag(arg: ts.Expression | undefined): string | null {
  if (!arg || !ts.isObjectLiteralExpression(arg)) return null
  for (const p of arg.properties) {
    if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && (p.name.text === 'flag' || p.name.text === 'flags') && ts.isStringLiteralLike(p.initializer)) return p.initializer.text
  }
  return null
}

export function wholeFileWrites(text: string, name = 'x.ts'): WholeFileWrite[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  const imported = fsImportNames(sf)
  const calleeName = (e: ts.Expression): string | null =>
    ts.isIdentifier(e) ? imported.get(e.text) ?? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null
  const out: WholeFileWrite[] = []
  /** The function a node is in (the whole file for a top-level one): where its rename is looked for. */
  const scopeOf = (n: ts.Node): ts.Node => {
    for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return p
    return sf
  }
  const renamedIn = (scope: ts.Node, target: string, after: number): boolean => {
    let hit = false
    const walk = (n: ts.Node): void => {
      if (hit) return
      if (ts.isCallExpression(n) && n.getStart() > after && RENAMES.has(calleeName(n.expression) ?? '') && n.arguments[0]?.getText() === target) { hit = true; return }
      ts.forEachChild(n, walk)
    }
    walk(scope)
    return hit
  }
  const walk = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = calleeName(n.expression)
      let target: ts.Expression | undefined
      if (callee && WRITERS.has(callee)) {
        // The options of a write come last: after the file and its data, or after a stream's file.
        const flag = optionsFlag(n.arguments[n.arguments.length - 1])
        if (!(flag !== null && APPEND_FLAG.test(flag))) target = n.arguments[callee.startsWith('copyFile') ? 1 : 0]
      } else if (callee && OPENS.has(callee)) {
        const flags = n.arguments[1]
        const literal = flags && ts.isStringLiteralLike(flags) ? flags.text : null
        if ((literal !== null && TRUNCATING_FLAG.test(literal)) || (flags && /\bO_TRUNC\b/.test(flags.getText()))) target = n.arguments[0]
      }
      if (target) {
        const t = target.getText()
        out.push({
          line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, call: n.expression.getText(), target: t,
          how: renamedIn(scopeOf(n), t, n.getStart()) ? 'temp-renamed' : 'in-place',
        })
      }
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}
