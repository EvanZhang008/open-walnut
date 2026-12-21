/**
 * The session write label scan, shared by the label ratchet (tests/core/session-write-labels.test.ts)
 * and the two-pass guard (tests/core/session-section-rerun.test.ts): one list of the functions whose
 * first argument is a section's label (NAMES), one reader of their calls. A new wrapper that takes a
 * label goes in NAMES (and in the ratchet's PASS_ON), and both guards then read its callers: a call
 * that passes its caller's label on must sit in a function named in NAMES (or one of session-db's
 * own: whenFree, inLabelledSection), so a wrapper counted in PASS_ON alone is refused.
 *
 * It reads every file under src/ that names one of these functions, tracked or not, with its comments
 * and the insides of its strings blanked; a call with type arguments reads as any other call.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

/** A label: lowercase words joined by dots and dashes, short enough for a log field. */
export const LABEL = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/
export const LABEL_MAX = 48

/** The functions whose first argument is a section's label. session-db's whenFree is its own (other files have functions of that name). */
export const NAMES = ['transactionWhenFree', 'runLockedSessionRowJob', 'enterCallLabel']
export const SESSION_DB = 'src/core/session-db.ts'
/** The one place enterCallLabel is called: session-db's labelled section, with the label it was given. */
const ENTER_ALLOWED = new Set([SESSION_DB])
/** session-db's own functions that take a label and pass it on (not in NAMES: no other file calls them). */
const SESSION_DB_PASSERS = ['whenFree', 'inLabelledSection']

/** `around`: for a call that passes its caller's `label` on, the innermost named function it sits in. */
export interface Call { file: string; line: number; fn: string; arg: string; around?: string }

/** The innermost named function (a declaration, a method, a const holding one) around offset `at` of `text`. */
function namedFunctionAround(file: string, text: string, at: number): string | undefined {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  let found: string | undefined
  const visit = (n: ts.Node): void => {
    if (at < n.getStart(source) || at >= n.getEnd()) return
    const fn = ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n)
    if (fn) {
      const name = (n as ts.FunctionLikeDeclaration).name?.getText(source)
        ?? (ts.isVariableDeclaration(n.parent) ? n.parent.name.getText(source) : undefined)
      if (name) found = name
    }
    ts.forEachChild(n, visit)
  }
  visit(source)
  return found
}
export interface Scan { calls: Call[]; problems: string[] }

/**
 * The text with its comments and the insides of its strings, templates and regex literals turned
 * to spaces, line breaks kept: the same length, so an offset reads the same in both.
 */
export function blankCode(text: string): string {
  const out = text.split('')
  let i = 0
  const blankTo = (end: number): void => { for (let k = i; k < end && k < out.length; k++) if (out[k] !== '\n') out[k] = ' '; i = end }
  // Whether a `/` here starts a regex literal: after an operator, an opening bracket, a keyword or the start.
  const regexCanStart = (): boolean => {
    let k = i - 1
    while (k >= 0 && /\s/.test(text[k]!)) k--
    if (k < 0) return true
    if (/[(,=:[!&|?{};+\-*%<>~^]/.test(text[k]!)) return true
    const word = /\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/.exec(text.slice(Math.max(0, k - 10), k + 1))
    return word !== null
  }
  while (i < text.length) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === '/' && next === '/') { const end = text.indexOf('\n', i); blankTo(end < 0 ? text.length : end); continue }
    if (c === '/' && next === '*') { const end = text.indexOf('*/', i + 2); blankTo(end < 0 ? text.length : end + 2); continue }
    if (c === "'" || c === '"' || c === '`') {
      let k = i + 1
      while (k < text.length && text[k] !== c) { if (text[k] === '\\') k++; if (c !== '`' && text[k] === '\n') break; k++ }
      // The quotes stay: a literal reads as one, its inside blanked.
      i += 1
      blankTo(k)
      i = k + 1
      continue
    }
    if (c === '/' && regexCanStart()) {
      let k = i + 1
      let inClass = false
      while (k < text.length && text[k] !== '\n') {
        if (text[k] === '\\') { k += 2; continue }
        if (text[k] === '[') inClass = true
        else if (text[k] === ']') inClass = false
        else if (text[k] === '/' && !inClass) break
        k++
      }
      if (text[k] === '/') { i += 1; blankTo(k); i = k + 1; continue }
    }
    i++
  }
  return out.join('')
}

