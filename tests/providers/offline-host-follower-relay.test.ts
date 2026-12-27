/**
 * An answer whose asker runs on ANOTHER host, while the cloud companion leads (offline-host-core.ts
 * followerRelayReply, 'follower-peer-relay-v1'), and the fences that keep every such message
 * written once. Pinned:
 *   - the host's own server's answer (`follower.peer {kind: reply, relay: true}`) goes through the
 *     daemon's relay under its message id and settles the request here once, the call's op id on
 *     the settle record: a retry (also while the first still runs) is answered from it, never sent again;
 *   - what it cannot carry (no relay, no host named, the companion taking nothing) is
 *     `needs_leader {why: not_relayed}`, nothing written; a relay with no answer in time is
 *     `hub_timeout`, nothing settled;
 *   - a request answered here once is never held for the Mac (its replay would reach the asker a
 *     second time): the same message again (another op id, a retry of the CLI call) is answered
 *     from the first's record, a different second answer is refused (`already_answered`), and one
 *     made while the first is still on its way is refused too (`already_answering`);
 *   - the leader's delivery (`leader.deliver`) is written once per message id;
 *   - the daemon's own answer (opReply) keeps the same rules, its message id from the call's id;
 *     a relay with no answer in time is told as may have run, and in a list of askers it is never
 *     in `notAnswered` (whose words say to send it again).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, JHOME, journalHost, journalTmpDir, jslice, SID_A, SID_B, TASK_B } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type DeliverResult } from '../../src/providers/offline-host-core.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'

const T0 = Date.parse('2026-12-20T12:00:00Z')
/** The asker, on another host (made-up id). */
const FAR = 'eeeeeeee-3333-4333-8333-333333333333'
/** A second asker, on a third host (made-up id). */
const FAR2 = 'ffffffff-4444-4444-8444-444444444444'

afterEach(() => cleanupJournalDirs())

type RelayReq = Parameters<NonNullable<Parameters<typeof createOfflineHost>[0]['relay']>>[1]

function host(o: { relay?: ((req: RelayReq) => Promise<DeliverResult>) | null; requests?: unknown[]; gate?: Promise<void> } = {}) {
  const h = journalHost(journalTmpDir(), { now: T0 }, { drains: [...JOURNAL_V2_DRAINS, 'held-op'] })
  const relayed: RelayReq[] = []
  const delivered: Array<{ sid: string; text: string; messageId: string }> = []
  const relay = o.relay === null ? undefined : async (_home: string, req: RelayReq): Promise<DeliverResult> => {
    relayed.push(req)
    if (o.gate) await o.gate
    return o.relay ? o.relay(req) : { ok: true }
  }
  const host = createOfflineHost({
    ...h.deps,
    // The asker runs elsewhere: never live here.
    isLive: (sid) => sid !== FAR && sid !== FAR2,
    deliver: async (sid, text, messageId) => { delivered.push({ sid, text, messageId }); return { ok: true } },
    ...(relay ? { relay } : {}),
  })
  host.configure(jslice({ requests: (o.requests ?? []) as never }))
  return { host, journal: h.journal, relayed, delivered }
}

const COPY = { id: 'rq-f0f0f0f0f0f0', fromSessionId: FAR, toSessionId: SID_B, toTaskId: TASK_B, preview: 'p', status: 'pending' as const, createdAt: '2026-12-20T11:00:00Z', deadlineAt: T0 + 3_600_000, fromHost: 'farbox' }
const RELAY = { kind: 'reply', relay: true, fromSessionId: SID_B, toSessionId: FAR, requestId: COPY.id, text: '<walnut-message kind="reply">done</walnut-message>', messageId: 'qm-host-relay1', replierTaskId: TASK_B, score: { function: 8 } }

