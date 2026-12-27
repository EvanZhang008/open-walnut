/**
 * The requests this host's own sessions opened at a leader (opened-requests-core.ts), known from the
 * relayed call's answer: an answer to one is delivered here though no slice named it yet.
 *
 * 2026-12-26: a leader went 1 to 2 seconds after it opened two requests between two sessions of one
 * host. No slice and no copy round had named them, so both answers waited 17 minutes for the leader.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, gatewayCall, JHOME, journalHost, journalTmpDir, jslice, SID_A, SID_B, TASK_A, TASK_B } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type HostSlice, type OfflineSliceRequest } from '../../src/providers/offline-host-core.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { answeredByCall, openedByAnswer, OPENED_REQUEST_MAX_AGE_MS, OPENED_REQUESTS_MAX } from '../../src/providers/opened-requests-core.js'

const T0 = Date.parse('2026-12-26T18:37:28Z')
const RQ = 'rq-0a0a0a0a0a0a'
const at = (ms: number): Partial<HostSlice> => ({ asOf: T0 + ms, hash: `h${ms}` })
const listed = (id = RQ, o: Partial<OfflineSliceRequest> = {}): OfflineSliceRequest => ({
  id, fromSessionId: SID_A, toSessionId: SID_B, toTaskId: TASK_B, preview: 'listed', status: 'pending', createdAt: new Date(T0).toISOString(), deadlineAt: T0 + 3_600_000, ...o,
})

afterEach(() => cleanupJournalDirs())

function setup(o: { dir?: string; skew?: number } = {}) {
  // `skew`: this host's clock minus the leader's. The first copy arrives as it is made, a minute before.
  const skew = o.skew ?? 0
  const clock = { now: T0 - 60_000 + skew }
  const dir = o.dir ?? journalTmpDir()
  const h = journalHost(dir, clock, { drains: [...JOURNAL_V2_DRAINS, 'held-op'] })
  const delivered: Array<{ sid: string; text: string; messageId: string }> = []
  const host = createOfflineHost({
    ...h.deps,
    pendingPrompt: () => null,
    deliver: async (sid, text, messageId) => { delivered.push({ sid, text, messageId }); return { ok: true } },
  })
  host.configure(jslice(at(-60_000)))
  clock.now = T0 + skew
  /** A slice the leader made at T0 + ms comes the moment it is made. */
  const copyAt = (ms: number) => { clock.now = T0 + skew + ms; host.configure(jslice(at(ms))) }
  /** The leader's answer to a task_send of A, relayed by this host. */
  const opens = (id = RQ, result: Record<string, unknown> = {}, args: Record<string, unknown> = {}, name = 'task_send') => host.noteLeaderAnswer(JHOME, SID_A, 'tools.call',
    { name, args: { to: TASK_B, text: 'count the seed trays', ...args } }, { delivery: 'queued', requestId: id, targetSessionId: SID_B, targetTaskId: TASK_B, messageId: 'qm-1', ...result })
  const answer = (messageId = 'qm-answer-1', id: unknown = RQ) => gatewayCall(host, SID_B, 'task_send', { in_reply_to: id, text: 'forty trays', messageId })
  const kinds = () => h.journal.records(JHOME).map((r) => r.kind)
  return { clock, dir, host, journal: h.journal, delivered, opens, answer, kinds, copyAt }
}
const notHeld = { ok: false, error: { code: 'hub_unreachable', message: expect.stringContaining('is not held by this host') } }