/** One file's label calls and what is wrong with them (see the file's header). */
export function scanSource(file: string, text: string): Scan {
  const code = blankCode(text)
  const calls: Call[] = []
  const problems: string[] = []
  const lineOf = (at: number): number => code.slice(0, at).split('\n').length
  const names = file === SESSION_DB ? [...NAMES, 'whenFree'] : NAMES
  // Import and export lists, and a dynamic import's destructuring (`const { name } = await import(...)`),
  // bind the names; a name taken under another one is a use the scan cannot follow.
  const lists: Array<[number, number]> = []
  for (const m of code.matchAll(/\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*(?:from\b)?|\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    lists.push([m.index!, m.index! + m[0].length])
    for (const alias of (m[1] ?? m[2]!).matchAll(new RegExp(`\\b(${names.join('|')})\\s*(?:\\bas\\s+|:\\s*)(\\w+)`, 'g'))) {
      problems.push(`${file}:${lineOf(m.index!)} ${alias[1]} taken as ${alias[2]}: the scan reads calls by name, use the name`)
    }
  }
  for (const hit of code.matchAll(new RegExp(`(?<![\\w$])(${names.join('|')})\\b`, 'g'))) {
    const at = hit.index!
    if (lists.some(([a, b]) => at >= a && at < b)) continue
    const fn = hit[1]!
    // The definitions.
    if (/\bfunction\s*$/.test(code.slice(Math.max(0, at - 30), at))) continue
    const call = /^\s*(?:<[^>()]*(?:<[^>()]*>[^>()]*)*>)?\s*\(/.exec(code.slice(at + fn.length))
    const line = lineOf(at)
    if (!call) {
      problems.push(`${file}:${line} ${fn} used as a value (a variable, .call, .bind or a callback): call it by name with a literal label`)
      continue
    }
    const argAt = at + fn.length + call[0].length
    const literal = /^\s*('[^'\n]*')\s*,/.exec(text.slice(argAt))
    const name = /^\s*([A-Za-z_$][\w$]*)\s*[,)]/.exec(text.slice(argAt))
    const arg = literal?.[1] ?? name?.[1] ?? text.slice(argAt).split(/[,)\n]/)[0]!.trim()
    if (fn === 'enterCallLabel' && !ENTER_ALLOWED.has(file)) {
      problems.push(`${file}:${line} enterCallLabel(${arg}) outside session-db's labelled section: give the section a label through transactionWhenFree`)
      continue
    }
    if (!literal && !name) {
      problems.push(`${file}:${line} ${fn}(${arg}, ...) builds its label: pass a literal, ${fn}('area.what', ...)`)
      continue
    }
    calls.push({ file, line, fn, arg, ...(arg === 'label' ? { around: namedFunctionAround(file, text, at) ?? '(none)' } : {}) })
  }
  return { calls, problems }
}

/** The labels of all the calls: form, length, unique, and the pass-ons per file. */
export function judgeCalls(calls: Call[], passOn: Record<string, number>): string[] {
  const problems: string[] = []
  const literal = calls.filter((c) => c.arg.startsWith("'"))
  const passed = calls.filter((c) => !c.arg.startsWith("'"))
  for (const c of literal) {
    const label = c.arg.slice(1, -1)
    if (!LABEL.test(label) || label.length > LABEL_MAX) problems.push(`${c.file}:${c.line} ${c.arg} is not a label ('area.what', at most ${LABEL_MAX})`)
  }
  for (const c of passed) if (c.arg !== 'label') problems.push(`${c.file}:${c.line} ${c.fn}(${c.arg}, ...) needs a literal label first: ${c.fn}('area.what', ...)`)
  // A pass-on sits in a function that takes a label itself, and that function's callers are read: it is in NAMES.
  for (const c of passed) {
    if (c.arg !== 'label' || c.around === undefined) continue
    const known = NAMES.includes(c.around) || (c.file === SESSION_DB && SESSION_DB_PASSERS.includes(c.around))
    if (!known) problems.push(`${c.file}:${c.line} ${c.fn}(label, ...) passes on the label ${c.around} takes: add ${c.around} to NAMES, so its callers are read`)
  }
  const counts: Record<string, number> = {}
  for (const c of passed) if (c.arg === 'label') counts[c.file] = (counts[c.file] ?? 0) + 1
  for (const file of new Set([...Object.keys(counts), ...Object.keys(passOn)])) {
    if ((counts[file] ?? 0) !== (passOn[file] ?? 0)) problems.push(`${file}: ${counts[file] ?? 0} calls pass a label on, PASS_ON says ${passOn[file] ?? 0}`)
  }
  const seen = new Map<string, string>()
  for (const c of literal) {
    const at = `${c.file}:${c.line}`
    if (seen.has(c.arg)) problems.push(`${c.arg} at ${seen.get(c.arg)} and ${at}`)
    else seen.set(c.arg, at)
  }
  return problems
}

/** Every file under `root`/src that names one of the functions, tracked or not, scanned. */
export function scanTree(root: string): Scan {
  let out = ''
  try {
    out = execFileSync('git', ['grep', '-l', '--untracked', '-E', `\\b(${NAMES.join('|')})\\b`, '--', 'src'], { cwd: root, encoding: 'utf8' })
  } catch (err) {
    // git grep exits 1 when nothing matches.
    if ((err as { status?: number }).status !== 1) throw err
  }
  const all: Scan = { calls: [], problems: [] }
  for (const file of out.split('\n').filter(Boolean)) {
    const s = scanSource(file, fs.readFileSync(path.join(root, file), 'utf8'))
    all.calls.push(...s.calls)
    all.problems.push(...s.problems)
  }
  return all
}

/** The labels the literal calls in `scan` pass (a pass-on of the caller's own label is not one). */
export function literalLabels(scan: Scan): string[] {
  return [...new Set(scan.calls.filter((c) => c.arg.startsWith("'")).map((c) => c.arg.slice(1, -1)))].sort()
}
