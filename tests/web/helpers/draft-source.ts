/**
 * The storage reads and writes of draft keys in web/src, found by what each call does, for the
 * draft guards (draft-box-reader-guard, draft-key-writers-guard).
 *
 * A call is a read (`readDraft(`, `readDraftJson(`, `localStorage.getItem(` or any Storage's,
 * `rawLocalStorage.get(`) or a write (`localStorage.setItem(` or any Storage's, `rawLocalStorage.set(`). A `readDraft` call reads a draft by
 * definition; any other call counts when its key is a draft key as the source writes it: the
 * expression names a draft (`draftKey`, `sessionDraftKey(id)`, a `draft:` literal), or is a name the
 * same file sets from one (`const key = draftKeyRef.current`). What this cannot see: a key handed in
 * under a neutral name from another file (a function's `key` parameter). The write door covers those
 * at run time (drafts.ts onWrite: every raw write of a draft key is a new revision), and the
 * behaviour tests cover the boxes' reads.
 */
import fs from 'node:fs'
import path from 'node:path'

export const WEB_SRC = path.resolve(__dirname, '../../../web/src')

export interface SourceFile { rel: string; src: string }

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(p)
  }
  return out
}

export function webSources(): SourceFile[] {
  return walk(WEB_SRC).map((f) => ({ rel: path.relative(WEB_SRC, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }))
}

/** The first argument of the call whose `(` is at `open`, as written (comments left in). */
function firstArg(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return src.slice(open + 1, i).trim() }
    else if (c === ',' && depth === 1) return src.slice(open + 1, i).trim()
  }
  return ''
}

const NAMES_DRAFT = /draft/i

/** Names the file sets from a draft-key expression (one step: `const k = draftKeyRef.current`). */
function draftAliases(src: string): Set<string> {
  const out = new Set<string>()
  for (const m of src.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*([^;\n]+)/g)) if (NAMES_DRAFT.test(m[2]!)) out.add(m[1]!)
  return out
}

export interface StorageCall { rel: string; call: string; key: string }

// A Storage handed in counts as localStorage (`store.getItem`: draft-column-persist, thread-stack-persist).
const READS = /\b(readDraftJson|readDraft|[\w$]*(?:[Ss]torage|[Ss]tore)\.getItem|rawLocalStorage\.get)(?:<[^()]*?>)?\(/g
const WRITES = /\b([\w$]*(?:[Ss]torage|[Ss]tore)\.setItem|rawLocalStorage\.set)\(/g

function calls(files: SourceFile[], re: RegExp, always: (call: string) => boolean): StorageCall[] {
  const out: StorageCall[] = []
  for (const { rel, src } of files) {
    const aliases = draftAliases(src)
    for (const m of src.matchAll(re)) {
      // Not a declaration (`export function readDraft(`) nor a member of another name (`x.readDraft(`).
      const before = src.slice(Math.max(0, m.index! - 9), m.index!)
      if (/function\s*$/.test(before) || /[\w$]\.$/.test(before) && !m[1]!.includes('.')) continue
      const key = firstArg(src, m.index! + m[0].length - 1).replace(/\s+/g, ' ')
      const draftKey = always(m[1]!) || NAMES_DRAFT.test(key) || aliases.has(key)
      if (draftKey) out.push({ rel, call: m[1]!, key })
    }
  }
  return out
}

/** Every read of a draft key's stored words, other than shownDraft. */
export const draftReads = (files: SourceFile[]) => calls(files, READS, (c) => c === 'readDraft' || c === 'readDraftJson')
/** Every raw write of a draft key (writeDraft is the door, and not listed). */
export const draftWrites = (files: SourceFile[]) => calls(files, WRITES, () => false)
/** Every write that skips the write mirror (and so the write door) whatever its key. */
export const unmirroredWrites = (files: SourceFile[]) => calls(files, /\b(rawLocalStorage\.set)\(/g, () => true)

/** `file → key expression → count`, the shape the guards list. */
export function tally(list: StorageCall[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  for (const c of list) { const f = (out[c.rel] ??= {}); f[c.key] = (f[c.key] ?? 0) + 1 }
  return out
}
