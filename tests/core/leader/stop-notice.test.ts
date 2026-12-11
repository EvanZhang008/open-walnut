/**
 * A leader's server tells the hosts' daemons it stops only for a planned restart, and reports what they
 * answered (src/core/leader/stop-notice.ts). Where the stop sends it: tests/web/stop-notice-first-guard.test.ts
 * and tests/e2e/leader-stop-notice-e2e.test.ts; the link's side: tests/providers/leader-stop-notice-link.test.ts;
 * the daemon's: tests/providers/leader-restart-hold-twins-e2e.test.ts.
 */
import { describe, it, expect } from 'vitest'
import { noticeHostsOfRestart, SWITCH_STOP_REASON } from '../../../src/core/leader/stop-notice.js'

type Told = { held: string[]; unanswered: string[] }

async function run(o: { follower?: boolean; reason?: string; planned?: string; plannedFails?: boolean; told?: Told; noticeFails?: boolean }) {
  let asked = 0
  let clock = 1_000
  const result = await noticeHostsOfRestart({
    follower: o.follower ?? false,
    reason: o.reason,
    plannedReason: async () => { if (o.plannedFails) throw new Error('unreadable'); return o.planned },
    notice: async () => { asked++; clock += 40; if (o.noticeFails) throw new Error('pool gone'); return o.told ?? { held: ['east', 'west'], unanswered: [] } },
    now: () => clock,
  })
  return { result, asked }
}

describe('noticeHostsOfRestart: only a leader, only for a restart', () => {
  const sent = { outcome: 'sent', held: ['east', 'west'], unanswered: [], ms: 40 }
  const none = { outcome: 'not_a_restart', held: [], unanswered: [], ms: 0 }

  it('a deploy\'s or an update\'s marker, or the server\'s own self-update, sends the notice once and reports who holds, and how long it took', async () => {
    for (const planned of ['deploy', 'companion-update', 'app-update']) {
      expect(await run({ reason: 'SIGTERM', planned }), planned).toEqual({ result: sent, asked: 1 })
    }
    expect(await run({ reason: 'self-update' })).toEqual({ result: sent, asked: 1 })
    // A handover's stop (src/web/handover/): the next version already holds the port beside this one.
    expect(await run({ reason: 'handover' })).toEqual({ result: sent, asked: 1 })
  })
  it('a host that did not answer in time is named as unanswered, not held', async () => {
    expect(await run({ planned: 'deploy', told: { held: ['east'], unanswered: ['west'] } }))
      .toEqual({ result: { outcome: 'sent', held: ['east'], unanswered: ['west'], ms: 40 }, asked: 1 })
  })
  it('a quit, a shutdown or a bare signal (no marker) sends nothing, so no host holds calls for a server not coming back', async () => {
    expect(await run({})).toEqual({ result: none, asked: 0 })
    expect(await run({ reason: 'SIGTERM' })).toEqual({ result: none, asked: 0 })
    expect(await run({ reason: 'SIGINT', planned: 'something-else' })).toEqual({ result: none, asked: 0 })
    expect(await run({ reason: 'SIGTERM', plannedFails: true })).toEqual({ result: none, asked: 0 })
  })
  it('a leader switch\'s stop sends none, a fresh deploy marker lying around or not: its hosts follow the switch', async () => {
    expect(SWITCH_STOP_REASON).toBe('leader-switch')
    expect(await run({ reason: SWITCH_STOP_REASON })).toEqual({ result: none, asked: 0 })
    expect(await run({ reason: SWITCH_STOP_REASON, planned: 'deploy' })).toEqual({ result: none, asked: 0 })
  })
  it('a follower leads nothing: it never sends one, a restart or not', async () => {
    expect(await run({ follower: true, planned: 'deploy' })).toEqual({ result: { outcome: 'follower', held: [], unanswered: [], ms: 0 }, asked: 0 })
  })
  it('a notice that fails never fails the stop: it reads as nobody told', async () => {
    expect(await run({ planned: 'deploy', noticeFails: true })).toEqual({ result: { outcome: 'sent', held: [], unanswered: [], ms: 40 }, asked: 1 })
  })
})
