/**
 * An e2e test that writes a task's derived status by hand on a running server keeps the server's own
 * status pass from writing over it.
 *
 * 2026-12-18, tests/e2e/thread-group-fields.test.ts (red 1 of 5 on a loaded host, by itself and on
 * the database thread store): it wrote `user_status` (working, waiting, and a session's needs) by
 * hand right after the server started, then read the threads' group fields from it. The status sync
 * (src/core/user-status-sync.ts) sweeps every task once a minute and derives each status again: a
 * task with no turn running reads Waiting, and a session's ask with no session is dropped. A file
 * that ran past a minute read the busy task as Waiting and the asking task with no askedIn (a full
 * pass right after its writes turns the same assertions red every time).
 *
 * So a test file that starts a server and hand-writes a `user_status` through updateTaskRaw stops the
 * sync once the start's pass has run (`await settleUserStatusSync(); stopUserStatusSync()`), or runs
 * the pass itself before it reads (syncUserStatuses), so what it reads is what the sweep would write.
 * The files listed below predate this guard; the list only shrinks.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

/** Hand-write a status beside a running sync, as of 2026-12-18. Fix one, then drop it from here. */
const KNOWN = new Set([
  'tests/e2e/ask-answer-team-code.test.ts',
  'tests/e2e/request-still-working.test.ts',
  'tests/e2e/thread-ack-means-known.test.ts',
  'tests/e2e/thread-task-ask.test.ts',
  'tests/e2e/thread-tree-merge.test.ts',
])

/**
 * A status written by hand: `user_status: {` (any state: a literal, a variable or the shorthand
 * `{ state }`) in an updateTaskRaw call's first lines. One built in memory (a list mapped for a
 * pure function) is not written, so it is not this class.
 */
function handWrites(src: string): boolean {
  for (const m of src.matchAll(/\bupdateTaskRaw\(/g)) {
    const call = src.slice(m.index, m.index + 600).split(/\n\s*(?:const|let|var|await|expect|for|if|return|it|describe)\b/)[0]
    if (/\buser_status:\s*\{/.test(call)) return true
  }
  return false
}

export function writesOverTheSync(src: string): boolean {
  if (!/\bstartServer\(/.test(src) || !handWrites(src)) return false
  return !/\b(?:stopUserStatusSync|syncUserStatuses)\(/.test(src)
}

describe('a status written by hand is not written over by the status pass', () => {
  it('the check sees each shape and each cure', () => {
    const hand = "const server = await startServer({ port: 0 })\nconst work = (id, state) => updateTaskRaw(id, { phase: 'IN_PROGRESS', user_status: { state, at: now } })\n"
    expect(writesOverTheSync(hand)).toBe(true)
    expect(writesOverTheSync("startServer({})\nawait updateTaskRaw(id, { user_status: { state: 'working' } })\n")).toBe(true)
    expect(writesOverTheSync("startServer({})\nawait updateTaskRaw(id, { phase: 'NEED_ACTION', user_status: { state: 'needs', source: 'session', ask } })\n")).toBe(true)
    // settling alone is no cure: the sweep comes again a minute later.
    expect(writesOverTheSync(`${hand}await settleUserStatusSync()\n`)).toBe(true)
    expect(writesOverTheSync(`${hand}await settleUserStatusSync()\nstopUserStatusSync()\n`)).toBe(false)
    expect(writesOverTheSync(`${hand}await syncUserStatuses(null)\n`)).toBe(false)
    // No server, no sync: a status built in memory is not this class.
    expect(writesOverTheSync("await updateTaskRaw(id, { user_status: { state: 'working' } })\n")).toBe(false)
    expect(writesOverTheSync("startServer({})\nawait updateTaskRaw(id, { title: 'x' })\nconst rows = tasks.map((x) => ({ ...x, user_status: { state: 'needs' } }))\n")).toBe(false)
  })

  it('no e2e test file writes a status by hand beside the running status pass', () => {
    const files = execFileSync('git', ['ls-files', '-z', 'tests/e2e'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0').filter((f) => /\.test\.[cm]?[jt]sx?$/.test(f))
    const found = files.filter((f) => writesOverTheSync(readFileSync(path.join(ROOT, f), 'utf8')))
    expect(found.filter((f) => !KNOWN.has(f)), 'stop the status sync after its start pass, or run syncUserStatuses before reading: see this file\'s header').toEqual([])
    // A listed file that no longer matches (fixed, renamed or gone) leaves the list.
    expect([...KNOWN].filter((f) => !found.includes(f)), 'drop these from KNOWN').toEqual([])
  })
})
