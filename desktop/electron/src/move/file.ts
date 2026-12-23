/** The export file and what is known of the move: no Electron here, so it is tested in Node. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Aside } from './plan'

export interface Export { id: string; from: string; at: string; lines: string[] }

/**
 * The file is lines of JSON: a header, the entries, and a last line with their count and the
 * SHA-256 of all before it. A file cut short or changed is refused whole.
 */
export function readExport(file: string): Export {
  const text = fs.readFileSync(file, 'latin1')
  const cut = text.lastIndexOf('\n', text.length - 2) + 1
  const end = JSON.parse(text.slice(cut)) as { end?: boolean; sha256?: string }
  if (end.end !== true || end.sha256 !== createHash('sha256').update(text.slice(0, cut), 'latin1').digest('hex')) throw new Error('the export is not whole')
  const [first, ...lines] = text.slice(0, cut - 1).split('\n')
  const head = JSON.parse(first!) as { walnutStore?: number; id?: string; from?: string; at?: string }
  if (head.walnutStore !== 1 || !head.id) throw new Error('not an export this app knows')
  return { id: head.id, from: head.from ?? '', at: head.at ?? '', lines }
}

export interface MoveState {
  /** The export this is about. */
  id?: string
  /** The old app's store as the last export left it (storeSign). */
  store?: string
  /** Set until the move of this export is finished: how many starts left something of it behind. */
  tries?: number
  /** When it was finished, for how long the export is kept. */
  at?: number
  /** Something was left behind for good: the export stays. */
  keep?: boolean
  /** What the person was told of (its versions), so it is said once. */
  told?: string[]
}

export const folder = (userData: string): string => path.join(userData, 'moved-in')
export const exportFile = (dir: string): string => path.join(dir, 'export.jsonl')
export const otherVersions = (dir: string): string => path.join(dir, 'other-versions')

/** Whole or not at all, on the disk when it returns, readable by this person only. */
export function writePrivate(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  fs.renameSync(tmp, file)
}
export function readMoveState(dir: string): MoveState {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) as MoveState } catch { return {} }
}
export const saveMoveState = (dir: string, s: MoveState): void => writePrivate(path.join(dir, 'state.json'), JSON.stringify(s))

/** Named by what it holds, so a second try writes the same file, not another. */
const asideFile = (dir: string, a: Aside): string => path.join(otherVersions(dir),
  `${a.label.replace(/[^A-Za-z0-9._-]+/g, '-').slice(-80)}.${createHash('sha256').update(`${a.label}\n${JSON.stringify(a.text)}`).digest('hex').slice(0, 12)}.txt`)
export function keepAsides(dir: string, asides: Aside[]): void {
  for (const a of asides) if (!asideKept(dir, a)) writePrivate(asideFile(dir, a), a.text)
}
export function asideKept(dir: string, a: Aside): boolean {
  try { return fs.readFileSync(asideFile(dir, a), 'utf8') === Buffer.from(a.text, 'utf8').toString('utf8') } catch { return false }
}

/**
 * Whether the old app wrote to its store since: names, sizes and times of the database files WebKit
 * keeps localStorage and IndexedDB in (desktop/electron/README.md says why this is enough). Null
 * with no store at all, '' with one that holds no database.
 */
export function storeSign(store: string): string | null {
  if (!fs.existsSync(store)) return null
  return fs.readdirSync(store, { recursive: true, withFileTypes: true })
    // `-shm` is an index of the log beside it, touched by a mere look.
    .filter((f) => f.isFile() && !f.name.endsWith('-shm') && /\/(LocalStorage|IndexedDB)(\/|$)/.test(f.parentPath))
    .map((f) => path.join(f.parentPath, f.name))
    .flatMap((f) => { try { const s = fs.statSync(f); return s.size > 0 ? [`${path.relative(store, f)} ${s.size} ${s.mtimeMs}`] : [] } catch { return [] } })
    .sort().join('\n')
}

/** The old app's own store, written out by the program that can open it (native/old-app-store.swift). */
export type Exported = 'written' | 'nothing' | 'old app open' | 'failed'
export function exportOldStore(tool: string, dir: string, page: string, signal?: AbortSignal): Promise<{ result: Exported; report: string }> {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return new Promise((done) => {
    // This app may carry the old one's bundle id: the program must not take it for that one.
    execFile(tool, ['--page', page, '--out', exportFile(dir), '--parent', String(process.pid)], { timeout: 60_000, maxBuffer: 1_000_000, signal }, (err, stdout, stderr) => {
      const code = err ? (err as { code?: unknown }).code : 0
      // 5: written, with something in it that could not be read; the file says what.
      const result: Exported = code === 0 || code === 5 ? 'written' : code === 4 ? 'nothing' : code === 3 ? 'old app open' : 'failed'
      done({ result, report: (stdout.trim() || stderr.trim() || String(err?.message ?? '')).slice(0, 2000) })
    })
  })
}
