/**
 * The check behind home-growth.test.ts, on any list of entries, any table and any source, so the
 * test can prove it fails on made-up ones. Pure: it returns one line per thing that is wrong,
 * each naming the entry and what to write.
 */
import path from 'node:path'
import type { DataClass } from '../../../../src/core/home-manifest/index.js'
import { lineCode } from '../../../helpers/source-files.js'
import type { GrowthTable } from './types.js'

export interface EntryLike { id: string; class: DataClass }

export interface SourceLike {
  /** Every source file, relative to the repository root. */
  readonly files: readonly string[]
  text(file: string): string
}

const TABLES = 'tests/core/home-manifest/growth/'

const count = (text: string, re: RegExp): number => text.match(re)?.length ?? 0

/** `symbol` declared in `code`: a function, a const, a class, or a method with its body. */
function declarations(code: string, symbol: string): number {
  const named = new RegExp(`\\b(?:function\\*?|const|let|class)\\s+${symbol}\\b`, 'g')
  const method = new RegExp(`^\\s*(?:(?:private|public|protected|static)\\s+)*(?:async\\s+)?${symbol}\\([^\\n]*\\{\\s*$`, 'gm')
  return count(code, named) + count(code, method)
}

/** Code that only names a symbol to bring it in or hand it on: neither runs it. */
const withoutImports = (code: string): string => code
  .replace(/^\s*import\b[^;()]*?\bfrom\b.*$/gm, '')
  .replace(/^\s*export\s*\{[^}]*\}\s*from\b.*$/gm, '')

/**
 * What is wrong with a pointer, or null. The limit must still be declared in its file, and some
 * code must still use it: in that file, or in one that imports that file (a common name such as
 * `prune` elsewhere in the source is another function).
 */
export function pointerFault(src: SourceLike, file: string, symbol: string): string | null {
  if (!src.files.includes(file)) return `${file} is gone`
  const code = lineCode(src.text(file))
  const declared = declarations(code, symbol)
  if (!declared) return `${file} no longer declares ${symbol}`
  const word = new RegExp(`\\b${symbol}\\b`, 'g')
  if (count(withoutImports(code), word) > declared) return null
  const module = `/${path.posix.basename(file).replace(/\.tsx?$/, '')}.js`
  const used = src.files.some((f) => {
    if (f === file) return false
    const text = src.text(f)
    return text.includes(symbol) && text.includes(module) && count(withoutImports(lineCode(text)), word) > 0
  })
  return used ? null : `nothing uses ${symbol} of ${file} any more`
}

/** Why the clock in `file` runs `symbol` no more, or null: a call of it there that is not its own declaration. */
export function clockFault(src: SourceLike, file: string, symbol: string): string | null {
  const code = src.files.includes(file) ? lineCode(src.text(file)) : ''
  const declared = count(code, new RegExp(`\\bfunction\\*?\\s+${symbol}\\(`, 'g'))
  return count(code, new RegExp(`\\b${symbol}\\(`, 'g')) > declared ? null : `${file} calls ${symbol} no more: the limits it runs hold nothing`
}

/** Every fault of `table` against `entries`: a missing, a stale or an untrue statement. */
export function growthFaults(entries: readonly EntryLike[], table: GrowthTable, src: SourceLike): string[] {
  const out: string[] = []
  const known = new Set(entries.map((e) => e.id))
  for (const e of entries) {
    const g = Object.hasOwn(table, e.id) ? table[e.id] : undefined
    if (!g) {
      out.push(`${e.id}: nobody said what stops it from growing for ever. Add '${e.id}' to a table in ${TABLES}: fixed('why it stays small'), `
        + `capped('src/<file>.ts', '<the function or constant that cuts it>', 'what goes and when')`
        + `${e.class === 'rebuildable' ? '' : ', or kept(\'why this data of the user is kept\')'}. Read types.ts there first; open(...) is for old stores only`)
      continue
    }
    if (!(g.kind === 'fixed' || g.kind === 'kept' ? g.why : g.how).trim()) out.push(`${e.id}: its ${g.kind} statement has no words: say why in one line`)
    if (g.kind === 'kept' && e.class === 'rebuildable') out.push(`${e.id}: a rebuildable store holds nothing of the user's own, so it cannot be kept: give it a limit and write capped(...)`)
    if (g.kind === 'capped') {
      const fault = pointerFault(src, g.file, g.symbol)
      if (fault) out.push(`${e.id}: its limit is gone (${fault}). Point capped(...) at what limits it now, or put the limit back`)
    }
  }
  for (const id of Object.keys(table)) if (!known.has(id)) out.push(`${id}: no such entry in src/core/home-manifest/ any more: remove its line in ${TABLES}`)
  return out
}

/** `open` ids of the table against the pinned list: it may only get shorter. */
export function openListFaults(table: GrowthTable, pinned: readonly string[]): string[] {
  const open = Object.entries(table).filter(([, g]) => g.kind === 'open').map(([id]) => id)
  return [
    ...open.filter((id) => !pinned.includes(id)).map((id) => `${id}: a store with no limit may not be added: make the code cut it and write capped(...)`),
    ...pinned.filter((id) => !open.includes(id)).map((id) => `${id}: it is open no more: take it off the OPEN list in home-growth.test.ts, so it cannot come back`),
  ]
}
