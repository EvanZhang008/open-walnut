/**
 * A message for a live session of another engine that does not take it now, at every door of this host while
 * its server is away (offline-host-core.ts notDelivered): the engine says for certain that nothing was
 * written (a turn runs and takes no words, its budget is paused, its worker is being taken over, it just
 * ended), and each door keeps the message or gives it back, never "it may be there". Only a write that broke
 * off is told so, and is then never kept. Real: the offline host and its journal. Faked: the engine's answer.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, JHOME, journalHost, journalTmpDir, jslice, SID_B, TASK_B } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type DeliverResult, type HostSlice, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { pickHostTriggerTarget } from '../../src/core/routines/host-trigger-target.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'

const T0 = Date.parse('2026-12-20T12:00:00Z')
const SID_C = 'cccccccc-3333-4333-8333-333333333333'
const TASK_C = 'mtaskccc-0003'
const ASKED = 'rq-0c0c0c0c0c0c'
const CALL = 'oc-0123456789abcdef'
const FAR = { sid: 'dddddddd-1111-4111-8111-111111111111', host: 'newdev', taskId: 'mlead-0001', title: 'Lead' }

afterEach(() => cleanupJournalDirs())

/** C runs on another engine, its turn open; B, a Claude session, works for it and answers it. */
function world(answer: DeliverResult, on = true) {
  const tried: string[] = []
  const base = jslice()
  const slice: HostSlice = {
    ...base,
    sessions: [...base.sessions, { sid: SID_C, taskId: TASK_C, title: 'Painter', acp: true, noResume: true, runtimeId: 'acp-c' }],
    tasks: [...base.tasks, { id: TASK_C, title: 'Painter', phase: 'IN_PROGRESS', project: 'Acme', session_id: SID_C }],
    requests: [{ id: ASKED, fromSessionId: SID_C, toSessionId: SID_B, toTaskId: TASK_B, preview: 'build it', status: 'pending', createdAt: '2026-12-20T11:00:00Z', deadlineAt: T0 + 3_600_000 }],
  }
  const h = journalHost(journalTmpDir(), { now: T0 }, { drains: [...JOURNAL_V2_DRAINS, 'held-op'] })
  const give = async (_sid: string, text: string) => { tried.push(text); return answer }
  const deps: OfflineHostDeps = {
    ...h.deps, isLive: (sid) => sid !== SID_C, engineLive: (sid) => sid === SID_C, engineDirect: () => on, turnActive: (sid) => sid === SID_C,
    deliver: give, resume: async (_home, sid, text) => give(sid, text), triggerTarget: pickHostTriggerTarget,
  }
  const host = createOfflineHost(deps)
  host.configure(slice)
  const kinds = () => (h.journal.records(JHOME) as unknown as Array<{ kind: string; unsure?: boolean }>).map((r) => (r.unsure ? `${r.kind}:unsure` : r.kind))
  return { host, tried, kinds }
}
type World = ReturnType<typeof world>

/** The gateway's away path (daemon-standalone.ts): this host's own answer, else the call is kept for the server. */
async function own(w: World, args: Record<string, unknown>): Promise<string> {
  const payload = { name: 'task_send', args, callId: CALL }
  const r = await w.host.handle(JHOME, SID_B, 'tools.call', payload)
  const said = r.ok || r.error.code !== 'hub_unreachable' ? r : w.host.holdWrite(JHOME, SID_B, 'tools.call', payload)!
  return said.ok ? ((said.result as { held?: boolean }).held ? 'kept' : 'delivered') : said.error.code
}
const codeOf = (r: { ok: boolean; error?: { code: string; detail?: unknown } }) => (r.ok ? 'delivered' : (r.error!.detail as { why?: string } | undefined)?.why === 'not_started' ? 'kept' : r.error!.code)
const follower = (w: World, more: Record<string, unknown>) => w.host.handleFollowerPeer(JHOME, { resume: true, online: false, fromSessionId: SID_B, toSessionId: SID_C, text: 'The page is ready.', messageId: 'qm-f-1', opId: 'op-f-0000001', ...more })

