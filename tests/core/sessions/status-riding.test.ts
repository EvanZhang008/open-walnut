/**
 * What rides a session's next message about the tasks it follows (src/core/sessions/status-riding.ts):
 * one item per task (the newest turn notice, a completion kept past a later stop, the newest status
 * line inside the notice), only what a message carried is taken off it, and the items survive a
 * restart. Guard: every org edge and every status line goes through this one store, so no node hears
 * the same change twice, and org-follow.ts never writes into a session queue itself.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-status-riding'))
/** A slow disk: the next write waits for `free`. */
const disk = vi.hoisted(() => ({ slow: undefined as Promise<void> | undefined, begun: () => {}, free: () => {}, landed: Promise.resolve() as Promise<unknown> }))
vi.mock('../../../src/core/config-store.js', async (original) => {
  const real = await original<typeof import('../../../src/core/config-store.js')>()
  const slowly = async (wait: Promise<void>, a: Parameters<typeof real.writeFileAtomic>) => { disk.begun(); await wait; await real.writeFileAtomic(...a) }
  return { ...real, writeFileAtomic: (...a: Parameters<typeof real.writeFileAtomic>) => { const wait = disk.slow; disk.slow = undefined; return wait ? disk.landed = slowly(wait, a) : real.writeFileAtomic(...a) } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { clearRiding, decisionToldTo, flushRidingForTest, loadRiding, noticeKeysSince, noticeToldSince, pendingRiding, rideLine, rideNotice, ridingKeys, stopRiding } from '../../../src/core/sessions/status-riding.js'
import { orgNoticeText, reportsToOrgNode, STOP_QUOTE_MAX } from '../../../src/core/sessions/org-follow.js'
import { EXTERNAL_SESSION_IMPORT_TAG, PLUGIN_RUN_TAG, PROGRAM_RUN_TAG } from '../../../src/core/types.js'

// A real envelope's shape (open tag, newline, body, newline, close tag), as org-follow.ts writes it.
const notice = (word: string) => `<walnut-message kind="notification" from="Walnut" outcome="stopped">\n${word}\n\nNext:\n  walnut tools call task_get\n</walnut-message>`

beforeEach(async () => {
  clearRiding()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterAll(async () => { clearRiding(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('one item per task', () => {
  it('a newer stop replaces the older, a completion stays, and the status line sits inside the notice', () => {
    rideNotice('s', 't1', 'stopped', notice('STOP-1'), 1_000)
    rideNotice('s', 't1', 'stopped', notice('STOP-2'), 2_000)
    rideLine('s', 't1', '- "A" (t1): Working → Waiting at 10:00 UTC.', 2_500)
    rideLine('s', 't2', '- "B" (t2): Waiting → Needs you at 10:01 UTC.', 2_600)
    const text = pendingRiding('s', 3_000)!.text
    expect(text).not.toContain('STOP-1')
    expect(text.match(/STOP-2/g)).toHaveLength(1)
    // t1's line rides inside its notice, before Next:, never in the plain list too.
    expect(text).toContain('Its status now (Walnut\'s record): "A" (t1): Working → Waiting')
    expect(text.indexOf('Its status now')).toBeLessThan(text.lastIndexOf('Next:'))
    expect(text.match(/\(t1\)/g)).toHaveLength(1)
    expect(text).toContain('"B" (t2)')
    rideNotice('s', 't3', 'completed', notice('DONE'), 4_000)
    rideNotice('s', 't3', 'stopped', notice('REOPENED-STOP'), 5_000)
    const both = pendingRiding('s', 6_000)!.text
    expect(both).toContain('DONE')
    expect(both.indexOf('DONE')).toBeLessThan(both.indexOf('REOPENED-STOP'))
  })

  it('a delayed notice reads live status, never a recovered error or reopened completion', () => {
    rideNotice('s', 't1', 'error', notice('OLD-ERROR'), 1_000)
    rideLine('s', 't1', '- stale failure', 1_001)
    rideNotice('s', 't2', 'completed', notice('OLD-DONE'), 1_002)
    const live = new Map([
      ['t1', { line: '- Permission approval needed.', state: 'needs', error: false }],
      ['t2', { line: '- Work resumed.', state: 'working', error: false }],
    ])
    const pending = pendingRiding('s', 2_000, live)!
    expect(pending.text).toContain('Permission approval needed')
    expect(pending.text).toContain('Work resumed')
    expect(pending.text).not.toMatch(/OLD-ERROR|OLD-DONE|stale failure/)
    // A new status written while this read was on its way still rides the next message.
    rideLine('s', 't1', '- A newer change.', 2_001)
    pending.markTold()
    expect(pendingRiding('s', 3_000)!.text).toContain('A newer change')
  })

  it('a current failure keeps its notice and carries the live line inside it', () => {
    rideNotice('s', 't1', 'error', notice('REAL-ERROR'), 1_000)
    const live = new Map([['t1', { line: '- Live failure.', state: 'needs', error: true }]])
    const pending = pendingRiding('s', 2_000, live)!
    expect(pending.text).toContain('REAL-ERROR')
    expect(pending.text).toContain('Its status now')
    expect(pending.text).toContain('Live failure')
    pending.markTold()
    expect(pendingRiding('s', 3_000)).toBeNull()
  })

  it('a message takes off only what it carried', () => {
    rideNotice('s', 't1', 'stopped', notice('OLD'), 1_000)
    const pending = pendingRiding('s', 1_500)!
    rideLine('s', 't1', '- "A" (t1): moved later.', 2_000)
    pending.markTold()
    expect(ridingKeys('s')).toEqual(['t1'])
    const next = pendingRiding('s', 3_000)!.text
    expect(next).not.toContain('OLD')
    expect(next).toContain('moved later')
  })

  it('survives a restart and drops what is days old', async () => {
    rideNotice('s', 't1', 'completed', notice('KEPT'), Date.now())
    rideLine('s', 'old', '- old', Date.now() - 4 * 24 * 60 * 60_000)
    await flushRidingForTest()
    // Queue state lives in cache/, which git sync never carries to the companion.
    expect(JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'cache', 'status-riding.json'), 'utf8')).sessions.s.t1.end.text).toContain('KEPT')
    clearRiding()
    expect(await loadRiding()).toBe(1)
    expect(pendingRiding('s')!.text).toContain('KEPT')
  })
})

describe('a move a notice told is not told again', () => {
  it('a status line after a told notice of the same move is dropped; one of a later move rides', () => {
    rideNotice('s', 't1', 'completed', notice('DONE'), 10_000)
    pendingRiding('s', 11_000)!.markTold()
    expect(noticeToldSince('s', 't1', 9_000)).toBe(true)
    // The status move behind that completion settles 90 s later: no news.
    expect(rideLine('s', 't1', '- "A" (t1): Working → Done at 10:00 UTC.', 100_000, 10_500)).toBe(false)
    expect(pendingRiding('s', 100_000)).toBeNull()
    // A move long after the notice is news.
    expect(rideLine('s', 't1', '- "A" (t1): Done → Working at 11:00 UTC.', 4_000_000, 3_900_000)).toBe(true)
    // The team note reads which tasks the session heard by notice since its last note.
    expect([...noticeKeysSince('s', 0)]).toEqual(['t1'])
    expect(noticeKeysSince('s', 20_000).size).toBe(0)
  })

  it('past the cap a status line goes before a notice, and a completion last', () => {
    rideNotice('s', 'done', 'completed', notice('DONE'), 1)
    rideNotice('s', 'stop', 'stopped', notice('STOP'), 2)
    for (let i = 0; i < 25; i++) rideLine('s', `l${i}`, `- line ${i}`, 10 + i)
    const keys = ridingKeys('s')
    expect(keys).toHaveLength(20)
    expect(keys).toContain('done')
    expect(keys).toContain('stop')
  })

  it('a stop writes the save still waiting before it clears', async () => {
    rideNotice('s', 't9', 'completed', notice('LAST'), Date.now())
    // The stop's save is the one still waiting: it is on disk once the stop's promise resolves.
    await stopRiding()
    expect(await loadRiding()).toBe(1)
    expect(pendingRiding('s')!.text).toContain('LAST')
  })
})

describe('a save slower than the next one', () => {
  // A test that fails halfway lets the write and its own wait go too.
  afterEach(() => { disk.free(); disk.begun() })
  /** A save by the timer that hangs in the disk, then what `later` tells; the hung one goes on at `free`. */
  const hung = async () => {
    const begun = new Promise<void>((r) => { disk.begun = r })
    disk.slow = new Promise<void>((r) => { disk.free = r })
    rideNotice('s', 't1', 'stopped', notice('FIRST'), Date.now(), 'first')
    pendingRiding('s')!.markTold()
    await begun
    rideNotice('s', 't1', 'stopped', notice('SECOND'), Date.now(), 'second')
    pendingRiding('s')!.markTold()
  }
  it.each([['a flush', flushRidingForTest], ['a stop', stopRiding]] as const)('never puts the older state back over it (%s)', async (_how, last) => {
    await hung()
    const written = last()
    // The later one has all the time it needs, were it not to wait for the one before it.
    for (let turn = 0; turn < 200; turn++) await new Promise((r) => setImmediate(r))
    disk.free(); await written; await disk.landed
    clearRiding(); await loadRiding()
    expect(decisionToldTo('s', 't1')).toBe('second')
  })

  it('is waited for by a stop with nothing newer to write', async () => {
    const begun = new Promise<void>((r) => { disk.begun = r })
    disk.slow = new Promise<void>((r) => { disk.free = r })
    rideNotice('s', 't1', 'completed', notice('LAST'), Date.now())
    await begun
    const written = stopRiding()
    disk.free(); await written
    expect(await loadRiding()).toBe(1)
  })
})

describe('who reports to an org node, and in what words', () => {
  it('a top-level task and a VP do; a worker, Main, an ask, a plugin task and a snoozed task do not', () => {
    expect(reportsToOrgNode({})).toBe(true)
    expect(reportsToOrgNode({ org_role: 'lead' })).toBe(true)
    expect(reportsToOrgNode({ parent_task_id: 'p' })).toBe(false)
    expect(reportsToOrgNode({ org_role: 'main' })).toBe(false)
    expect(reportsToOrgNode({ walnut_agent: true })).toBe(false)
    expect(reportsToOrgNode({ plugin_only: '@test-run' })).toBe(false)
    // An imported program's run nobody wrote to (PROGRAM_RUN_TAG): that program's work, followed by no node.
    expect(reportsToOrgNode({ tags: [EXTERNAL_SESSION_IMPORT_TAG, PROGRAM_RUN_TAG] })).toBe(false)
    expect(reportsToOrgNode({ tags: [EXTERNAL_SESSION_IMPORT_TAG] })).toBe(true)
    // A program's run a plugin's job runs in Walnut (PLUGIN_RUN_TAG), with no import tag: the same.
    expect(reportsToOrgNode({ tags: [PLUGIN_RUN_TAG] })).toBe(false)
    expect(reportsToOrgNode({ user_status: { state: 'waiting', snoozed: { until: '2026-12-01' } } as never })).toBe(false)
    expect(orgNoticeText('Your subtask "X" (t) stopped.')).toBe('A task you follow, "X" (t) stopped.')
    expect(STOP_QUOTE_MAX).toBeLessThan(4_000)
  })
})

describe('guard: one store, no queue writes of its own', () => {
  it('org-follow.ts rides through status-riding.ts and never writes into a session itself', async () => {
    const src = await fs.readFile(path.join(process.cwd(), 'src/core/sessions/org-follow.ts'), 'utf8')
    expect(src).toMatch(/rideNotice\(/)
    expect(src).not.toMatch(/deliverToSession|sendMessageToSession|enqueueMessage/)
  })

  it('status-riding.ts holds the only ride-along map; status-push.ts writes through it', async () => {
    const push = await fs.readFile(path.join(process.cwd(), 'src/core/sessions/status-push.ts'), 'utf8')
    expect(push).not.toMatch(/const riding = new Map/)
    expect(push).toMatch(/rideLine\(/)
    expect(push).toMatch(/return pendingRiding\(sessionId, now\)/)
    expect(push).toMatch(/listTasksByIds\(keys\)/)
    const send = await fs.readFile(path.join(process.cwd(), 'src/core/session-message-queue.ts'), 'utf8')
    expect(send).toMatch(/await pendingLiveStatusNote\(sessionId\)/)
  })
})
