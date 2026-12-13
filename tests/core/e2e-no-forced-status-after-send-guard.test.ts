/**
 * An e2e test that sends a message to a session waits for that delivery to end
 * (untilSessionSettled, tests/helpers/session-settled.ts) before it writes the session's
 * process_status itself.
 *
 * The bug (2026-12-13, tests/e2e/sign-in-ask.test.ts): a test sent a lead's answer to a worker
 * (POST /api/v1/messages), then wrote the worker's row `process_status: 'idle'` and asked for its
 * status. The send had queued a turn; its CLI came up after the write (late on a loaded host) and
 * wrote `running`, so the task read Working instead of the Waiting the test checked. A write over a
 * row whose delivery is still in flight is a race with that delivery, whatever it writes.
 *
 * The scan, over tests/e2e/*.test.ts: in one `it(` body, a send to a session (the messages route,
 * task_send, a session send route) followed by `updateSessionRecord(..., { process_status ... })`
 * with no `untilSessionSettled` between them. A site that means it goes in KEPT with its reason.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIR = path.join(ROOT, 'tests/e2e')

const SEND = /\/api\/v1\/messages\b|['"]task_send['"]|\/api\/sessions\/[^'"`]*\/send\b|\bsendToSession\(|\benqueueMessage\(/
const FORCE = /\bupdateSessionRecord\([^)]*process_status/

/** Sites that write the status after a send on purpose: `${file} :: ${trimmed line}` and why. */
const KEPT: Record<string, string> = {}

/** Each `it(` body of `src` that writes a session's process_status after a send with no settle between. */
export function forcedAfterSend(src: string): string[] {
  const out: string[] = []
  for (const body of src.split(/\n\s*it\(/).slice(1)) {
    let sent = false
    for (const line of body.split('\n')) {
      if (line.includes('untilSessionSettled')) sent = false
      if (SEND.test(line)) sent = true
      else if (sent && FORCE.test(line)) { out.push(line.trim()); sent = false }
    }
  }
  return out
}

describe('an e2e test settles a session it sent to before writing its process_status', () => {
  it('the scan finds the 2026-12-13 shape, and not the fixed one', () => {
    const bad = `\n  it('x', async () => {\n    await call('POST', '/api/v1/messages', {})\n    await updateSessionRecord(sid, { process_status: 'idle' } as never)\n  })`
    const good = `\n  it('x', async () => {\n    await call('POST', '/api/v1/messages', {})\n    await untilSessionSettled(sid)\n    await updateSessionRecord(sid, { process_status: 'idle' } as never)\n  })`
    expect(forcedAfterSend(bad)).toHaveLength(1)
    expect(forcedAfterSend(good)).toEqual([])
  })

  it('no e2e test writes it over a delivery still in flight', () => {
    const found: string[] = []
    const used = new Set<string>()
    for (const name of fs.readdirSync(DIR).filter((f) => f.endsWith('.test.ts')).sort()) {
      for (const line of forcedAfterSend(fs.readFileSync(path.join(DIR, name), 'utf8'))) {
        const key = `${name} :: ${line}`
        if (KEPT[key]) used.add(key)
        else found.push(key)
      }
    }
    expect(found, 'wait with untilSessionSettled(sid) after the send, before the write').toEqual([])
    expect(Object.keys(KEPT).filter((k) => !used.has(k)), 'a KEPT entry that matches no site').toEqual([])
  })
})
