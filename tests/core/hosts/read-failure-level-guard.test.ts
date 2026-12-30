/**
 * A background reader of a chat logs a read that failed because its host is away at info, never
 * warn: the outage is already a warn, once per episode, from the reader itself
 * (host-history-reads.ts noteDegraded, DaemonConnection).
 *
 * 2026-12-09: the host network was down for about 12 minutes. The Threads answer reader
 * (thread-answers.ts resolveThreadAnswers) runs again at every turn end and every Threads page read,
 * and it warned "org threads: answers not read" on every try: 56 in an hour, which raised the
 * Health alarm "A log line far more often than usual".
 *
 * Mocked: the threads store (its read throws the reader's error). Real: resolveThreadAnswers and its log.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('read-failure-level-guard'))
const thrown = vi.hoisted(() => ({ err: null as unknown }))
vi.mock('../../../src/core/org/threads-store.js', () => ({
  readThreads: async () => { if (thrown.err) throw thrown.err; return { threads: [] } },
}))

import { resolveThreadAnswers } from '../../../src/core/org/thread-answers.js'
import { HistoryReadFailedError } from '../../../src/core/session-history.js'
import { RemoteReadError, readFailureLevel } from '../../../src/core/hosts/remote-read-error.js'
import { log } from '../../../src/logging/index.js'

let warn: ReturnType<typeof vi.spyOn>
let info: ReturnType<typeof vi.spyOn>
beforeEach(() => { warn = vi.spyOn(log.task, 'warn'); info = vi.spyOn(log.task, 'info') })
afterEach(() => { vi.restoreAllMocks(); thrown.err = null })
const lines = (spy: ReturnType<typeof vi.spyOn>, prefix: string) => spy.mock.calls.filter(([m]) => String(m).startsWith(prefix))
let n = 0
const ended = () => new Date(Date.UTC(2026, 11, 9, 1, 50, n++)).toISOString()

describe('the Threads answer reader while a host is away', () => {
  it('a host-away read: no warn on any try, one info per node until a read succeeds', async () => {
    thrown.err = new HistoryReadFailedError('the host devbox does not answer reads now', true)
    for (let i = 0; i < 5; i++) expect(await resolveThreadAnswers('node-a', { endedAt: ended() })).toBe(0)
    expect(lines(warn, 'org threads: answers not read')).toHaveLength(0)
    expect(lines(info, 'org threads: answers not read')).toHaveLength(1)
    expect(lines(info, 'org threads: answers not read')[0]?.[1]).toMatchObject({ taskId: 'node-a', error: 'the host devbox does not answer reads now' })

    // The host answers again, then goes away again: a new outage is said once more.
    thrown.err = null
    await resolveThreadAnswers('node-a', { endedAt: ended() })
    thrown.err = new RemoteReadError('Remote read failed (devbox): gone', 'devbox', 'gone', true)
    await resolveThreadAnswers('node-a', { endedAt: ended() })
    expect(lines(info, 'org threads: answers not read')).toHaveLength(2)
    expect(lines(warn, 'org threads: answers not read')).toHaveLength(0)
  })

  it('a read that failed for itself stays a warn, every time', async () => {
    thrown.err = new HistoryReadFailedError('the transcript could not be parsed')
    await resolveThreadAnswers('node-b', { endedAt: ended() })
    await resolveThreadAnswers('node-b', { endedAt: ended() })
    expect(lines(warn, 'org threads: answers not read')).toHaveLength(2)
  })

  it('readFailureLevel: info only for an error that says its host is away', () => {
    expect(readFailureLevel(new HistoryReadFailedError('x', true))).toBe('info')
    expect(readFailureLevel(new RemoteReadError('m', 'devbox', 'd', true))).toBe('info')
    expect(readFailureLevel(new HistoryReadFailedError('x'))).toBe('warn')
    expect(readFailureLevel(new Error('daemon command timeout: fs.stat (30000ms)'))).toBe('warn')
    expect(readFailureLevel(null)).toBe('warn')
  })
})

/**
 * Class guard: every module under src/core that calls a chat reader either picks its failure log's
 * level by readFailureLevel (or tells the outage apart by saysHostAway), or is listed here with why
 * none of its own log lines can repeat a host outage. A new caller fails this test until it decides.
 */
const READERS = /\b(readSessionHistory\w*|buildSessionTranscript|rowsSince|getSessionHistory)\(/
const DECIDES = /\b(readFailureLevel|saysHostAway)\b/
const REVIEWED: Record<string, string> = {
  'session-history.ts': 'the reader itself',
  'session-projection.ts': 'the reader itself',
  'session-history-pages.ts': 'a reader its callers wrap; no log of its own',
  'activity-detail.ts': 'a failed read answers degraded, no log',
  'observability/stream-convergence.ts': 'a failed read returns quietly (no false alarm)',
  'offline-merge/held-close-ships.ts': 'no log of its own for a failed read: it throws ShipsUnknown, and the drain logs each wait at info and the give-up once (offline-handover.ts waitApart)',
  'org/thread-elsewhere.ts': 'the read is caught to "could not be read", which the agent that quoted his words is told; no log of its own',
  'org/turn-lines-durable.ts': 'the read is caught to null; its warn is for other failures',
  'routines/offline-run.ts': 'no log of its own; the run reports to its caller',
  'search/build.ts': 'failed reads are skipped without a log',
  'session-hooks/builtins.ts': 'its reads are caught without a log; its warns are for other failures',
  'sessions/context-full-recovery.ts': 'the read is caught to null, no log',
  'sessions/engine-switch-io.ts': 'a failed read is a gap named in the transcript file the new session gets; no log of its own',
  'sessions/fork-prefix.ts': 'the head of a fork\'s source and its part at the fork point, asked by a history route that answers a host outage itself: a failed read of the head counts as not known and is logged at debug, a failed read at the fork point is thrown to that route, which picks its level and writes a failure that repeats at info (forkSourcesUnread); its warn is for a rewind point not found',
  'sessions/host-history-answer.ts': 'runs on the host, reading its own files',
  'sessions/host-history-probe-keep.ts': 'one info line a round, at most six after a page; no round asks while the host is away',
  'sessions/open-history-read.ts': 'a reader its callers wrap (a failed read is thrown to them): its one line is for a slow read that came',
  'sessions/session-lifecycle.ts': 'answers routes, which answer a host outage as 503 (remote-read-bound.ts)',
  'sessions/turn-end-transcript.ts': 'a reader its callers wrap (it rejects as the builder does); no log of its own',
}

describe('class guard: background callers of a chat reader', () => {
  it('each decides its failure log level by whether the host is away, or is reviewed here', () => {
    const root = path.join(__dirname, '../../../src/core')
    const undecided: string[] = []
    const found = new Set<string>()
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (!p.endsWith('.ts')) continue
        const src = fs.readFileSync(p, 'utf8')
        if (!READERS.test(src)) continue
        const rel = path.relative(root, p).split(path.sep).join('/')
        found.add(rel)
        if (!DECIDES.test(src) && !REVIEWED[rel]) undecided.push(rel)
      }
    }
    walk(root)
    expect(undecided).toEqual([])
    // A reviewed module that no longer reads a chat leaves the list.
    expect(Object.keys(REVIEWED).filter((k) => !found.has(k))).toEqual([])
  })
})