describe('an answer to a request no slice named yet', () => {
  it('is delivered here once, as a copy\'s: a settle record, never a row', async () => {
    const h = setup()
    h.opens()
    expect(await h.answer()).toMatchObject({ ok: true, result: { targetSessionId: SID_A, repliedTo: RQ } })
    expect(h.delivered).toHaveLength(1)
    expect(h.delivered[0]).toMatchObject({ sid: SID_A })
    expect(h.delivered[0]!.text).toContain('count the seed trays')
    expect(h.kinds()).toEqual(['settle', 'delivery'])
    expect(h.journal.records(JHOME)[0]).toMatchObject({ requestId: RQ, status: 'replied' })
  })

  it('without the leader\'s answer it is not known, as before', async () => {
    const h = setup()
    expect(await h.answer()).toMatchObject(notHeld)
  })

  it('the host\'s own Walnut server hears of it with follower.pending, and its answer settles it the same', async () => {
    const h = setup()
    expect(h.host.pendingFor(JHOME, 0)).not.toHaveProperty('opened')
    h.opens()
    expect(h.host.pendingFor(JHOME, 0)).toMatchObject({ opened: [{ id: RQ, fromSessionId: SID_A, toSessionId: SID_B, toTaskId: TASK_B, preview: 'count the seed trays', openedAt: T0 }] })
    const reply = { kind: 'reply', fromSessionId: SID_B, toSessionId: SID_A, requestId: RQ, text: 'forty', messageId: 'qm-peer-1', opId: 'op-peer-1' }
    expect(await h.host.handleFollowerPeer(JHOME, reply)).toMatchObject({ ok: true, result: { repliedTo: RQ } })
    expect(h.kinds()).toEqual(['settle', 'delivery'])
    expect(await h.answer('qm-answer-2')).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    expect(h.delivered).toHaveLength(1)
  })

  it('only the one asked may answer it', async () => {
    const h = setup()
    h.opens()
    expect(await gatewayCall(h.host, SID_A, 'task_send', { in_reply_to: RQ, text: 'me' })).toMatchObject({ ok: false, error: { code: 'bad_request' } })
    expect(h.delivered).toEqual([])
  })

  it('while the leader answers, the answer is the leader\'s: its own list is the one to ask', async () => {
    const h = setup()
    h.opens()
    expect(await h.host.handleLocal(JHOME, SID_B, 'tools.call', { name: 'task_send', args: { in_reply_to: RQ, text: 'forty' } })).toBeNull()
    // One the slice names is delivered here, as before.
    h.host.configure(jslice({ ...at(1_000), requests: [listed()] }))
    expect(await h.host.handleLocal(JHOME, SID_B, 'tools.call', { name: 'task_send', args: { in_reply_to: RQ, text: 'forty' } })).toMatchObject({ ok: true })
  })
})

describe('which record of a request is read', () => {
  it('its own row first, then the slice, then this', async () => {
    const h = setup()
    h.opens()
    h.host.configure(jslice({ ...at(-1_000), requests: [listed()] }))
    expect(await gatewayCall(h.host, SID_A, 'request_get', { id: RQ })).toMatchObject({ ok: true, result: { request: { preview: 'listed' } } })
    // A row of this host's own with that id (the message the host delivered itself).
    await h.host.handleFollowerPeer(JHOME, { kind: 'send', fromSessionId: SID_A, toSessionId: SID_B, toTaskId: TASK_B, text: 'hi', messageId: 'qm-own-1', opId: 'op-own-1', ask: { id: RQ, preview: 'own', secs: 60 } })
    expect(await gatewayCall(h.host, SID_A, 'request_get', { id: RQ })).toMatchObject({ ok: true, result: { request: { preview: 'own' } } })
  })
})