describe('follower.peer: an answer to an asker on another host', () => {
  it('goes through the relay under its message id and settles the request here once, the op id on the settle record', async () => {
    const h = host({ requests: [COPY] })
    const r = await h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-1' })
    expect(r).toMatchObject({ ok: true, result: { delivered: true, viaLeader: true, host: 'farbox', targetSessionId: FAR, messageId: 'qm-host-relay1', repliedTo: COPY.id } })
    expect(h.relayed).toEqual([expect.objectContaining({ toHost: 'farbox', toSid: FAR, messageId: 'qm-host-relay1', requestId: COPY.id, reply: true, fromSessionId: SID_B })])
    // The asker's host journals the delivery: this one only the settle.
    expect(h.delivered).toEqual([])
    expect(h.journal.records(JHOME)).toEqual([
      expect.objectContaining({ kind: 'settle', requestId: COPY.id, status: 'replied', opId: 'op-relay-1', score: expect.objectContaining({ function: 8, taskId: TASK_B }) }),
    ])
  })

  it('relayed with no word back, the same call is never held (its replay would be a second message); another answer is', async () => {
    let up = true
    const h = host({ requests: [COPY], relay: async () => (up ? { ok: false, reason: 'no answer in time', mayHaveRun: true } : { ok: false, reason: 'not reachable' }) })
    const args = { in_reply_to: COPY.id, text: 'done' }
    const hold = (messageId: string) => h.host.holdWrite(JHOME, SID_B, 'tools.call', { name: 'task_send', args: { ...args, messageId } }, `op-hold-${messageId}`)
    expect(await h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-g1' })).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    up = false
    expect(await h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-g2' })).toMatchObject({ ok: false, error: { code: 'needs_leader' } })
    expect(hold(RELAY.messageId)).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    expect(h.journal.records(JHOME)).toEqual([])
    expect(hold('qm-host-relay9')).toMatchObject({ ok: true, result: { held: true } })
  })

  it('a retry of the same call is answered from the journal, also while the first still runs: relayed once', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const h = host({ requests: [COPY], gate })
    const first = h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-2' })
    const second = h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-2' })
    open()
    const [a, b] = await Promise.all([first, second])
    expect(a).toMatchObject({ ok: true })
    expect(b).toMatchObject({ ok: true, result: { duplicate: true, repliedTo: COPY.id } })
    const later = await h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-2' })
    expect(later).toMatchObject({ ok: true, result: { duplicate: true, viaLeader: true, host: 'farbox', targetSessionId: FAR, messageId: 'qm-host-relay1', repliedTo: COPY.id } })
    expect(h.relayed).toHaveLength(1)
    expect(h.journal.records(JHOME)).toHaveLength(1)
  })

  it('a request this host opened for a message the leader routed here settles as this host\'s own row', async () => {
    const h = host()
    const sent = await h.host.deliverFromLeader(JHOME, { kind: 'peer', from: { sid: FAR, host: 'farbox', title: 'Far work' }, to: SID_B, text: 'please check', expect_reply: true, messageId: 'qm-far-ask1' })
    expect(sent).toMatchObject({ ok: true })
    const requestId = (sent as { ok: true; result: { requestId: string } }).result.requestId
    const r = await h.host.handleFollowerPeer(JHOME, { ...RELAY, requestId, opId: 'op-relay-3' })
    expect(r).toMatchObject({ ok: true, result: { repliedTo: requestId, host: 'farbox' } })
    expect(h.journal.records(JHOME).at(-1)).toMatchObject({ kind: 'row', opId: 'op-relay-3', row: { id: requestId, status: 'replied' } })
    expect(await h.host.handleFollowerPeer(JHOME, { ...RELAY, requestId, opId: 'op-relay-3' })).toMatchObject({ ok: true, result: { duplicate: true, repliedTo: requestId, targetSessionId: FAR } })
    expect(h.relayed).toHaveLength(1)
  })

  it('what it cannot carry is not_relayed with nothing written: no relay, no host named, answered once already, the companion taking nothing', async () => {
    const noRelay = host({ requests: [COPY], relay: null })
    expect(await noRelay.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-4' })).toMatchObject({ ok: false, error: { code: 'needs_leader', detail: { why: 'not_relayed' } } })
    const { fromHost: _none, ...nameless } = COPY
    const noHost = host({ requests: [nameless] })
    expect(await noHost.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-5' })).toMatchObject({ ok: false, error: { code: 'needs_leader', detail: { why: 'not_relayed' } } })
    const refused = host({ requests: [COPY], relay: async () => ({ ok: false, reason: 'the Walnut server is away' }) })
    expect(await refused.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-6' })).toMatchObject({ ok: false, error: { code: 'needs_leader', detail: { why: 'not_relayed' } } })
    const unknown = host()
    expect(await unknown.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-7' })).toMatchObject({ ok: false, error: { code: 'needs_leader', detail: { why: 'not_relayed' } } })
    for (const h of [noRelay, noHost, refused, unknown]) expect(h.journal.records(JHOME)).toEqual([])
  })

  it('a request answered here once is never held for the Mac: the same message again answers from its record, another answer is refused', async () => {
    // 2026-12 review: "answered once already" was needs_leader {not_relayed}, which the follower held
    // and the Mac replayed later: the asker read the answer twice.
    const once = host({ requests: [COPY] })
    expect(await once.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-8' })).toMatchObject({ ok: true })
    // The same message under another op id (the CLI retried the call): its first answer, nothing sent.
    expect(await once.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-9' }))
      .toMatchObject({ ok: true, result: { duplicate: true, viaLeader: true, host: 'farbox', targetSessionId: FAR, messageId: RELAY.messageId, repliedTo: COPY.id } })
    // Another answer: refused, never needs_leader (which the follower would hold for the Mac).
    const other = await once.host.handleFollowerPeer(JHOME, { ...RELAY, messageId: 'qm-host-relay2', opId: 'op-relay-12' })
    expect(other).toMatchObject({ ok: false, error: { code: 'already_answered', message: expect.stringContaining('not sent') } })
    expect(once.relayed).toHaveLength(1)
    expect(once.journal.records(JHOME)).toHaveLength(1)
  })

  it('two answers to one request at once under different op ids: one is relayed; the same message waits for it and answers from its record, another is refused', async () => {
    // 2026-12 review: both passed the "answered here?" check before either settled, and both relayed.
    // Review 2: the same message (a retry of the call) was refused already_answering, pointing at an
    // answer its caller had lost; it now waits for the first and is answered as a later retry is.
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const h = host({ requests: [COPY], gate })
    const first = h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-13' })
    const same = h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-14' })
    const other = await h.host.handleFollowerPeer(JHOME, { ...RELAY, messageId: 'qm-host-relay3', opId: 'op-relay-16' })
    expect(other).toMatchObject({ ok: false, error: { code: 'already_answering', message: expect.stringContaining('Do NOT send it again') } })
    open()
    expect(await first).toMatchObject({ ok: true, result: { viaLeader: true } })
    expect(await same).toMatchObject({ ok: true, result: { duplicate: true, repliedTo: COPY.id, messageId: RELAY.messageId } })
    // The same message's op id, asked again: answered from the first's settle, nothing sent.
    expect(await h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-14' })).toMatchObject({ ok: true, result: { duplicate: true, repliedTo: COPY.id } })
    expect(h.relayed).toHaveLength(1)
  })

  it('a relay with no answer in time is hub_timeout (it may be there), never settled', async () => {
    const h = host({ requests: [COPY], relay: async () => ({ ok: false, reason: 'no answer in time', mayHaveRun: true }) })
    const r = await h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-10' })
    expect(r).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: expect.stringContaining('Do NOT send it again') } })
    expect(h.journal.records(JHOME)).toEqual([])
  })

  it('a reply to an asker that runs here still goes the local way, never through the relay', async () => {
    const local = { ...COPY, fromSessionId: SID_A }
    const h = host({ requests: [local] })
    expect(await h.host.handleFollowerPeer(JHOME, { ...RELAY, toSessionId: SID_A, opId: 'op-relay-11' })).toMatchObject({ ok: true, result: { delivered: true, targetSessionId: SID_A } })
    expect(h.relayed).toEqual([])
    expect(h.delivered).toHaveLength(1)
  })
})

describe('leader.deliver: written once per message id', () => {
  it('a text the leader delivers twice is written and journaled once', async () => {
    const h = host()
    const text = { kind: 'text' as const, toSid: SID_B, text: 'an answer', messageId: 'qm-far-answer1', requestId: 'rq-a1a1a1a1a1a1', reply: true, fromSessionId: FAR }
    expect(await h.host.deliverFromLeader(JHOME, text)).toMatchObject({ ok: true, result: { delivered: true, messageId: 'qm-far-answer1' } })
    expect(await h.host.deliverFromLeader(JHOME, text)).toMatchObject({ ok: true, result: { duplicate: true, targetSessionId: SID_B, messageId: 'qm-far-answer1' } })
    expect(h.delivered).toHaveLength(1)
    expect(h.journal.records(JHOME)).toEqual([expect.objectContaining({ kind: 'delivery', reply: true, opId: 'ld-qm-far-answer1' })])
  })

  it('a peer message delivered twice (also at once) opens one request and answers its id both times', async () => {
    const h = host()
    const peer = { kind: 'peer' as const, from: { sid: FAR, host: 'farbox', title: 'Far work' }, to: SID_B, text: 'please check', expect_reply: true, messageId: 'qm-far-ask2' }
    const [a, b] = await Promise.all([h.host.deliverFromLeader(JHOME, peer), h.host.deliverFromLeader(JHOME, peer)])
    const c = await h.host.deliverFromLeader(JHOME, peer)
    const id = (a as { ok: true; result: { requestId: string } }).result.requestId
    expect(id).toMatch(/^rq-/)
    expect(b).toMatchObject({ ok: true, result: { duplicate: true, requestId: id } })
    expect(c).toMatchObject({ ok: true, result: { duplicate: true, requestId: id, targetSessionId: SID_B, targetHost: 'devbox' } })
    expect(h.delivered).toHaveLength(1)
    expect(h.journal.records(JHOME).filter((x) => x.kind === 'delivery')).toHaveLength(1)
  })

  it('a delivery with no message id of its own is written each time, as before', async () => {
    const h = host()
    const text = { kind: 'text' as const, toSid: SID_B, text: 'a notice' }
    await h.host.deliverFromLeader(JHOME, text)
    await h.host.deliverFromLeader(JHOME, text)
    expect(h.delivered).toHaveLength(2)
  })
})

describe('the daemon\'s own answer to an asker on another host (opReply)', () => {
  const reply = (h: ReturnType<typeof host>, extra: Record<string, unknown> = {}) =>
    h.host.handle(JHOME, SID_B, 'tools.call', { name: 'task_send', args: { in_reply_to: COPY.id, text: 'done', messageId: 'qm-host-own1', ...extra } })

  it('a request it settled already is never handed on to be held (hub_unreachable): the same message answers from its record, another is refused', async () => {
    // 2026-12 review: hub_unreachable went to the companion, which refuses in_reply_to, and the
    // daemon held the call: the Mac's replay answered the asker a second time.
    const h = host({ requests: [COPY] })
    expect(await reply(h)).toMatchObject({ ok: true })
    expect(await reply(h)).toMatchObject({ ok: true, result: { duplicate: true, viaLeader: true, host: 'farbox', repliedTo: COPY.id, messageId: 'qm-host-own1' } })
    expect(await reply(h, { messageId: 'qm-host-own2' })).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    expect(h.relayed).toHaveLength(1)
  })

  it('a CLI retry of the call (its call id, no message id) is the same message: sent once, relayed or written here', async () => {
    const call = (h: ReturnType<typeof host>, callId: string, id = COPY.id) =>
      h.host.handle(JHOME, SID_B, 'tools.call', { name: 'task_send', callId, args: { in_reply_to: id, text: 'done' } })
    const far = host({ requests: [COPY] })
    expect(await call(far, 'oc-retry0000001')).toMatchObject({ ok: true, result: { messageId: 'qm-host-retry0000001' } })
    expect(await call(far, 'oc-retry0000001')).toMatchObject({ ok: true, result: { duplicate: true, messageId: 'qm-host-retry0000001' } })
    expect(far.relayed.map((r) => r.messageId)).toEqual(['qm-host-retry0000001'])
    // Another call (a second answer): refused, nothing sent.
    expect(await call(far, 'oc-retry0000002')).toMatchObject({ ok: false, error: { code: 'already_answered' } })
    // An asker that runs here: the delivery record answers the retry.
    const near = host({ requests: [{ ...COPY, id: 'rq-a2a2a2a2a2a2', fromSessionId: SID_A }] })
    expect(await call(near, 'oc-retry0000003', 'rq-a2a2a2a2a2a2')).toMatchObject({ ok: true })
    expect(await call(near, 'oc-retry0000003', 'rq-a2a2a2a2a2a2')).toMatchObject({ ok: true, result: { duplicate: true } })
    expect(near.delivered).toHaveLength(1)
    expect(near.relayed).toEqual([])
  })

  it('a second answer while the first is still being relayed is refused, never relayed twice', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const h = host({ requests: [COPY], gate })
    const first = reply(h)
    expect(await reply(h, { messageId: 'qm-host-own3' })).toMatchObject({ ok: false, error: { code: 'already_answering' } })
    // The host's own server's relay of the same request meanwhile: the same mark.
    expect(await h.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-15' })).toMatchObject({ ok: false, error: { code: 'already_answering' } })
    open()
    expect(await first).toMatchObject({ ok: true })
    expect(h.relayed).toHaveLength(1)
  })

  it('a retry of the same call while its first answer is still being relayed waits for it and gets its answer, never already_answering', async () => {
    // 2026-12 review 2: the retry was refused already_answering ("that call's own answer says whether
    // it arrived"), but that first answer was the one its caller lost.
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const h = host({ requests: [COPY], gate })
    const first = reply(h)
    const retry = reply(h)
    open()
    expect(await first).toMatchObject({ ok: true })
    expect(await retry).toMatchObject({ ok: true, result: { duplicate: true, repliedTo: COPY.id, messageId: 'qm-host-own1' } })
    expect(h.relayed).toHaveLength(1)
  })

  it('a relay with no answer in time is told as may have run, never held: hub_timeout, nothing settled', async () => {
    const h = host({ requests: [COPY], relay: async () => ({ ok: false, reason: 'no answer in time', mayHaveRun: true }) })
    expect(await reply(h)).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    expect(h.journal.records(JHOME)).toEqual([])
  })
})

describe('in_reply_to as a list: an answer that may have gone is never told to be sent again', () => {
  // 2026-12 review: in_reply_to [rqA, rqB], rqB's relay timed out: it went into notAnswered and the
  // words said "send the answer again with in_reply_to [rqB]", a new call the asker's host does not dedupe.
  const COPY2 = { ...COPY, id: 'rq-b0b0b0b0b0b0', fromSessionId: FAR2, fromHost: 'otherbox' }
  const replies = (h: ReturnType<typeof host>) =>
    h.host.handle(JHOME, SID_B, 'tools.call', { name: 'task_send', callId: 'oc-many00000001', args: { in_reply_to: [COPY.id, COPY2.id], text: 'done' } })
  const timesOut = (hostName: string) => async (req: RelayReq): Promise<DeliverResult> =>
    req.toHost === hostName ? { ok: false, reason: 'no answer in time', mayHaveRun: true } : { ok: true }

  it('a later asker\'s relay that timed out: answered for the first, may have gone for it, never in notAnswered', async () => {
    const h = host({ requests: [COPY, COPY2], relay: timesOut('otherbox') })
    const r = await replies(h)
    expect(r).toMatchObject({ ok: true, result: { answered: [COPY.id], mayHaveGone: [COPY2.id] } })
    const result = (r as { ok: true; result: Record<string, unknown> }).result
    expect(result.notAnswered).toBeUndefined()
    expect(String(result.next)).toContain(`Do NOT send it again for it`)
    expect(String(result.next)).not.toMatch(/send the answer again/)
    // Neither settled nor held: only the first's settle is journaled.
    expect(h.journal.records(JHOME)).toEqual([expect.objectContaining({ kind: 'settle', requestId: COPY.id })])
  })

  it('the first asker\'s relay that timed out: the rest still answered, and the call is never handed on whole to be held', async () => {
    const h = host({ requests: [COPY, COPY2], relay: timesOut('farbox') })
    expect(await replies(h)).toMatchObject({ ok: true, result: { answered: [COPY2.id], mayHaveGone: [COPY.id] } })
    expect(h.relayed.map((x) => x.toHost)).toEqual(['farbox', 'otherbox'])
  })

  it('nothing answered for sure: hub_timeout naming what may be there and what to send again, never hub_unreachable', async () => {
    const gone = host({ requests: [COPY, COPY2], relay: timesOut('farbox') })
    // The second asker's host takes nothing: refused, which alone would hand the call on whole.
    const refusedAfter = host({ requests: [COPY, COPY2], relay: async (req) => req.toHost === 'farbox' ? { ok: false, reason: 'no answer in time', mayHaveRun: true } : { ok: false, reason: 'not reachable' } })
    const r = await replies(refusedAfter)
    expect(r).toMatchObject({ ok: false, error: { code: 'hub_timeout', detail: { mayHaveGone: [COPY.id], notAnswered: [COPY2.id] } } })
    const message = (r as { ok: false; error: { message: string } }).error.message
    expect(message).toContain(`Do NOT send it again for it`)
    expect(message).toContain(`send the answer again with in_reply_to ["${COPY2.id}"] only`)
    const all = host({ requests: [COPY, COPY2], relay: async () => ({ ok: false, reason: 'no answer in time', mayHaveRun: true }) })
    expect(await replies(all)).toMatchObject({ ok: false, error: { code: 'hub_timeout', detail: { mayHaveGone: [COPY.id, COPY2.id] } } })
    for (const h of [gone, refusedAfter, all]) expect(h.journal.records(JHOME).filter((x) => x.kind !== 'settle')).toEqual([])
  })

  it('a later asker another call answered already is never told to be sent again', async () => {
    // 2026-12 review 2: refused already_answered, it went to notAnswered, whose words say "send the
    // answer again", against the refusal's own "Do NOT send it again".
    const h = host({ requests: [COPY, COPY2] })
    expect(await h.host.handle(JHOME, SID_B, 'tools.call', { name: 'task_send', args: { in_reply_to: COPY2.id, text: 'done', messageId: 'qm-host-alone1' } })).toMatchObject({ ok: true })
    const r = await replies(h)
    expect(r).toMatchObject({ ok: true, result: { answered: [COPY.id], alreadyAnswered: [COPY2.id] } })
    const result = (r as { ok: true; result: Record<string, unknown> }).result
    expect(result.notAnswered).toBeUndefined()
    expect(String(result.next)).toContain('Do NOT send it again for it')
    expect(String(result.next)).not.toMatch(/send the answer again/)
    expect(h.relayed.map((x) => x.toHost)).toEqual(['otherbox', 'farbox'])
  })
})
