/**
 * An answer whose asker runs on ANOTHER host, while the cloud companion leads (offline-host-core.ts
 * followerRelayReply, 'follower-peer-relay-v1'), and the fences that keep every such message
 * written once. Pinned:
 *   - the host's own server's answer (`follower.peer {kind: reply, relay: true}`) goes through the
 *     daemon's relay under its message id and settles the request here once, the call's op id on
 *     the settle record: a retry (also while the first still runs) is answered from it, never sent again;
 *   - what it cannot carry (no relay, no host named, answered once already, the companion taking
 *     nothing) is `needs_leader {why: not_relayed}`, nothing written; a relay with no answer in
 *     time is `hub_timeout`, nothing settled;
 *   - the leader's delivery (`leader.deliver`) is written once per message id;
 *   - the daemon's own answer (opReply) never answers a request it settled already, and a relay
 *     with no answer in time is told as may have run.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, JHOME, journalHost, journalTmpDir, jslice, SID_A, SID_B, TASK_B } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type DeliverResult } from '../../src/providers/offline-host-core.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'

const T0 = Date.parse('2026-12-20T12:00:00Z')
/** The asker, on another host (made-up id). */
const FAR = 'eeeeeeee-3333-4333-8333-333333333333'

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
    isLive: (sid) => sid !== FAR,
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
    // Answered once: a second call (another op id) is the Mac's, never relayed again.
    const once = host({ requests: [COPY] })
    expect(await once.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-8' })).toMatchObject({ ok: true })
    expect(await once.host.handleFollowerPeer(JHOME, { ...RELAY, opId: 'op-relay-9' })).toMatchObject({ ok: false, error: { code: 'needs_leader', detail: { why: 'not_relayed' } } })
    expect(once.relayed).toHaveLength(1)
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

  it('a second answer to a request it settled already is not sent again: the Walnut server\'s', async () => {
    const h = host({ requests: [COPY] })
    expect(await reply(h)).toMatchObject({ ok: true })
    expect(await reply(h)).toMatchObject({ ok: false, error: { code: 'hub_unreachable', message: expect.stringContaining('answered on this host already') } })
    expect(h.relayed).toHaveLength(1)
  })

  it('a relay with no answer in time is told as may have run, never held: hub_timeout, nothing settled', async () => {
    const h = host({ requests: [COPY], relay: async () => ({ ok: false, reason: 'no answer in time', mayHaveRun: true }) })
    expect(await reply(h)).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    expect(h.journal.records(JHOME)).toEqual([])
  })
})
