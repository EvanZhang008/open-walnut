/**
 * Guard: store work a timer starts is kept work, so a test's end can see it.
 *
 * A timer's callback that reads or writes the task store or the session store, with nobody holding
 * what it starts, runs after the test that set it off: the test passes on what it waited for (the
 * tasks gone from the list) while the rest of that work (the session links a delete clears) opens
 * sessions.sqlite as the teardown removes it, "disk I/O error" (2026-12-20, tasks-batch.test.ts, a
 * held delete's timer in src/web/routes/tasks.ts). Armed with armKept (src/lib/kept-work.ts), a
 * test's end cancels it while it waits and waits it out while it runs, in every file.
 *
 * What it scans: in src, a setTimeout, setInterval, setImmediate or queueMicrotask whose callback
 * text calls an exported async function of src/core/task-manager.ts or src/core/session-tracker.ts,
 * with no keep in it (tests/helpers/kept-work-scan.ts timerStoreWork). It found seven timers when it
 * came (2026-12-20). Six are kept work now: the held batch delete, a host's task-complete stop
 * retry, a standby side thread's expiry, the phone feed's coalesced session upsert, and the two
 * deferred markDone checks in server.ts. The seventh, the permission re-emit interval in
 * claude-code-session.ts, was a true negative: it already read through trackerLater
 * (keepStoreWork), which the scan now counts as a keep. NO_KEEP_NEEDED may list only a true
 * negative, with the reason read from its code; a listed one that is gone must leave the list.
 *
 * What it does not see, so a pass here does not clear the whole class:
 * - store work one call or more away: a callback that calls a function or method that does it,
 *   e.g. src/core/sessions/side-thread-manager.ts `setInterval(() => this.sweepIdleThreads())`,
 *   whose store reads sit in this.threadRecords(), two calls down. A probe one level of same-file
 *   calls deep (2026-12-20) found 37 such timers across src; they need their own change, case by
 *   case, and are not covered here.
 * - a function reference passed to a timer (`setTimeout(flush, ms)`): there is no callback text.
 * - a store function imported under another name (`import { getTask as readTask }`), or reached
 *   through a namespace or a dynamic import's destructured result under another name.
 * - stores outside the two modules (notifications, the queue, plugin stores, raw sqlite).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { timerStoreWork } from '../helpers/kept-work-scan.js'

const ROOT = path.resolve(__dirname, '../..')
const STORE_MODULES = ['src/core/task-manager.ts', 'src/core/session-tracker.ts']

/** `file: the store call` -> how many such timers it has, and why its store work needs no keep (true negatives only). */
const NO_KEEP_NEEDED: Record<string, { count: number; why: string }> = {}

function storeCalls(): Set<string> {
  const names = new Set<string>()
  for (const f of STORE_MODULES) {
    for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/^export async function (\w+)/gm)) names.add(m[1]!)
  }
  return names
}

function srcFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name)
    return d.isDirectory() ? srcFiles(p) : /\.tsx?$/.test(d.name) ? [p] : []
  })
}

describe('store work a timer starts is kept work', () => {
  const names = storeCalls()
  const found = new Map<string, number>()
  for (const f of srcFiles(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/')
    for (const hit of timerStoreWork(fs.readFileSync(f, 'utf8'), names)) {
      const key = `${rel}: ${hit.replace(/^line \d+: /, '')}`
      found.set(key, (found.get(key) ?? 0) + 1)
    }
  }

  it('reads the store modules\' exported async functions (none read would prove nothing)', () => {
    expect(names.has('deleteTasksByIds')).toBe(true)
    expect(names.has('getSessionByClaudeId')).toBe(true)
    expect(names.size).toBeGreaterThan(50)
  })

  it('no timer in src starts store work nobody holds, past the ones listed', () => {
    const over = [...found].filter(([k, n]) => n > (NO_KEEP_NEEDED[k]?.count ?? 0)).map(([k, n]) => `${k} x${n}`)
    expect(over, 'arm it with armKept (src/lib/kept-work.ts), so a test\'s end cancels or waits it out').toEqual([])
  })

  it('every listed one is still there (one made kept leaves the list)', () => {
    const gone = Object.entries(NO_KEEP_NEEDED).filter(([k, v]) => (found.get(k) ?? 0) < v.count).map(([k]) => k)
    expect(gone).toEqual([])
  })

  it('finds the shape the held delete had, and lets a kept one through', () => {
    const calls = new Set(['deleteTasksByIds', 'getSessionByClaudeId'])
    const bare = [
      'const timer = setTimeout(() => {',
      '  void deleteTasksByIds(due, { force }).then(() => {})',
      '}, delay)',
      'setTimeout(() => { void (async () => { const rec = await getSessionByClaudeId(sid) })() }, 10)',
    ].join('\n')
    expect(timerStoreWork(bare, calls)).toEqual(['line 1: deleteTasksByIds', 'line 4: getSessionByClaudeId'])
    const kept = [
      'const t = setTimeout(() => { void keepStoreWork(deleteTasksByIds(due)) }, 5)',
      'armKept(work, delay, async () => { await deleteTasksByIds(due) })',
      'setInterval(() => { trackerLater(({ getSessionByClaudeId }) => getSessionByClaudeId(sid)) }, 60_000)',
      '// setTimeout(() => deleteTasksByIds(due), 5)',
    ].join('\n')
    expect(timerStoreWork(kept, calls)).toEqual([])
  })
})
