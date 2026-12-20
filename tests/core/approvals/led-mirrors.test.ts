/**
 * The leader's mirrors of the asks the cloud companion keeps (src/core/approvals/led-mirrors.ts).
 *
 * Pinned:
 *   - a state is taken only from a record of the right shape, and never carries a wait token's
 *     hash, the asking write's hash inside the view, or the run that used the answer;
 *   - idempotent by id and rev: the same record again, or an older one, changes nothing, in
 *     whatever order they arrive; the newest rev is the mirror;
 *   - `lost` is the one mark that is not the companion's word: only on a mirror still open, the
 *     view untouched, shown as withdrawn, and cleared by a later record of the ask;
 *   - ended mirrors age out as the store's history does, a pending one never;
 *   - a follower keeps and reads none; a leader with the experiment off keeps none unless a mirror
 *     is still open (the switch stops new asks only), and reads one mirror by its id all the same.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('led-mirrors'))

const box = vi.hoisted(() => ({ follower: false, experiment: true }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/server-role.js')>()),
  isFollower: () => box.follower,
}))
vi.mock('../../../src/core/approvals/led-asks.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/approvals/led-asks.js')>()),
  ledAsksSwitchOn: async () => box.experiment,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  LOST_REASON, holdsLedMirror, importLedAskState, keepsLedMirrors, ledMirror, ledMirrorRows, ledMirrorsFile, listLedMirrors, mirrorView, noteLedAskLost, readLedAskState,
  type LedAskState,
} from '../../../src/core/approvals/led-mirrors.js'
import { APPROVAL_KEEP_MS } from '../../../src/core/approvals/types.js'

const ID = 'apr-C1Ab3_xYz09-QwErTy'
const OTHER = 'apr-C1Zz3_xYz09-QwErTy'
const HASH = 'a'.repeat(64)
const T0 = Date.parse('2026-06-01T12:00:00Z')

function view(id = ID, over: Record<string, unknown> = {}) {
  return {
    id, status: 'pending', what: 'Push the release', mode: 'tap', digest: 'd'.repeat(64),
    createdAt: new Date(T0).toISOString(), expiresAt: new Date(T0 + 30 * 24 * 3_600_000).toISOString(),
    requester: { host: 'build-box', taskId: 't-marina-01', sessionId: 's-marina-01', taskTitle: 'Release the marina build' },
    singleUse: true, untilBack: true, owner: 'companion', led: { host: 'build-box', epoch: 2 },
    ...over,
  }
}
/** A journal record as the companion writes one (led-state.ts). */
function record(rev: number, over: Record<string, unknown> = {}, id = ID) {
  const v = view(id, over)
  return { kind: 'approval-state', seq: rev, at: T0, opId: `as-${id}-${rev}`, askId: id, stateRev: rev, view: v, ended: v.status !== 'pending', led: { host: 'build-box', epoch: 2 }, askKeyHash: HASH }
}
const state = (rev: number, over: Record<string, unknown> = {}, id = ID) => readLedAskState(record(rev, over, id)) as LedAskState
/** Answered a minute ago: an ended mirror is history for APPROVAL_KEEP_MS from its answer, then it ages out. */
const approved = { status: 'approved', answer: { decision: 'approve', at: new Date(Date.now() - 60_000).toISOString(), mode: 'tap', device: { name: 'Test iPhone', kind: 'iphone' } } }