describe('it stands only until the leader\'s list can speak for it', () => {
  it('a slice made after it was opened that does not name it: the leader settled it', async () => {
    const h = setup()
    h.opens()
    h.copyAt(1)
    expect(await h.answer()).toMatchObject(notHeld)
  })

  it('the same said by a probe of the copy held here', async () => {
    const h = setup()
    h.opens()
    h.clock.now = T0 + 5_000
    expect(h.host.holdsSlice(JHOME, 'h-60000', T0 + 5_000)).toBe(true)
    expect(await h.answer()).toMatchObject(notHeld)
  })

  it('a slice made before it was opened, arriving late, says nothing', async () => {
    const h = setup()
    h.opens()
    h.host.configure(jslice(at(-1)))
    expect(await h.answer()).toMatchObject({ ok: true })
  })

  it('one a slice named and the next does not is settled, whatever this host\'s clock said', async () => {
    const h = setup()
    h.opens()
    // This host's clock runs ahead of the leader's: both slices read as made before it was opened.
    h.host.configure(jslice({ ...at(-9_000), requests: [listed()] }))
    expect(h.host.pendingFor(JHOME, 0)).toMatchObject({ opened: [{ id: RQ }] })
    h.host.configure(jslice(at(-5_000)))
    expect(h.host.pendingFor(JHOME, 0)).not.toHaveProperty('opened')
    expect(await h.answer()).toMatchObject(notHeld)
  })

  it('the leader\'s clock is read from its last ack', async () => {
    const h = setup()
    h.host.ack(JHOME, { seqs: [], leaderNow: T0 + 30_000 })
    h.opens()
    h.host.configure(jslice(at(20_000)))
    expect(await h.answer()).toMatchObject({ ok: true })
  })

  // This host's clock minutes off, and no ack yet since this process started: the copies themselves say the leader's time.
  it.each([['ahead', 300_000], ['behind', -300_000]])('a clock five minutes %s changes neither rule', async (_what, skew) => {
    const h = setup({ skew })
    h.opens()
    expect(h.host.pendingFor(JHOME, 0)).toMatchObject({ opened: [{ id: RQ, openedAt: T0 }] })
    h.clock.now += 2_000
    h.host.configure(jslice(at(-1_000)))
    expect(h.host.pendingFor(JHOME, 0)).toMatchObject({ opened: [{ id: RQ }] })
    h.host.configure(jslice(at(1_000)))
    expect(h.host.pendingFor(JHOME, 0)).not.toHaveProperty('opened')
    expect(await h.answer()).toMatchObject(notHeld)
  })

  // A link that stalled hands a copy over late: made before the request, it says nothing of it, however late.
  it.each([1_000, 30_000, 70_000, 200_000])('a copy made before it was opened and %d ms on its way does not end it', async (late) => {
    const h = setup()
    h.opens()
    h.clock.now = T0 - 1_000 + late
    h.host.configure(jslice(at(-1_000)))
    expect(await h.answer()).toMatchObject({ ok: true })
  })

  it('a clock set since is read anew, once a second copy says the same', async () => {
    const h = setup()
    h.clock.now += 600_000
    h.host.configure(jslice(at(0)))
    h.clock.now += 20_000
    h.host.configure(jslice(at(20_000)))
    h.opens()
    h.clock.now += 1_000
    h.host.configure(jslice(at(21_000)))
    expect(h.host.pendingFor(JHOME, 0)).not.toHaveProperty('opened')
  })

  it('a day old, or the oldest past the cap, it is forgotten', async () => {
    const h = setup()
    h.opens()
    for (let i = 0; i < OPENED_REQUESTS_MAX; i++) h.opens(`rq-b${String(i).padStart(11, '0')}`)
    expect((h.host.pendingFor(JHOME, 0) as { opened: Array<{ id: string }> }).opened).toHaveLength(OPENED_REQUESTS_MAX)
    expect(await h.answer()).toMatchObject(notHeld)
    h.clock.now += OPENED_REQUEST_MAX_AGE_MS + 1
    expect(h.host.pendingFor(JHOME, 0)).not.toHaveProperty('opened')
  })

  it('a home that became another\'s alias hands them on', async () => {
    const h = setup()
    h.host.configure(jslice({ ...at(-50_000), home: '/fixture/new-home' }))
    h.host.noteLeaderAnswer('/fixture/new-home', SID_A, 'tools.call', { name: 'task_send', args: { to: TASK_B, text: 'x' } }, { requestId: RQ, targetSessionId: SID_B })
    h.host.foldHome('/fixture/new-home', JHOME)
    expect(await h.answer()).toMatchObject({ ok: true })
  })
})

