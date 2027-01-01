/**
 * A session this host started while the leader is away, which the leader has not heard of yet, is a
 * session of this host to everyone who asks here: found, written to and answered at once, by a session
 * beside it (task_send) and through the leading companion (leader.deliver), by its own id or its task's.
 * The case: a lead started a task there and wrote to it, the call waited 82 s and was then held for the
 * leader, and the worker read nothing.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, gatewayCall, JHOME, journalHost, journalTmpDir, jslice, SID_A } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'

const NEW_SID = 'dddddddd-4444-4444-8444-444444444444'
const NEW_TASK = 'mtaskddd-0004'

afterEach(() => cleanupJournalDirs())

function world(live = true) {
  const sent: Array<{ sid: string; text: string; how: 'written' | 'started' }> = []
  const running = new Set([SID_A, ...(live ? [NEW_SID] : [])])
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-20T12:00:00Z') })
  const deps: OfflineHostDeps = {
    ...h.deps, isLive: (sid) => running.has(sid),
    deliver: async (sid, text) => { sent.push({ sid, text, how: 'written' }); return { ok: true } },
    resume: async (_home, sid, text) => { sent.push({ sid, text, how: 'started' }); return { ok: true } },
  }
  const host = createOfflineHost(deps)
  host.configure(jslice())
  expect(host.noteSession(JHOME, { kind: 'session', sid: NEW_SID, taskId: NEW_TASK, host: 'devbox', cwd: '/w', mode: 'default', title: 'Stake the trees', startedAt: 1, run: 'task' } as never)).toMatchObject({ ok: true })
  return { host, sent }
}

describe('a session started here that no copy names yet', () => {
  it.each([['its task', NEW_TASK], ['its task by a short id', NEW_TASK.slice(0, 8)], ['its own id', NEW_SID]])('takes a task_send by %s', async (_by, to) => {
    const { host, sent } = world()
    const r = await gatewayCall(host, SID_A, 'task_send', { to, text: 'Two stakes a tree', expect_reply: false })
    expect(r).toMatchObject({ ok: true, result: { targetSessionId: NEW_SID, targetTaskId: NEW_TASK } })
    expect(sent.map((s) => [s.sid, s.how])).toEqual([[NEW_SID, 'written']])
    expect(sent[0].text).toContain('Two stakes a tree')
  })

  it('takes one through the companion that leads, and is started again when it stopped', async () => {
    for (const live of [true, false]) {
      const { host, sent } = world(live)
      const r = await host.deliverFromLeader(JHOME, { kind: 'peer', from: { sid: 'sess-far', title: 'Orchard lead', host: 'newdev' }, to: NEW_SID, text: 'Mind the last row', start: true, messageId: 'qm-start-1' } as never)
      expect(r).toMatchObject({ ok: true, result: { targetSessionId: NEW_SID } })
      expect(sent.map((s) => [s.sid, s.how])).toEqual([[NEW_SID, live ? 'written' : 'started']])
    }
  })

  it('is in the list of sessions and in a search', async () => {
    const { host } = world()
    const list = await gatewayCall(host, SID_A, 'session_list', {})
    expect((list as { result: { sessions: Array<{ id: string; status: string }> } }).result.sessions).toContainEqual(expect.objectContaining({ id: NEW_SID, status: 'running' }))
  })
})

/**
 * Who reads the copy's sessions alone, each with why that is right; any other asks sessionsHere, so the next
 * reader of a host's sessions cannot leave the started ones out.
 */
const COPY_ALONE = [
  'lists', 'configure', 'withoutLeft', 'sessionLeft', 'freshHomes', // the copy itself: what it holds, kept or dropped
  'runtimeOwnerOf', 'callerSidOf', // an ACP worker's runtime id, which only the copy knows
  'startedOf', 'sessionsHere', 'sessionOf', // the started ones are joined here
  'engineOf', // a session of another engine and the worker that runs it: a mark of the copy, and what is started here is none
  'resolveSendTarget', // its look for an ACP session in the task's slot, a mark of the copy
  'localTarget', // a send while the leader answers: one the copy does not name goes to that leader, which knows it
  'taskStarted', // the spawn journal says what the leader started here; the copy only how far that is known
  'sliceRowsOf', // the copy's rows for this host's own server, which joins the started ones itself (follower.sessions)
]

it('no other function of the offline host reads the copy\'s sessions alone', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '../../src/providers/offline-host-core.ts'), 'utf8').split('\n')
  const readers = new Set<string>()
  let fn = ''
  for (const line of src) {
    const m = /^ {2}(?:async )?function (\w+)/.exec(line)
    if (m) fn = m[1]!
    if (/\.sessions\b/.test(line) && !/^\s*(\*|\/\/)/.test(line)) readers.add(fn)
  }
  expect([...readers].filter((f) => !COPY_ALONE.includes(f))).toEqual([])
})
