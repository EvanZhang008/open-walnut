/** The Swift app's own store on this Mac: whether it changed, and what is in it. */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { exportFile } from './file'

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
