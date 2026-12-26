/**
 * The host's half of taking back held lines (src/core/sessions/handed-holds-back.ts): a host lists
 * the after-turn rows it keeps for sessions it does not judge (its leader took them back), never
 * one of its own; it removes exactly the rows its leader says it holds, never one of a session it
 * judges; and a removed row's "taken once" mark goes with it, so the same id handed to it again is
 * a new hold, not a line that ran.
 *
 * Real: a host replica's role and own-row writer, its queue file.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-handed-holds-back-host', { CLOUD_MODE: false }))

import { SESSION_QUEUE_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import * as sessionDb from '../../../src/core/session-db.js'
import * as tracker from '../../../src/core/session-tracker.js'
import { enqueueMessage, getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { AFTER_TURN_REASON, COLD_HOLD_REASON } from '../../../src/core/relay-fates.js'
import { dropLinesHandedBack, heldLinesForLeader } from '../../../src/core/sessions/handed-holds-back.js'

const KEY = 'devbox'
const OWN = 'cccccccc-3333-4333-8333-cccccccccccc'
/** A session its leader took back: no row of this host's own. */
const TAKEN = 'dddddddd-4444-4444-8444-dddddddddddd'

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  sessionDb.applySessionCopy({ rows: [] })
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = KEY
  _resetServerRoleForTesting()
  sessionDb.allowOwnRowWrites(KEY)
  await tracker.createSessionRecord(OWN, '', 'Marina', '/tmp', { host: KEY, judge: 'host' } as never)
})

afterAll(async () => {
  sessionDb.allowOwnRowWrites(null)
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  for (const k of ['WALNUT_ROLE', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(async () => {
  await fsp.rm(SESSION_QUEUE_FILE, { force: true }).catch(() => {})
  resetCache()
})

/** A line its leader handed with its hold, queued as the host routes queue it (handed-holds.ts: by id, once). */
const handed = (sid: string, id: string, text = 'after the turn') => enqueueMessage(sid, text, { id, onceById: true, heldReason: AFTER_TURN_REASON, sentBy: 'person' })

describe('a host hands back the held lines of sessions its leader took back', () => {
  it('lists only the after-turn rows of sessions it does not judge, as lines with their hold', async () => {
    await handed(TAKEN, 'qm-back-1')
    await handed(OWN, 'qm-own-1')
    await enqueueMessage(TAKEN, 'goes now', { id: 'qm-back-pending' })
    expect(await heldLinesForLeader()).toEqual([
      { sid: TAKEN, lines: [{ id: 'qm-back-1', message: 'after the turn', sentBy: 'person', held: { reason: AFTER_TURN_REASON } }] },
    ])
  })

  it('removes exactly the rows its leader holds, never one of a session it judges, and forgets it took them', async () => {
    await handed(TAKEN, 'qm-back-1')
    await handed(TAKEN, 'qm-back-2')
    await handed(OWN, 'qm-own-1')
    // The session it judges again is named, so its leader keeps the record of that line.
    expect(await dropLinesHandedBack({ [TAKEN]: ['qm-back-1'], [OWN]: ['qm-own-1'] })).toEqual({ removed: 1, skipped: [OWN] })
    expect((await getQueue(TAKEN)).map((m) => m.id)).toEqual(['qm-back-2'])
    expect((await getQueue(OWN)).map((m) => m.id)).toEqual(['qm-own-1'])
    // Handed to this host again later (the session went back to it): a hold here again, not "ran already".
    await handed(TAKEN, 'qm-back-1')
    expect((await getQueue(TAKEN)).map((m) => m.id).sort()).toEqual(['qm-back-1', 'qm-back-2'])
  })

  it('a drop asked again (its first answer lost) removes nothing more', async () => {
    await handed(TAKEN, 'qm-back-1')
    expect(await dropLinesHandedBack({ [TAKEN]: ['qm-back-1'] })).toEqual({ removed: 1, skipped: [] })
    expect(await dropLinesHandedBack({ [TAKEN]: ['qm-back-1'] })).toEqual({ removed: 0, skipped: [] })
  })

  it('a held row a stand-in sent is handed back naming it, so its leader releases it as that stand-in\'s own send', async () => {
    await enqueueMessage(TAKEN, 'Is the page up?', { id: 'qm-run-1', onceById: true, heldReason: AFTER_TURN_REASON, sentBy: 'agent', standIn: 'test-run' })
    expect(await heldLinesForLeader()).toEqual([
      { sid: TAKEN, lines: [{ id: 'qm-run-1', message: 'Is the page up?', sentBy: 'agent', standIn: 'test-run', held: { reason: AFTER_TURN_REASON } }] },
    ])
  })

  it('and a notice of Walnut\'s own is handed back with the send it was', async () => {
    await enqueueMessage(TAKEN, 'Two answers wait.', { id: 'qm-note-1', onceById: true, heldReason: AFTER_TURN_REASON, sentBy: 'agent', sentAs: { source: 'walnut-notify' } })
    expect((await heldLinesForLeader())[0]!.lines).toEqual([expect.objectContaining({ id: 'qm-note-1', sentAs: { source: 'walnut-notify' } })])
  })

  it('a line held for a cold session\'s next wake is handed back the same way, with its send', async () => {
    await enqueueMessage(TAKEN, 'when it wakes', { id: 'qm-cold-1', onceById: true, heldReason: COLD_HOLD_REASON, coldSend: { source: 'api-agent' }, sentBy: 'agent' })
    expect(await heldLinesForLeader()).toEqual([
      { sid: TAKEN, lines: [{ id: 'qm-cold-1', message: 'when it wakes', sentBy: 'agent', held: { reason: COLD_HOLD_REASON, coldSend: { source: 'api-agent' } } }] },
    ])
    expect(await dropLinesHandedBack({ [TAKEN]: ['qm-cold-1'] })).toEqual({ removed: 1, skipped: [] })
    expect(await getQueue(TAKEN)).toEqual([])
  })
})
