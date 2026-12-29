/**
 * A send a host delivers by itself still hands the caller's thread on (2026-12-11: ten named
 * hand-offs between two sessions of one host tagged no thread). Every path that delivers a
 * session's send on the host journals the hand-off on its `delivery` record (send-rules.ts handOffOf,
 * offline-host-core.ts deliverPeer), for the Mac's drain to run (thread-handoff-run.ts
 * handOffOfHostDelivery). Pinned: the daemon's handleLocal (host_call_entry off), its away answer,
 * and follower.peer (the host's own Walnut server) each record the thread named, a request handed
 * on, or that a reply is asked, never the handed words (nothing reads them: which thread work is for is
 * the sender's to say, 2026-12-28); a reply and a note that asks nothing record none; the follower's
 * fact is checked again; the message is delivered at once all the same.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, JHOME, journalHost, journalTmpDir, jslice, SID_A, SID_B, TASK_B } from '../helpers/offline-journal-harness.js'
import { createOfflineHost } from '../../src/providers/offline-host-core.js'
import { handOffOf as peerHandOffOf } from '../../src/core/sessions/send-rules.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'

const T0 = Date.parse('2026-12-11T05:00:00Z')

afterEach(() => cleanupJournalDirs())

function host() {
  const h = journalHost(journalTmpDir(), { now: T0 }, { drains: [...JOURNAL_V2_DRAINS, 'held-op'] })
  const delivered: Array<{ sid: string; text: string }> = []
  const host = createOfflineHost({
    ...h.deps,
    pendingPrompt: () => null,
    deliver: async (sid, text) => { delivered.push({ sid, text }); return { ok: true } },
  })
  host.configure(jslice())
  return { host, journal: h.journal, delivered }
}

const deliveries = (h: ReturnType<typeof host>) => h.journal.records(JHOME).filter((r) => r.kind === 'delivery') as Array<Record<string, unknown>>

describe('handOffOf (send-rules.ts): what a send hands on', () => {
  it('a thread named, a request handed on, or a reply asked, never its words', () => {
    expect(peerHandOffOf({ thread: ' th-0a1b2c3d4e5f ', text: 'plant the tulips' }, false)).toEqual({ thread: 'th-0a1b2c3d4e5f' })
    expect(peerHandOffOf({ hands_on: 'rq-0a0a0a0a0a0a', text: 'water the ferns' }, true)).toEqual({ handsOn: true, asks: true })
    expect(peerHandOffOf({ text: 'prune the roses' }, true)).toEqual({ asks: true })
    expect(peerHandOffOf({ text: 'a note up, asking nothing' }, false)).toBeUndefined()
    expect(peerHandOffOf(undefined, true)).toEqual({ asks: true })
    // A thread longer than any id is cut, never dropped: the drain refuses it out loud.
    expect(peerHandOffOf({ thread: 'x'.repeat(81) }, false)).toEqual({ thread: 'x'.repeat(80) })
  })
})

describe('every host path that delivers a send journals its hand-off', () => {
  it('handleLocal (the daemon, the server answering): a named thread rides the delivery record', async () => {
    const h = host()
    const r = await h.host.handleLocal(JHOME, SID_A, 'tools.call', { name: 'task_send', args: { to: TASK_B, text: 'mulch the beds', thread: 'th-0a1b2c3d4e5f' } })
    expect(r).toMatchObject({ ok: true })
    expect(h.delivered).toHaveLength(1)
    expect(deliveries(h)).toEqual([expect.objectContaining({ fromSessionId: SID_A, toTaskId: TASK_B, requestId: expect.stringMatching(/^rq-/), handOff: { thread: 'th-0a1b2c3d4e5f', asks: true } })])
  })

  it('the daemon\'s away answer: a reply asked with no thread named says so, and keeps no words', async () => {
    const h = host()
    const r = await h.host.handle(JHOME, SID_A, 'tools.call', { name: 'task_send', args: { to: TASK_B, text: 'sow the beans by the fence' } })
    expect(r).toMatchObject({ ok: true })
    expect(deliveries(h)).toEqual([expect.objectContaining({ requestId: expect.stringMatching(/^rq-/), handOff: { asks: true } })])
    expect(deliveries(h)[0]).not.toHaveProperty('handOffText')
  })

  it('follower.peer (the host\'s own Walnut server): its fact is journaled, checked again', async () => {
    const h = host()
    const send = { kind: 'send', fromSessionId: SID_A, toSessionId: SID_B, toTaskId: TASK_B, text: '<walnut-message kind="peer-note">hi</walnut-message>', dupText: 'hi', messageId: 'qm-host-garden1' }
    await h.host.handleFollowerPeer(JHOME, { ...send, opId: 'op-garden-1', ask: { id: 'rq-0c0c0c0c0c0c', preview: 'hi', secs: 600 }, handOff: { thread: 'th-0a1b2c3d4e5f', extra: 'dropped' } })
    // An older follower sends none: a reply asked still lets the Mac guess as its route does.
    await h.host.handleFollowerPeer(JHOME, { ...send, messageId: 'qm-host-garden2', opId: 'op-garden-2', ask: { id: 'rq-0d0d0d0d0d0d', preview: 'hi', secs: 600 } })
    // A note that asks nothing and names no thread hands nothing on.
    await h.host.handleFollowerPeer(JHOME, { ...send, messageId: 'qm-host-garden3', opId: 'op-garden-3' })
    const [a, b, c] = deliveries(h)
    expect(a!.handOff).toEqual({ thread: 'th-0a1b2c3d4e5f', asks: true })
    expect(b!.handOff).toEqual({ asks: true })
    expect(c!.handOff).toBeUndefined()
    expect(h.delivered).toHaveLength(3)
  })

  it('a reply hands nothing on', async () => {
    const h = host()
    const copy = { id: 'rq-c1c1c1c1c1c1', fromSessionId: SID_A, toSessionId: SID_B, toTaskId: TASK_B, preview: 'p', status: 'pending' as const, createdAt: '2026-12-11T04:00:00Z', deadlineAt: T0 + 60_000 }
    h.host.configure(jslice({ requests: [copy] }))
    await h.host.handleFollowerPeer(JHOME, { kind: 'reply', fromSessionId: SID_B, toSessionId: SID_A, requestId: copy.id, text: 'done', messageId: 'qm-host-garden4', opId: 'op-garden-4', handOff: { thread: 'th-0a1b2c3d4e5f' } })
    expect(deliveries(h)).toEqual([expect.objectContaining({ reply: true })])
    expect(deliveries(h)[0]!.handOff).toBeUndefined()
  })

  it('follower.send of a person\'s press on a card: the session is told which card, the record keeps his words alone', async () => {
    const h = host()
    const card = { person: true, threadId: 'th-0a1b2c3d4e5f', threadAsk: 'ask-1', threadPick: 'Yes, plant it' }
    expect(await h.host.deliverHuman(JHOME, SID_B, 'Yes, plant it', 'qm-host-press1', card)).toMatchObject({ ok: true })
    expect(h.delivered[0]!.text).toMatch(/^Yes, plant it\n\n<system-reminder>\nWalnut \(threads\): a follow-up in thread th-0a1b2c3d4e5f, [^]*pressed this button/)
    expect(deliveries(h)).toEqual([expect.objectContaining({ messageId: 'qm-host-press1', words: 'Yes, plant it', threadId: 'th-0a1b2c3d4e5f', threadPick: 'Yes, plant it' })])
    // Asked again after a lost answer: delivered once.
    await h.host.deliverHuman(JHOME, SID_B, 'Yes, plant it', 'qm-host-press1', card)
    expect(h.delivered).toHaveLength(1)
  })

  it('follower.send of a session\'s task start (replica/away-starts.ts): its hand-off rides the record, by a session here', async () => {
    const h = host()
    const text = '<walnut-message kind="task-start">weed the onion bed</walnut-message>'
    const r = await h.host.deliverHuman(JHOME, SID_B, text, 'qm-host-garden5', { handOff: { thread: 'th-0a1b2c3d4e5f', asks: true, by: 'forged' }, handOffFrom: SID_A })
    expect(r).toMatchObject({ ok: true })
    // `by` is the session the server named, checked here; the follower's own `by` is never read.
    expect(deliveries(h)).toEqual([expect.objectContaining({ fromSessionId: '', toSessionId: SID_B, handOff: { thread: 'th-0a1b2c3d4e5f', asks: true, by: SID_A } })])
    // A sender that is no session of this Walnut here, or the target itself: no hand-off, delivered all the same.
    await h.host.deliverHuman(JHOME, SID_B, text, 'qm-host-garden6', { handOff: { thread: 'th-0a1b2c3d4e5f' }, handOffFrom: 'cccccccc-3333-4333-8333-333333333333' })
    await h.host.deliverHuman(JHOME, SID_B, text, 'qm-host-garden7', { handOff: { thread: 'th-0a1b2c3d4e5f' }, handOffFrom: SID_B })
    expect(deliveries(h).slice(1).map((d) => d.handOff)).toEqual([undefined, undefined])
    expect(h.delivered).toHaveLength(3)
  })
})