beforeEach(async () => {
  Object.assign(box, { follower: false, experiment: true })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

describe('a record is a state only in the companion\'s shape', () => {
  it('takes the record the companion writes, with the asking write\'s hash beside the view and no hash inside it', () => {
    const got = readLedAskState({ ...record(7), view: { ...view(), waitTokenHash: 'w'.repeat(64), moreWaitTokenHashes: ['x'.repeat(64)], askKeyHash: HASH, consumedBy: 'c'.repeat(64) } })
    expect(got).toMatchObject({ id: ID, rev: 7, ended: false, led: { host: 'build-box', epoch: 2 }, askKeyHash: HASH })
    expect(Object.keys(got!.view).filter((k) => /hash|consumedBy/i.test(k))).toEqual([])
    expect(readLedAskState(record(8, approved))).toMatchObject({ ended: true, view: { status: 'approved' } })
  })

  it('refuses every other shape', () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ['an id the Mac made', { ...record(1), askId: 'apr-Ab3_xYz09-Qw' }],
      ['no id', { ...record(1), askId: undefined }],
      ['a view of another ask', { ...record(1), view: view(OTHER) }],
      ['a view that is not a led ask\'s', { ...record(1), view: { ...view(), owner: undefined } }],
      ['no view', { ...record(1), view: undefined }],
      ['a view with no request', { ...record(1), view: { ...view(), what: '' } }],
      ['a view with no asking host', { ...record(1), view: { ...view(), requester: {} } }],
      ['no rev', { ...record(1), stateRev: undefined }],
      ['a rev that is no count', { ...record(1), stateRev: '5' }],
      ['a rev of zero', { ...record(1), stateRev: 0 }],
      ['a rev that is not finite', { ...record(1), stateRev: Infinity }],
      ['no lead', { ...record(1), led: undefined }],
      ['a lead with no epoch', { ...record(1), led: { host: 'build-box' } }],
    ]
    for (const [what, raw] of bad) expect(readLedAskState(raw), what).toBeNull()
  })
})

describe('idempotent by id and rev', () => {
  it('the same record again, and an older one, change nothing; the newest rev is the mirror in any order', async () => {
    const first = await importLedAskState(state(10))
    expect(first).toMatchObject({ applied: true, mirror: { id: ID, rev: 10, view: { status: 'pending' } } })
    expect(first.before).toBeUndefined()
    const again = await importLedAskState(state(10))
    expect(again.applied).toBe(false)
    expect(again.mirror).toEqual(first.mirror)
    const newer = await importLedAskState(state(30, approved))
    expect(newer).toMatchObject({ applied: true, before: { rev: 10 }, mirror: { rev: 30, ended: true, view: { status: 'approved' } } })
    // One written between the two arrives last: skipped.
    const late = await importLedAskState(state(20, { summary: 'A late word' }))
    expect(late.applied).toBe(false)
    expect((await ledMirror(ID))?.view).toMatchObject({ status: 'approved' })
    expect((await ledMirror(ID))?.view.summary).toBeUndefined()
    // Another ask's states are its own.
    expect((await importLedAskState(state(5, {}, OTHER))).applied).toBe(true)
    expect((await listLedMirrors({ status: 'all' })).map((v) => v.id).sort()).toEqual([ID, OTHER].sort())
    expect((await listLedMirrors()).map((v) => v.id)).toEqual([OTHER])
  })

  it('states that arrive together are applied one after another: the newest wins', async () => {
    await Promise.all([40, 10, 30, 20, 50].map((rev) => importLedAskState(state(rev, { what: `Step ${rev}` }))))
    expect(await ledMirror(ID)).toMatchObject({ rev: 50, view: { what: 'Step 50' } })
  })

  it('a test run\'s mirror is listed for that run alone', async () => {
    await importLedAskState(state(1, { testRun: 'probe-run' }))
    expect(await listLedMirrors()).toEqual([])
    expect((await listLedMirrors({ viewer: 'probe-run' })).map((v) => v.id)).toEqual([ID])
  })
})

describe('lost with the companion\'s data', () => {
  it('marks only a mirror still open, leaves its view, shows it withdrawn, counts it no more, and a later record clears it', async () => {
    await importLedAskState(state(10))
    expect(await noteLedAskLost(OTHER), 'no such mirror').toBe(false)
    expect(await noteLedAskLost(ID)).toBe(true)
    expect(await noteLedAskLost(ID), 'marked once').toBe(false)
    const m = (await ledMirror(ID))!
    expect(m.view.status).toBe('pending')
    expect(mirrorView(m)).toMatchObject({ status: 'canceled', canceledReason: LOST_REASON, canceledAt: m.lost!.at })
    expect(await listLedMirrors()).toEqual([])
    expect((await listLedMirrors({ status: 'all' }))[0]).toMatchObject({ id: ID, status: 'canceled' })
    expect(await ledMirrorRows()).toEqual([])
    // The companion says it again: it has the ask.
    await importLedAskState(state(11))
    expect((await ledMirror(ID))?.lost).toBeUndefined()
    expect((await ledMirrorRows()).map((r) => r.id)).toEqual([ID])
    // A decided mirror keeps what was decided.
    await importLedAskState(state(12, approved))
    expect(await noteLedAskLost(ID)).toBe(false)
    expect(mirrorView((await ledMirror(ID))!).status).toBe('approved')
  })
})