describe('an answer given never reaches its asker twice', () => {
  it('a retry of the same call is answered from the first; another answer is refused', async () => {
    const h = setup()
    h.opens()
    await h.answer()
    expect(await h.answer()).toMatchObject({ ok: true, result: { duplicate: true, targetSessionId: SID_A } })
    expect(await h.answer('qm-answer-2')).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    expect(h.delivered).toHaveLength(1)
  })

  it('also after this process restarted and forgot the request, and never held for the leader either', async () => {
    const h = setup()
    h.opens()
    await h.answer()
    const again = setup({ dir: h.dir })
    expect(again.host.pendingFor(JHOME, 0)).not.toHaveProperty('opened')
    expect(await again.answer()).toMatchObject({ ok: true, result: { duplicate: true, targetSessionId: SID_A } })
    expect(await again.answer('qm-answer-2')).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    const hold = (messageId: string) => again.host.holdWrite(JHOME, SID_B, 'tools.call', { name: 'task_send', args: { in_reply_to: RQ, text: 'forty trays', messageId } }, 'op-hold-1')
    expect(hold('qm-answer-1')).toMatchObject({ ok: true, result: { duplicate: true } })
    expect(hold('qm-answer-3')).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    expect(again.kinds()).toEqual(['settle', 'delivery'])
    expect(again.delivered).toEqual([])
  })

  // Every shape an answer is held in, after a restart: 2026-12-26, a list was held whole, and its asker read it twice.
  const RQ2 = 'rq-0b0b0b0b0b0b'
  const OPEN = 'rq-0c0c0c0c0c0c'
  const holdOf = (h: ReturnType<typeof setup>, args: Record<string, unknown>, callId?: string) => h.host.holdWrite(JHOME, SID_B, 'tools.call', { name: 'task_send', args: { text: 'forty trays', ...args }, ...(callId ? { callId } : {}) }, 'op-hold-l')
  it.each([
    ['one id', { in_reply_to: RQ }], ['a list of one', { in_reply_to: [RQ] }], ['a list', { in_reply_to: [RQ, RQ2] }],
    ['a list, the other way round', { in_reply_to: [RQ2, RQ] }], ['a list under the key\'s other spelling', { inReplyTo: [RQ, RQ2] }],
  ])('an answer that went already is never held again after a restart: %s', async (_what, args) => {
    const h = setup()
    h.opens(); h.opens(RQ2)
    expect(await h.answer('qm-list-1', [RQ, RQ2])).toMatchObject({ ok: true })
    expect(h.delivered).toHaveLength(1)
    const again = setup({ dir: h.dir })
    const before = again.kinds()
    expect(holdOf(again, { ...args, messageId: 'qm-list-1' })).toMatchObject({ ok: true, result: { duplicate: true, targetSessionId: SID_A } })
    expect(holdOf(again, { ...args, messageId: 'qm-list-2' })).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    expect(await again.answer('qm-list-1', [RQ, RQ2])).toMatchObject({ ok: true, result: { duplicate: true } })
    expect(await again.answer('qm-list-3', [RQ, RQ2])).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    expect(again.kinds()).toEqual(before)
    expect(again.delivered).toEqual([])
  })

  it('of a list, only the ones with no answer yet are held, and the call says so', async () => {
    const h = setup()
    h.opens()
    await h.answer('qm-first-1')
    const held = holdOf(h, { in_reply_to: [RQ, OPEN], messageId: 'qm-both-1' })
    expect(held).toMatchObject({ ok: true, result: { held: true, messageId: 'qm-both-1', outcome: expect.stringMatching(new RegExp(`held for ${OPEN} only.*${RQ} already had an answer`)) } })
    expect(h.journal.records(JHOME).filter((x) => x.kind === 'op')).toMatchObject([{ args: { in_reply_to: [OPEN], text: 'forty trays' } }])
  })

  it('the rest of a call is held once', async () => {
    const h = setup()
    h.opens()
    await h.answer('qm-first-1')
    const args = { in_reply_to: [RQ, OPEN] }
    expect(holdOf(h, args, 'oc-feedface01')).toMatchObject({ ok: true, result: { held: true, messageId: 'qm-host-feedface01' } })
    expect(holdOf(h, args, 'oc-feedface01')).toMatchObject({ ok: true, result: { held: true, duplicate: true } })
    expect(h.kinds().filter((k) => k === 'op')).toHaveLength(1)
  })

  it('in a list, one answered already does not keep the words from the open one', async () => {
    const h = setup()
    h.opens(); h.opens(RQ2)
    await h.answer('qm-first-1')
    expect(await h.answer('qm-both-1', [RQ, RQ2])).toMatchObject({ ok: true, result: { repliedTo: RQ2, answered: [RQ2], alreadyAnswered: [RQ] } })
    expect(h.delivered).toHaveLength(2)
    expect(h.delivered[1]!.text).not.toContain(RQ)
    expect(await h.answer('qm-both-1', [RQ, RQ2])).toMatchObject({ ok: true, result: { duplicate: true } })
    expect(h.delivered).toHaveLength(2)
  })

  it('the answer of its opening call, coming after its answer was relayed, does not bring it back', async () => {
    const h = setup()
    h.host.noteAnswerRelayed(JHOME, 'tools.call', { name: 'task_send', args: { in_reply_to: RQ, text: 'forty' } })
    h.opens()
    expect(h.host.pendingFor(JHOME, 0)).not.toHaveProperty('opened')
    expect(await h.answer()).toMatchObject(notHeld)
  })

  it('a slice from before the leader took the settle does not lift the mark; one after it does', async () => {
    const h = setup()
    h.opens()
    await h.answer()
    h.copyAt(60_000)
    expect(await h.answer('qm-answer-2')).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    h.host.ack(JHOME, { seqs: h.host.drain(JHOME, [...JOURNAL_V2_DRAINS]).records.map((r) => r.seq) })
    h.copyAt(61_000)
    expect(h.host.journal.state(JHOME)).toMatchObject({ settledCopies: [] })
  })

  it('an answer relayed to the leader is the leader\'s from the moment it goes', async () => {
    const h = setup()
    h.opens()
    h.host.noteAnswerRelayed(JHOME, 'tools.call', { name: 'task_send', args: { in_reply_to: ['rq-ffffffffffff', RQ], text: 'forty' } })
    expect(await h.answer()).toMatchObject(notHeld)
  })

  it('an answer another host\'s session gave, delivered here by the companion', async () => {
    const h = setup()
    h.opens()
    expect(await h.host.deliverFromLeader(JHOME, { kind: 'text', toSid: SID_A, text: 'forty', messageId: 'qm-far-1', requestId: RQ, reply: true })).toMatchObject({ ok: true })
    expect(await h.answer()).toMatchObject(notHeld)
    expect(h.delivered).toHaveLength(1)
  })

  it('a leader\'s answer that says what was answered', async () => {
    const h = setup()
    h.opens()
    h.host.noteLeaderAnswer(JHOME, SID_B, 'tools.call', { name: 'task_send', argsFile: '/tmp/args' }, { delivery: 'queued', repliedTo: RQ })
    expect(await h.answer()).toMatchObject(notHeld)
  })
})

