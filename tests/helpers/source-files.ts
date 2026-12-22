/**
 * The repo's source, read once per test file, for guards that scan it ("every caller of X
 * does Y"). Each file is read in parallel and kept as it is on disk (`text`), and with its
 * comments stripped once asked for (`code`), so a guard asks any number of questions of it for
 * the price of one read.
 *
 * Why not a loop of readFileSync per question: a scan of src/ and web/src/ is about 4,500
 * files, and on a loaded machine each synchronous read waits its turn (2026-11-15, load 110:
 * 28 s for one sequential pass, 2.6 s for the same files read in parallel). A guard that scanned
 * five times read them five times and ran out its 15 s.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface SourceSet {
  /** Every .ts/.tsx file under the dirs, repo-relative with forward slashes, sorted. */
  readonly files: readonly string[]
  /** A file's text with block and line comments removed. */
  code(rel: string): string
  /** A file's text as it is on disk, comments kept (for a guard that hands it to a parser). */
  text(rel: string): string
  /** The files whose comment-free text matches `re`, sorted. */
  filesWith(re: RegExp): string[]
}

async function walk(root: string, dir: string): Promise<string[]> {
  const entries = await fs.promises.readdir(path.join(root, dir), { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (e) => {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) return walk(root, rel)
    return /\.(ts|tsx)$/.test(e.name) ? [rel] : []
  }))
  return nested.flat()
}

/** Comments out, as the guards read the source: a word in a comment is no call. */
export function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * Read `dirs` under `root` once, in parallel. A file asked for outside them is read (once) on
 * demand. A file's comment-free text is made the first time it is asked for, then kept.
 */
export async function loadSources(root: string, dirs: readonly string[]): Promise<SourceSet> {
  const files = (await Promise.all(dirs.map((d) => walk(root, d)))).flat().sort()
  const raw = new Map<string, string>()
  const stripped = new Map<string, string>()
  // At most READERS files open at once: a box whose open-file limit is 256 or 1024 never sees EMFILE.
  const READERS = 64
  let next = 0
  await Promise.all(Array.from({ length: Math.min(READERS, files.length) }, async () => {
    while (next < files.length) {
      const rel = files[next++]!
      raw.set(rel, await fs.promises.readFile(path.join(root, rel), 'utf8'))
    }
  }))
  const text = (rel: string): string => {
    let t = raw.get(rel)
    if (t === undefined) raw.set(rel, t = fs.readFileSync(path.join(root, rel), 'utf8'))
    return t
  }
  const code = (rel: string): string => {
    let t = stripped.get(rel)
    if (t === undefined) stripped.set(rel, t = stripComments(text(rel)))
    return t
  }
  return { files, code, text, filesWith: (re) => files.filter((f) => re.test(code(f))) }
}

/**
 * The body of `fn` in `text`: a function, a method or an arrow bound to a const. From the first
 * `{` after its parameter list and return type to the brace that closes it.
 */
export function functionBody(text: string, fn: string): string | null {
  const span = functionBodySpan(text, fn)
  return span ? text.slice(span[0], span[1]) : null
}

/** Where functionBody's body is in `text`: [the `{`, after the `}`], or null. */
export function functionBodySpan(text: string, fn: string): [number, number] | null {
  const def = new RegExp(
    `^[ \\t]*(?:export\\s+)?(?:(?:private|public|protected|static)\\s+)*(?:async\\s+)?`
    + `(?:function\\s+${fn}\\b|${fn}\\s*(?=[(<])|const\\s+${fn}\\s*=\\s*(?:async\\s*)?(?=\\())`,
    'gm',
  )
  for (let m = def.exec(text); m; m = def.exec(text)) {
    let i = m.index + m[0].length
    // The parameter list.
    while (i < text.length && text[i] !== '(') i++
    let depth = 0
    for (; i < text.length; i++) {
      if (text[i] === '(') depth++
      else if (text[i] === ')' && --depth === 0) { i++; break }
    }
    // A definition goes on to its body or its return type; a call statement (`  name(a, b)`
    // at the start of a line) goes on to anything else, and is skipped.
    const next = text.slice(i).match(/^\s*(\S)/)?.[1]
    if (next !== '{' && next !== ':' && !(next === '=' && /^\s*=>/.test(text.slice(i)))) continue
    return bodySpanFrom(text, i)
  }
  return null
}

/** From after a parameter list: past the return type to the body's `{`, then to its close. */
function bodySpanFrom(text: string, from: number): [number, number] | null {
  let i = from
  let depth = 0
  // The return type (it may hold braces inside <> or ()), up to the body's `{`.
  let angle = 0
  let paren = 0
  for (; i < text.length; i++) {
    const c = text[i]
    if (c === '=' && text[i + 1] === '>') { i++; continue }
    if (c === '<') angle++
    else if (c === '>') angle--
    else if (c === '(') paren++
    else if (c === ')') paren--
    else if (c === '{' && angle === 0 && paren === 0) break
  }
  const start = i
  depth = 0
  for (; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return [start, i + 1]
  }
  return null
}

/**
 * A file's code without its comments, read line by line (a comment naming a call is not a call):
 * whole comment lines, and a `//` comment at the end of a line of code (outside a string on that
 * line). Unlike stripComments it never takes a `/*` inside a string ('/api/*') for a comment's start.
 */
export function lineCode(text: string): string {
  return text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '').split('\n').map(withoutEndComment).join('\n')
}

/** `line` up to a `//` that is not inside a quoted string on it. */
export function withoutEndComment(line: string): string {
  let quote: string | null = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '/' && line[i + 1] === '/' && (i === 0 || /[\s;,)}\]]/.test(line[i - 1]!))) return line.slice(0, i)
  }
  return line
}
