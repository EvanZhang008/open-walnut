/**
 * The leader's copy of a host's row across an in-place rewind (sessions/session-rewind.ts, "A
 * session its host runs and judges"), on the real session store.
 *
 * The cut (`inPlaceRewinds`) and the resume point (`pendingResumeSessionAt`) are the host's fields
 * (sessions/session-row-owner.ts). 2026-12-23: the leader wrote both itself, the store left them
 * out of the host's row, and the rewind answered `rewound` with nothing rewound. What holds now:
 *
 *   - the store still leaves a leader's own write of them out (so the rewind must go to the host);
 *   - the cuts the host's rewind answers are in the leader's row at once, as the host's writer,
 *     and its resume point never is;
 *   - a host's row record that brings a changed cut drops this server's history of the session,
 *     whoever asked for the rewind (a rewind whose answer was lost, a cut the host recorded at a
 *     cold resume); a record that changes anything else does not;
 *   - the same record drops his words of a rewind whose answer was lost, when the cut is that
 *     rewind's own (sessions/rewind-words-owed.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-rewind-leader-copy', { CLOUD_MODE: false }))

const dropped = vi.hoisted(() => [] as Array<[string, string | undefined]>)
vi.mock('../../../src/core/session-history.js', async (orig) => ({
  ...(await orig() as object),
  invalidateSessionHistoryCaches: async (sid: string, host?: string) => { dropped.push([sid, host]) },
}))
const wordsDropped = vi.hoisted(() => [] as Array<[string | undefined, string, { text?: string }]>)
vi.mock('../../../src/core/sessions/user-asks.js', async (orig) => ({
  ...(await orig() as object),
  dropRewoundWords: async (taskId: string | undefined, sid: string, row: { text?: string }) => { wordsDropped.push([taskId, sid, row]) },
}))
const host = vi.hoisted(() => ({ call: null as null | ((...args: unknown[]) => Promise<unknown>) }))
vi.mock('../../../src/providers/host-judged-runner.js', () => ({
  hostJudgedSession: () => ({ host: 'devbox', call: (...args: unknown[]) => host.call!(...args) }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import * as sessionDb from '../../../src/core/session-db.js'
import * as tracker from '../../../src/core/session-tracker.js'
import { sessionFieldOwner, writingAsHost } from '../../../src/core/sessions/session-row-owner.js'
import { rewindInPlaceOnHost } from '../../../src/core/sessions/host-judged-controls.js'
import { _resetRewoundWordsOwedForTesting, oweRewoundWords } from '../../../src/core/sessions/rewind-words-owed.js'
// The two modules the store reaches for when a cut lands, loaded before any test waits on them:
// their first load takes seconds on a busy machine, and that is not the time a wait below is for.
import '../../../src/core/session-history.js'
import '../../../src/core/sessions/user-asks.js'

const SID = 'sid-host-rewound'
/** A second session of the host, rewound only on the host's own word. */
const OTHER = 'sid-host-rewound-unasked'
/** A third, whose rewind was asked from here and got no answer. */
const LOST = 'sid-host-rewound-answer-lost'
const cut = (uuid: string) => ({ uuid, lastUuidAtCommit: `${uuid}-tip`, at: '2026-12-23T00:00:00.000Z' })
let seq = 0
/** A change of the host's own row, as its channel brings it. */
const hostWrote = (sid: string, patch: Record<string, unknown>) => tracker.applyHostChannelBatch({
  hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: ++seq }, rows: [{ sid, seq, patch }],
})
const row = async (sid = SID) => (await tracker.getSessionByClaudeId(sid))!
/** A wait on work the store set off without awaiting it: as long as a busy machine needs, over at once when it is done. */
const soon = { timeout: 8_000 }

beforeAll(async () => {
  for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER']) delete process.env[k]
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (const [sid, taskId] of [[SID, 'task-h1'], [OTHER, 'task-h2'], [LOST, 'task-h3']]) {
    await tracker.createSessionRecord(sid, taskId, 'Marina', '/home/acme/marina', { host: 'devbox', title: 'Host run' })
    await writingAsHost(() => tracker.updateSessionRecord(sid, { judge: 'host', process_status: 'idle', messageCount: 5 }))
  }
})