describe('what the fence and the caps read', () => {
  it('rows carry the asking write\'s hash and no wait token: nothing here can read or spend a mirror', async () => {
    await importLedAskState(state(10))
    const rows = await ledMirrorRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: ID, status: 'pending', singleUse: true, waitTokenHash: '', askKeyHash: HASH, owner: 'companion' })
  })

  it('ended mirrors age out as the history does; a pending one stays however old', async () => {
    const old = new Date(Date.now() - APPROVAL_KEEP_MS - 60_000).toISOString()
    await importLedAskState(state(10, { ...approved, answer: { ...approved.answer, at: old }, createdAt: old }))
    await importLedAskState(state(10, { createdAt: old }, OTHER))
    // The next write prunes.
    await importLedAskState(state(1, {}, 'apr-C1Yy3_xYz09-QwErTy'))
    expect((await listLedMirrors({ status: 'all' })).map((v) => v.id).sort()).toEqual([OTHER, 'apr-C1Yy3_xYz09-QwErTy'].sort())
  })
})

describe('who keeps mirrors', () => {
  it('a follower, and a leader with the experiment off and no mirror open, list and count none; the file is left as it is', async () => {
    // Open as its owner last said, and past its own end: nobody can still answer it.
    await importLedAskState(state(10))
    const before = fs.readFileSync(ledMirrorsFile(), 'utf8')
    for (const who of [{ follower: true, experiment: true }, { follower: false, experiment: false }]) {
      Object.assign(box, who)
      expect(await keepsLedMirrors()).toBe(false)
      expect(await listLedMirrors({ status: 'all' })).toEqual([])
      expect(await ledMirrorRows()).toEqual([])
    }
    // A follower holds no mirror at all.
    Object.assign(box, { follower: true, experiment: true })
    expect(await ledMirror(ID)).toBeUndefined()
    expect(await holdsLedMirror(ID)).toBe(false)
    expect(fs.readFileSync(ledMirrorsFile(), 'utf8')).toBe(before)
    Object.assign(box, { follower: false, experiment: true })
    expect((await ledMirror(ID))?.rev).toBe(10)
  })

  it('the experiment off on the leader: one mirror is still read by its id, and the mirrors are kept while one is open, until it ends, is lost or is past its own end', async () => {
    const later = new Date(Date.now() + 3_600_000).toISOString()
    Object.assign(box, { follower: false, experiment: false })
    await importLedAskState(state(10, approved))
    // By its id: what the relay of that ask and the telling of its answer read.
    expect((await ledMirror(ID))?.rev).toBe(10)
    expect(await holdsLedMirror(ID)).toBe(true)
    expect(await holdsLedMirror(OTHER)).toBe(false)
    expect(await keepsLedMirrors()).toBe(false)

    // An ask the companion took while the switch was on, still open: listed and counted until it ends.
    await importLedAskState(state(1, { expiresAt: later }, OTHER))
    expect(await keepsLedMirrors()).toBe(true)
    expect((await listLedMirrors()).map((v) => v.id)).toEqual([OTHER])
    expect((await ledMirrorRows()).map((r) => r.id).sort()).toEqual([ID, OTHER].sort())
    // Past its own end on this leader's clock: not kept for it any more.
    expect(await keepsLedMirrors(Date.parse(later) + 1)).toBe(false)
    // Lost with the companion's data: nothing left to hear of it.
    expect(await noteLedAskLost(OTHER)).toBe(true)
    expect(await keepsLedMirrors()).toBe(false)
    // The owner says it again, then ends it: kept while open, not after.
    await importLedAskState(state(2, { expiresAt: later }, OTHER))
    expect(await keepsLedMirrors()).toBe(true)
    await importLedAskState(state(3, { ...approved, expiresAt: later }, OTHER))
    expect(await keepsLedMirrors()).toBe(false)
    expect(await listLedMirrors({ status: 'all' })).toEqual([])
    expect(await holdsLedMirror(OTHER)).toBe(true)
  })
})
