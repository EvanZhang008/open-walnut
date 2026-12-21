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
 * The class: in src, a setTimeout, setInterval, setImmediate or queueMicrotask whose callback calls
 * an exported async function of src/core/task-manager.ts or src/core/session-tracker.ts, with no
 * keep in it (tests/helpers/kept-work-scan.ts timerStoreWork). The ones found when this guard came
 * are listed in LEFT_BARE with what they do; a new one fails here, and a listed one that is gone
 * must leave the list.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { timerStoreWork } from '../helpers/kept-work-scan.js'

const ROOT = path.resolve(__dirname, '../..')
const STORE_MODULES = ['src/core/task-manager.ts', 'src/core/session-tracker.ts']

/** `file: the store call` -> how many such timers it has, and what they do (found 2026-12-20, not yet kept). */
const LEFT_BARE: Record<string, { count: number; why: string }> = {
  'src/core/sessions/host-judged-complete.ts: getSessionByClaudeId': { count: 1, why: 'a task-complete stop\'s retry reads the record after the turn-end poll' },
  'src/core/sessions/side-thread-manager.ts: getSessionByClaudeId': { count: 1, why: 'a standby side thread\'s expiry reads its record before it retires it' },
  'src/providers/claude-code-session.ts: getSessionByClaudeId': { count: 1, why: 'the permission re-emit interval reads the record to settle an archived session\'s asks' },
  'src/web/routes/events-v1.ts: pluginOnlyTaskIds': { count: 1, why: 'a session row upsert for the phone\'s feed, debounced' },
  'src/web/server.ts: getSessionByClaudeId': { count: 2, why: 'the deferred markDone re-reads the record after its window' },
}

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
    const over = [...found].filter(([k, n]) => n > (LEFT_BARE[k]?.count ?? 0)).map(([k, n]) => `${k} x${n}`)
    expect(over, 'arm it with armKept (src/lib/kept-work.ts), so a test\'s end cancels or waits it out').toEqual([])
  })

  it('every listed one is still there (one made kept leaves the list)', () => {
    const gone = Object.entries(LEFT_BARE).filter(([k, v]) => (found.get(k) ?? 0) < v.count).map(([k]) => k)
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
      '// setTimeout(() => deleteTasksByIds(due), 5)',
    ].join('\n')
    expect(timerStoreWork(kept, calls)).toEqual([])
  })
})
