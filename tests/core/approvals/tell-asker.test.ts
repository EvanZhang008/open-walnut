/**
 * The session that asked hears the answer (src/core/approvals/tell-asker.ts; 2026-11-07, the
 * user: "I approved the approval request but the source session didn't get notified, it should
 * get notified"). His case: a session asked with the approval_request op, ended its turn, and
 * nothing told it when he tapped Approve 76 minutes later. Every way a decision is made (Approve
 * or Deny in the web notice, the Mac app or the phone, the clock running out) tells the
 * asking session once, unless a waiting `walnut approve` read the decision itself; a withdrawal
 * tells no one. The ratchet at the end fails on a new place in the store that ends an approval
 * without announcing it, since announce() is where the asker is told.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-approvals-tell-asker'))

const sent: Array<{ sid: string; text: string; opts: Record<string, unknown> }> = []
vi.mock('../../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: vi.fn(async (sid: string, text: string, opts: Record<string, unknown>) => { sent.push({ sid, text, opts }) }),
}))
const phases: Record<string, string> = {}
vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: vi.fn(async (id: string) => ({ id, phase: phases[id] ?? 'WAITING' })),
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: vi.fn(async (sid: string) => (sid === 'sess-asker' ? { claudeSessionId: 'sess-asker', taskId: 'task-asker' }
    // A session this server holds on a host, under the task that has another live session too.
    : sid === 'sess-on-host' ? { claudeSessionId: 'sess-on-host', taskId: 'task-replaced', host: 'build-box' } : null)),
  getSessionsForTask: vi.fn(async (taskId: string) => (taskId === 'task-replaced' ? [{ claudeSessionId: 'sess-new', taskId, process_status: 'idle' }] : [])),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { answerApproval, cancelApproval, createApproval, getApproval, noteAskerRead, sweepExpired, waitApproval, _resetApprovalTimersForTesting } from '../../../src/core/approvals/store.js'
import { _resetToldForTesting, askerNoticeFor, rearmAskerNotices, targetSession, tellAsker, tellHeldAsker } from '../../../src/core/approvals/tell-asker.js'

const requester = { host: 'clouddev', sessionId: 'sess-asker', taskId: 'task-asker', command: 'git push origin main' }

beforeEach(async () => {
  _resetApprovalTimersForTesting()
  _resetToldForTesting(0)
  sent.length = 0
  for (const k of Object.keys(phases)) delete phases[k]
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function toldOnce(sid: string, outcome: string): Promise<string> {
  await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0), { timeout: 3_000 })
  await new Promise((r) => setTimeout(r, 50))
  expect(sent).toHaveLength(1)
  expect(sent[0].sid).toBe(sid)
  expect(sent[0].text).toContain(`outcome="${outcome}"`)
  // A Walnut notice about its own request (it reaches Main and a VP with the org off too); an
  // answer ends a wait parked on it, an expiry only interrupts one.
  expect(sent[0].opts.source).toBe('walnut-notify')
  expect(sent[0].opts.endsWait).toBe(outcome === 'expired' ? undefined : true)
  return sent[0].text
}

describe('the asking session hears the decision', () => {
  it('a tap Approve in the web notice or on the phone', async () => {
    const { approval } = await createApproval({ what: 'Push the release', requester })
    await answerApproval(approval.id, { decision: 'approve', device: { name: 'MacBook', kind: 'mac-app' } })
    const text = await toldOnce('sess-asker', 'approved')
    expect(text).toContain(approval.id)
    // The result and what was asked lead the note, so its folded preview reads as the answer.
    expect(text).toMatch(/\n?Approved: "Push the release"/)
    expect(text).toContain('git push origin main')
  })

  it('a single-use decision tells the session to consume before running', () => {
    const notice = askerNoticeFor({ id: 'apr-strict', what: 'One push', status: 'approved', requester,
      singleUse: true, answer: { decision: 'approve', at: new Date().toISOString(), mode: 'tap', device: { name: 'Mac', kind: 'mac-app' } } })
    expect(notice?.body).toContain('Do not run yet')
    expect(notice?.body).toContain('approval_consume')
    expect(notice?.body).not.toContain('Go ahead')
  })

  it('a request-only ask (its command ended) is told to rerun with --approval, strict or not', () => {
    const answer = { decision: 'approve' as const, at: new Date().toISOString(), mode: 'tap' as const, device: { name: 'Mac', kind: 'mac-app' as const } }
    const plain = askerNoticeFor({ id: 'apr-later', what: 'Publish', status: 'approved', requester, requestOnly: true, answer })
    expect(plain?.body).toContain('--approval apr-later')
    expect(plain?.body).toContain('has not run')
    expect(plain?.body).not.toContain('Go ahead')
    const strict = askerNoticeFor({ id: 'apr-later2', what: 'Push', status: 'approved', requester, requestOnly: true, singleUse: true, answer })
    expect(strict?.body).toContain('--approval apr-later2')
    expect(strict?.body).toContain('Do not run yet')
    expect(strict?.body).toContain('used once')
  })

  it('a Deny', async () => {
    const { approval } = await createApproval({ what: 'Push the release', requester })
    await answerApproval(approval.id, { decision: 'deny', device: { name: 'iPhone', kind: 'iphone' } })
    expect(await toldOnce('sess-asker', 'denied')).toContain('Do not take that step')
  })

  it('a tap on the phone, named in the note', async () => {
    const { approval } = await createApproval({ what: 'Publish', requester })
    await answerApproval(approval.id, { decision: 'approve', device: { name: 'Test’s iPhone', kind: 'iphone' } })
    const text = await toldOnce('sess-asker', 'approved')
    expect(text).toContain('with a tap on Test’s iPhone')
    expect(text).not.toMatch(/Face ID|Touch ID|signed/)
  })

  it('the clock running out', async () => {
    const { approval } = await createApproval({ what: 'Push', requester, timeoutMs: 10_000, untilBack: false })
    vi.useFakeTimers({ now: Date.now() + 11_000, toFake: ['Date'] })
    try { expect(await sweepExpired()).toBe(1) } finally { vi.useRealTimers() }
    expect(await toldOnce('sess-asker', 'expired')).toContain(approval.id)
  })

  it('the task\'s live session when the asking one is gone', async () => {
    const { approval } = await createApproval({ what: 'Push', requester: { host: 'h', sessionId: 'sess-gone', taskId: 'task-replaced' } })
    await answerApproval(approval.id, { decision: 'approve', device: { name: 'Mac', kind: 'mac-app' } })
    await toldOnce('sess-new', 'approved')
  })
})

describe('an ask taken on its host\'s word tells only the session the host named (types.ts hostWord)', () => {
  // What the leader reads of such an ask once it is back: its mirror's requester (led-mirror-effects.ts tellMirrorAsker).
  const named = { host: 'build-box', taskId: 'task-replaced', hostWord: true as const }

  it('a session this server does not hold: nobody, never the task\'s own live session, which did not ask', async () => {
    // Without the mark the task's live session is told, as ever.
    expect(await targetSession({ requester: { host: 'build-box', taskId: 'task-replaced', sessionId: 'sess-gone' } })).toEqual({ sessionId: 'sess-new', taskId: 'task-replaced' })
    expect(await targetSession({ requester: { ...named, sessionId: 'sess-gone' } })).toBeNull()
  })

  it('the named session, once this server holds it on that host under that task', async () => {
    expect(await targetSession({ requester: { ...named, sessionId: 'sess-on-host' } })).toEqual({ sessionId: 'sess-on-host', taskId: 'task-replaced' })
  })

  it('a session this server holds under another task, or on this machine, is not the one the host named: nobody', async () => {
    expect(await targetSession({ requester: { ...named, taskId: 'task-other', sessionId: 'sess-on-host' } })).toBeNull()
    // `sess-asker` is a session of this machine: a host's word never names it.
    expect(await targetSession({ requester: { host: 'build-box', taskId: 'task-asker', sessionId: 'sess-asker', hostWord: true } })).toBeNull()
  })
})

describe('nobody is told twice, or about their own withdrawal', () => {
  it('a waiting `walnut approve` that read the decision itself', async () => {
    _resetToldForTesting(300)
    const { approval, waitToken } = await createApproval({ what: 'Push', requester })
    const waiting = waitApproval(approval.id, waitToken, 5_000)
    await answerApproval(approval.id, { decision: 'approve', device: { name: 'Mac', kind: 'mac-app' } })
    expect((await waiting).approval.status).toBe('approved')
    await new Promise((r) => setTimeout(r, 600))
    expect(sent).toHaveLength(0)
  })

  it('an expiry the waiting command read itself', async () => {
    _resetToldForTesting(300)
    const { approval, waitToken } = await createApproval({ what: 'Push', requester, timeoutMs: 10_000, untilBack: false })
    vi.useFakeTimers({ now: Date.now() + 11_000, toFake: ['Date'] })
    try {
      expect(await sweepExpired()).toBe(1)
      expect((await waitApproval(approval.id, waitToken, 0)).approval.status).toBe('expired')
    } finally { vi.useRealTimers() }
    await new Promise((r) => setTimeout(r, 600))
    expect(sent).toHaveLength(0)
  })

  it('a browser step that held for its answer and got it in the same call', async () => {
    _resetToldForTesting(300)
    const { approval } = await createApproval({ what: 'Buy it', requester })
    await answerApproval(approval.id, { decision: 'approve', device: { name: 'Mac', kind: 'mac-app' } })
    await noteAskerRead(approval.id) // outward-asks.ts answerOutward / browser-v1.ts siteGate
    await new Promise((r) => setTimeout(r, 600))
    expect(sent).toHaveLength(0)
  })

  it('a closed task: its session is not woken', async () => {
    phases['task-asker'] = 'COMPLETE'
    _resetToldForTesting(60_000)
    const { approval } = await createApproval({ what: 'Push', requester })
    await answerApproval(approval.id, { decision: 'deny', device: { name: 'Mac', kind: 'mac-app' } })
    expect(await tellAsker(approval.id)).toBe('none')
    expect(sent).toHaveLength(0)
  })

  it('once: a second attempt finds it told', async () => {
    _resetToldForTesting(60_000)
    const { approval } = await createApproval({ what: 'Push', requester })
    await answerApproval(approval.id, { decision: 'approve', device: { name: 'Mac', kind: 'mac-app' } })
    expect(await tellAsker(approval.id)).toBe('told')
    expect(await tellAsker(approval.id)).toBe('read')
    expect(sent).toHaveLength(1)
    expect((await getApproval(approval.id))?.askerToldAt).toBeTruthy()
  })

  it('a restart inside the grace: the boot re-arms it', async () => {
    _resetToldForTesting(60_000)
    const { approval } = await createApproval({ what: 'Push', requester })
    await answerApproval(approval.id, { decision: 'approve', device: { name: 'Mac', kind: 'mac-app' } })
    _resetToldForTesting(0) // the restart: the timer is gone
    rearmAskerNotices([(await getApproval(approval.id))!])
    await toldOnce('sess-asker', 'approved')
  })

  it('a withdrawal by the asker', async () => {
    const { approval, waitToken } = await createApproval({ what: 'Push', requester })
    await cancelApproval(approval.id, waitToken, 'the script was stopped')
    await new Promise((r) => setTimeout(r, 200))
    expect(sent).toHaveLength(0)
  })

  it('an approval with no session or task behind it (a person\'s own script)', () => {
    expect(askerNoticeFor({ id: 'apr-1', what: 'x', status: 'approved', requester: { host: 'mac' } })).toBeNull()
  })
})

describe('a held ask\'s task hears when to ask again, or that it lapsed (held-asks.ts)', () => {
  const held = {
    id: 'held-1', what: 'Push the release', requester, reason: 'user_away' as const, state: 'released' as const,
    heldAt: '2026-11-25T08:00:00Z', until: '2026-11-26T08:00:00Z', releases: 1,
  }

  it('its asking session, woken from a wait it parked on the ask', async () => {
    expect(await tellHeldAsker({ kind: 'release', held })).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0].sid).toBe('sess-asker')
    expect(sent[0].text).toContain('outcome="ask_again"')
    expect(sent[0].text).toContain('git push origin main')
    expect(sent[0].opts).toMatchObject({ source: 'walnut-notify', taskId: 'task-asker', endsWait: true })
  })

  it('the task\'s live session when the asking one is gone; nobody for a closed task', async () => {
    const gone = { host: 'clouddev', sessionId: 'sess-gone', taskId: 'task-replaced' }
    expect(await tellHeldAsker({ kind: 'lapse', held: { ...held, requester: gone, state: 'lapsed' as const, lapsedWhy: 'deadline' as const } })).toBe(true)
    expect(sent.map((s) => [s.sid, /outcome="(\w+)"/.exec(s.text)?.[1]])).toEqual([['sess-new', 'lapsed']])
    phases['task-asker'] = 'COMPLETE'
    expect(await tellHeldAsker({ kind: 'release', held })).toBe(false)
    expect(sent).toHaveLength(1)
  })

  it('a send that fails throws (the sweep holds it again), never reads as "no session"', async () => {
    const { sendMessageToSession } = await import('../../../src/core/session-message-queue.js')
    vi.mocked(sendMessageToSession).mockRejectedValueOnce(new Error('queue refused'))
    await expect(tellHeldAsker({ kind: 'release', held })).rejects.toThrow('queue refused')
  })
})

describe('every decision in the store reaches announce()', () => {
  it('no function ends an approval without announcing what it changed', () => {
    const src = readFileSync('src/core/approvals/store.ts', 'utf8')
    const fns = src.split(/\n(?=export async function |async function |function )/)
    const enders = fns.filter((f) => /\.status = (?:'(?:expired|approved|denied|canceled)'|input\.decision)/.test(f) || /\.status = input\.decision === /.test(f))
    // settleClock only marks; its callers announce what it returns.
    const named = enders.map((f) => /function (\w+)/.exec(f)?.[1]).sort()
    expect(named).toEqual(['answerApproval', 'cancelInternal', 'createApproval', 'settleClock', 'withdrawTaskAsks'])
    for (const f of enders.filter((x) => !/function settleClock/.test(x))) expect(f, /function (\w+)/.exec(f)?.[1]).toMatch(/announce\(/)
    // settleClock marks the overdue ones expired: whoever calls it announces what it returns,
    // never drops it (a bare call left an approval expired with no one told).
    expect(src).not.toMatch(/^\s*settleClock\(file/m)
    for (const f of fns.filter((x) => /= settleClock\(file/.test(x))) expect(f, /function (\w+)/.exec(f)?.[1]).toMatch(/announce\((?:changed|settled|\[\.\.\.settled|out \? \[\.\.\.settled)/)
    expect(src).toMatch(/tellAskerLater\(rec\)/)
  })
})