/** Each way in, what its sender hears, and how that reads when nothing was written: `kept` for the server, or given back as not running. */
const DOORS: Array<[string, (w: World) => Promise<string>, 'kept' | 'not_running']> = [
  ['a message of a session here', (w) => own(w, { to: TASK_C, text: 'The page is ready.' }), 'kept'],
  ['an answer of a session here', (w) => own(w, { in_reply_to: ASKED, text: 'The page is built.' }), 'kept'],
  ['a message the host\'s own server carries', async (w) => codeOf(await follower(w, { kind: 'send', toTaskId: TASK_C })), 'kept'],
  ['an answer the host\'s own server carries', async (w) => codeOf(await follower(w, { kind: 'reply', requestId: ASKED, replierTaskId: TASK_B })), 'kept'],
  ['a message from another machine', async (w) => codeOf(await w.host.deliverFromLeader(JHOME, { kind: 'peer', from: FAR, to: TASK_C, text: 'The page is ready.', messageId: 'qm-l-1', start: true })), 'kept'],
  ['an answer from another machine', async (w) => codeOf(await w.host.deliverFromLeader(JHOME, { kind: 'text', toSid: SID_C, fromSessionId: FAR.sid, text: 'Seven.', messageId: 'qm-l-2', reply: true, requestId: ASKED, start: true })), 'not_running'],
  ['the leader\'s own text, an approval\'s telling among them', async (w) => codeOf(await w.host.deliverFromLeader(JHOME, { kind: 'text', toSid: SID_C, text: 'Your ask was answered.', messageId: 'qm-l-3' })), 'not_running'],
  ['a person\'s message', async (w) => codeOf(await w.host.deliverHuman(JHOME, SID_C, 'Carry on.', 'qm-p-1', { person: true })), 'not_running'],
]

describe.each(DOORS)('%s, for a session of another engine', (_door, send, keptAs) => {
  it.each(['turn_active', 'budget_paused', 'worker_adopting', 'session_dead'])('nothing written (%s): kept or given back, never "it may be there"', async (code) => {
    const w = world({ ok: false, reason: 'it takes none now', code, notWritten: true })
    expect(await send(w)).toBe(keptAs)
    expect(w.tried).toHaveLength(1)
    // No request, no delivery: only the call kept for the server, where this host keeps it.
    expect(w.kinds().filter((k) => k !== 'op')).toEqual([])
  })

  it('neither known: said as a failure that may have written, never kept', async () => {
    expect(await send(world({ ok: false, reason: 'the engine failed at it' }))).toBe('internal')
  })

  it('the switch off: the engine is not tried', async () => {
    const w = world({ ok: true }, false)
    expect(['kept', 'not_running', 'not_running_here', 'needs_leader', 'hub_unreachable']).toContain(await send(w))
    expect(w.tried).toEqual([])
  })

  it('taken: delivered', async () => {
    expect(await send(world({ ok: true }))).toBe('delivered')
  })
})

it('a write that broke off is told as "may have been delivered" and written down so, never kept', async () => {
  for (const [door, send] of DOORS.slice(0, 7)) {
    const w = world({ ok: false, reason: 'no answer', mayHaveRun: true })
    expect(await send(w), door).toBe('hub_timeout')
    expect(w.kinds(), door).toContain('delivery:unsure')
    expect(w.kinds(), door).not.toContain('op')
  }
})

it('a trigger\'s fire is never tried on such a session: it stays due for the server', async () => {
  const w = world({ ok: true })
  expect(await w.host.deliverTrigger(JHOME, TASK_C, 'the build ended', 'qm-t-1')).toMatchObject({ ok: false })
  expect(await w.host.deliverTriggerTo(JHOME, TASK_C, { sid: SID_C, resume: false }, 'the build ended', 'qm-t-1')).toMatchObject({ ok: false })
  expect([w.tried, w.kinds()]).toEqual([[], []])
})