describe('withdrawn: the asker\'s own task closed through this host', () => {
  it('its requests are the leader\'s; another task\'s close changes nothing', async () => {
    const h = setup()
    h.opens()
    h.host.noteLeaderAnswer(JHOME, SID_B, 'tools.call', { name: 'task_complete', args: { id: TASK_B, result: 'done' } }, { ok: true })
    expect(h.host.pendingFor(JHOME, 0)).toMatchObject({ opened: [{ id: RQ }] })
    h.host.noteLeaderAnswer(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: { id: TASK_A, result: 'done' } }, { ok: true })
    expect(await h.answer()).toMatchObject(notHeld)
  })
})

describe('what a leader\'s answer says', () => {
  const call = (name: string, args: Record<string, unknown>, result: Record<string, unknown>) => openedByAnswer({ name, args }, result)
  it.each([
    ['a send', 'task_send', { to: 'x', text: 'w' }, { requestId: RQ, targetSessionId: 's', targetTaskId: 't' }, { id: RQ, toSessionId: 's', toTaskId: 't', words: 'w' }],
    ['a send handed work on', 'task_send', { text: 'w' }, { requestId: RQ, targetTaskId: 't', handedOn: ['rq-1'] }, { id: RQ, toTaskId: 't', carries: true }],
    ['a start', 'task_start', { id: 't', message: 'w' }, { requestId: RQ, sessionId: 's', taskId: 't' }, { toSessionId: 's', toTaskId: 't', words: 'w' }],
    ['a create, its session not known yet', 'task_create', { title: 'T', description: 'w' }, { requestId: RQ, id: 't' }, { toTaskId: 't', words: 'w' }],
    ['a message to a contact', 'org_send', { to: 'Acme', text: 'w' }, { requestId: RQ, targetSessionId: 's' }, { toSessionId: 's' }],
    ['the message route itself', 'api', { method: 'POST', path: '/api/v1/messages', body: { text: 'w' } }, { requestId: RQ, targetSessionId: 's' }, { toSessionId: 's', words: 'w' }],
    ['the start route itself', 'api', { method: 'POST', path: '/api/v1/tasks/t/start', body: { message: 'w' } }, { requestId: RQ, taskId: 't' }, { toTaskId: 't', words: 'w' }],
  ])('%s', (_what, name, args, result, want) => {
    expect(call(name, args, result)).toMatchObject(want)
  })

  it.each([
    ['no request', 'task_send', {}, { targetSessionId: 's' }],
    ['an approval\'s id', 'task_send', {}, { requestId: 'ap-0a0a0a0a', targetSessionId: 's' }],
    ['another op', 'password_use', {}, { requestId: RQ, targetSessionId: 's' }],
    ['no target', 'task_send', {}, { requestId: RQ }],
    ['a read through the api op', 'api', { method: 'GET', path: '/api/v1/messages' }, { requestId: RQ, targetSessionId: 's' }],
    ['another route', 'api', { method: 'POST', path: '/api/v1/approvals' }, { requestId: RQ, sessionId: 's' }],
  ])('%s opens none', (_what, name, args, result) => {
    expect(call(name, args, result)).toBeNull()
  })

  it('a caller outside any session is asked nothing back', () => {
    const h = setup()
    h.host.noteLeaderAnswer(JHOME, 'external', 'tools.call', { name: 'task_send', args: { text: 'w' } }, { requestId: RQ, targetSessionId: SID_B })
    expect(h.host.pendingFor(JHOME, 0)).not.toHaveProperty('opened')
  })

  it('the requests a call answers, one or a list, however the key is spelled', () => {
    expect(answeredByCall({ name: 'task_send', args: { in_reply_to: RQ } })).toEqual([RQ])
    expect(answeredByCall({ name: 'session_send', args: { inReplyTo: [RQ, 'x'] } })).toEqual([RQ])
    expect(answeredByCall({ name: 'api', args: { method: 'POST', path: '/api/v1/messages', body: { in_reply_to: RQ } } })).toEqual([RQ])
    expect(answeredByCall({ name: 'request_get', args: { id: RQ } })).toEqual([])
  })
})