afterAll(async () => {
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => { dropped.length = 0; wordsDropped.length = 0; _resetRewoundWordsOwedForTesting() })

describe('the leader\'s copy of a host\'s row across an in-place rewind', () => {
  it('the cut and the resume point are the host\'s fields: a write of them here is left out of the row', async () => {
    expect(['inPlaceRewinds', 'pendingResumeSessionAt', 'rewoundAtMessageUuid'].map(sessionFieldOwner)).toEqual(['host', 'host', 'host'])
    await tracker.updateSessionRecord(SID, { inPlaceRewinds: [cut('a0')], pendingResumeSessionAt: 'a0' })
    expect(await row()).not.toHaveProperty('inPlaceRewinds')
    expect(await row()).not.toHaveProperty('pendingResumeSessionAt')
  })

  it('the cuts the host\'s rewind answered are in the row at once, and never its resume point', async () => {
    host.call = async () => ({
      result: { status: 'rewound', mode: 'in-place', sourceSessionId: SID, sessionId: SID, title: 'Host run', sourceArchived: false },
      inPlaceRewinds: [cut('a1')],
    })
    await rewindInPlaceOnHost(SID, { messageUuid: 'u2' })
    expect((await row()).inPlaceRewinds).toEqual([cut('a1')])
    expect(await row()).not.toHaveProperty('pendingResumeSessionAt')
    // The same answer again, or an older one, writes nothing back over a later rewind's cuts.
    await writingAsHost(() => tracker.updateSessionRecord(SID, { inPlaceRewinds: [cut('a1'), cut('a2')] }))
    await rewindInPlaceOnHost(SID, { messageUuid: 'u2' })
    expect((await row()).inPlaceRewinds).toEqual([cut('a1'), cut('a2')])
  })

  it('a host\'s row record with a changed cut drops this server\'s history of the session; any other record does not', async () => {
    // The cuts the row holds already (the call's answer came first), and changes of anything else.
    await hostWrote(SID, { inPlaceRewinds: [cut('a1'), cut('a2')], pendingResumeSessionAt: 'a2' })
    await hostWrote(SID, { messageCount: 6, process_status: 'running' })
    await hostWrote(SID, { pendingResumeSessionAt: null })
    // A cut this server heard of with no answer: a rewind whose answer was lost, or one the host
    // recorded itself at a cold resume. Asked for last, so a drop the records above set off would
    // be here before it.
    await hostWrote(OTHER, { inPlaceRewinds: [cut('b1')] })
    await vi.waitFor(() => expect(dropped.some(([sid]) => sid === OTHER)).toBe(true), soon)
    expect(dropped).toEqual([[OTHER, 'devbox']])
    expect((await row(OTHER)).inPlaceRewinds).toEqual([cut('b1')])
    expect((await row()).inPlaceRewinds).toEqual([cut('a1'), cut('a2')])
  })

  it('a host\'s row record with the cut of a rewind whose answer was lost drops his words of that turn, and no other cut does', async () => {
    // Asked of the host from here, back to the row c2: no answer came (rewindInPlaceOnItsHost).
    oweRewoundWords(LOST, { taskId: 'task-h3', hisRow: { text: 'the ask he took back' }, anchor: 'c2', cuts: 0 })
    // A cut at another row: not that rewind's. The history is dropped (the cuts changed), his words are not.
    await hostWrote(LOST, { inPlaceRewinds: [cut('c1')] })
    await vi.waitFor(() => expect(dropped).toEqual([[LOST, 'devbox']]), soon)
    await hostWrote(LOST, { messageCount: 7 })
    expect(wordsDropped).toEqual([])
    // The rewind's own cut: the host did carry it out.
    await hostWrote(LOST, { inPlaceRewinds: [cut('c1'), cut('c2')] })
    await vi.waitFor(() => expect(wordsDropped).toEqual([['task-h3', LOST, { text: 'the ask he took back' }]]), soon)
    // Once.
    await hostWrote(LOST, { inPlaceRewinds: [cut('c1'), cut('c2'), cut('c3')] })
    await vi.waitFor(() => expect(dropped.filter(([sid]) => sid === LOST)).toHaveLength(3), soon)
    expect(wordsDropped).toHaveLength(1)
  })
})
