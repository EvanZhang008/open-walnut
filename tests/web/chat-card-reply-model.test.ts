/**
 * A chat thread card's Reply (experiment threads_chat_cards; web/src/components/sessions/chat-card-reply-model.ts):
 * where his words are filed (the thread the card is of now, and the answer this part is, as the Threads
 * page names it), and what the card shows after: his words and whether they still wait, read from the
 * threads as stored, so the same after a reload; a failed send shows nothing sent. A Reply on a card he
 * acknowledged goes through the server's own filing (threads-model.ts fileMessage) here, so the card is
 * checked against where his words really land. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { SENDING_HOLD_MS, cardTimesOf, chatReplies, nextCardAtOf, chatSaidKept, chatSaidOf, pendingShown, replyTargetOf, saidUnder, sendingFrom, sentRepliesOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { partStandingOf } from '../../web/src/components/sessions/chat-thread-card-model'
import { threadNow } from '../../web/src/components/sessions/hidden-card-lines-model'
import { heardOn } from '../../web/src/components/org/thread-drawn-now'
import type { OrgThread } from '../../web/src/api/org-threads'
import { emptyThreads, fileMessage, updateThread } from '../../src/core/org/threads-model'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const SID = 'sess-garden-2'
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const EMPTY: ReadonlySet<string> = new Set()
const ROW_AT = at(20)
const ANSWER = 'The drip line on bed 3 is mended; the joint holds at full pressure now.'

type Msg = { id: string; at: string; text: string; via?: 'chat' | 'follow-up'; chose?: true; re?: string | undefined; inBox?: true; key?: string; answer?: { at: string; text: string }; delivery?: { state: string; at: string } }
function thread(id: string, messages: Msg[], extra: Record<string, unknown> = {}): OrgThread {
  return {
    id, title: 'Drip line', titled: true, state: 'answered', createdAt: at(120), updatedAt: at(1),
    messages: messages.map((m) => ({ via: 'chat', sid: SID, ...m, ...(m.answer ? { answer: { ...m.answer, part: true, sid: SID } } : {}) })),
    ...extra,
  } as unknown as OrgThread
}
const ASKED: Msg = { id: 'tm-00000000dd11', at: at(21), text: 'Is the drip line fixed?', answer: { at: ROW_AT, text: ANSWER } }

describe('where a chat card\'s Reply is filed', () => {
  it('the box this part is, as the Threads page names it: its ack id and the time its Acknowledge drew', () => {
    const t = thread('th-00000000dd01', [ASKED])
    const box = partStandingOf(t, EMPTY, NOW, { at: ROW_AT, streaming: false }, { words: ANSWER, closed: true }).answer?.box ?? null
    expect(box).toBe('tm-00000000dd11')
    expect(replyTargetOf(t, EMPTY, NOW, box)).toEqual({ threadId: 'th-00000000dd01', box: { re: 'tm-00000000dd11', at: ROW_AT } })
  })

  it('words the thread does not hold: the card\'s newest open box and no reply of it, so the server reads nothing', () => {
    const t = thread('th-00000000dd01', [ASKED], { reply: 'The pump is primed again.', replyAt: at(5), by: 'agent' })
    expect(replyTargetOf(t, EMPTY, NOW, null)).toEqual({ threadId: 'th-00000000dd01', box: { re: 'description', replies: ['A0'] } })
  })

  it('a closed thread that holds no reply by its id: his Reply names the thread alone, as the list\'s Follow up there does', () => {
    const t = thread('th-00000000dd01', [ASKED], { closed: { how: 'acked', at: at(2), by: 'agent' } })
    expect(replyTargetOf(t, EMPTY, NOW, 'tm-00000000dd11')).toEqual({ threadId: 'th-00000000dd01' })
  })

  it('a merged thread\'s card files on the thread it was merged into', () => {
    const into = thread('th-00000000dd02', [ASKED])
    const merged = { ...thread('th-00000000dd03', []), mergedInto: { id: 'th-00000000dd02' } } as unknown as OrgThread
    const now = threadNow('th-00000000dd03', [merged, into] as never).thread
    expect(now.id).toBe('th-00000000dd02')
    const t = [merged, into].find((x) => x.id === now.id)!
    expect(replyTargetOf(t, EMPTY, NOW, 'tm-00000000dd11').threadId).toBe('th-00000000dd02')
  })
})

describe('what the card shows after his Reply', () => {
  const T_ID = 'th-00000000dd01'
  const ROW = { at: ROW_AT }
  const CARD = 'card-dd'
  const NONE: ReadonlyMap<string, string> = new Map()
  const MINE: Msg = { id: 'tm-00000000dd12', at: at(10), text: 'Can it wait until the weekend?', via: 'follow-up', re: 'tm-00000000dd11', key: 'send-1' }
  const shown = (t: OrgThread, row: Parameters<typeof sentRepliesOf>[1] = ROW, sends = NONE, card = CARD) => sentRepliesOf(t, row, card, sends).map((r) => [r.m.id, r.waits])

  it('after the send, as stored (a reload, a second window): his words, waiting for an answer', () => {
    expect(shown(thread(T_ID, [ASKED, MINE]))).toEqual([['tm-00000000dd12', true]])
  })

  it('the answer arrives: the line goes, his words stay, whatever the answer did to the card\'s boxes', () => {
    const answered = { ...MINE, answer: { at: at(8), text: 'Yes, the weekend is fine.' } }
    expect(shown(thread(T_ID, [ASKED, answered]))).toEqual([['tm-00000000dd12', false]])
    // The answer also became the card's summary, and the box his Reply named is gone (`re` dropped, `inBox` kept).
    const { re: _re, ...bare } = answered
    const moved = thread(T_ID, [ASKED, { ...bare, inBox: true } as Msg], { reply: 'Yes, the weekend is fine.', replyAt: at(8), by: 'agent' })
    expect(shown(moved)).toEqual([['tm-00000000dd12', false]])
  })

  it('his words from before this card\'s words, or after the node\'s next words: another card\'s', () => {
    const before = { ...MINE, at: at(30) }
    expect(shown(thread(T_ID, [ASKED, before]))).toEqual([])
    // The node wrote again 15 minutes ago (a later card of the thread in the chat): his Reply 10 minutes ago is under that one.
    const later = thread(T_ID, [ASKED, { id: 'tm-00000000dd15', at: at(16), text: 'And the pump?', answer: { at: at(15), text: 'The pump is primed.' } }, MINE])
    expect(shown(later)).toEqual([])
    expect(shown(later, { at: at(15) })).toEqual([['tm-00000000dd12', true]])
    // A summary the node wrote in between ends the span the same way.
    expect(shown(thread(T_ID, [ASKED, MINE], { reply: 'The pump is primed.', replyAt: at(15), by: 'agent' }))).toEqual([])
  })

  it('a part its turn filed after the row: the span starts at that filing, and the card\'s own answer never ends it', () => {
    const FILED = at(18)
    const t = thread(T_ID, [{ ...ASKED, answer: { at: FILED, text: ANSWER } }, MINE])
    expect(shown(t, { at: ROW_AT, turnAt: FILED })).toEqual([['tm-00000000dd12', true]])
    // Sent between the row and that filing: before the card's words, so not under it.
    expect(shown(thread(T_ID, [{ ...ASKED, answer: { at: FILED, text: ANSWER } }, { ...MINE, at: at(19) }]), { at: ROW_AT, turnAt: FILED })).toEqual([])
  })

  it('a summary filed a moment after its row (no turn time on the row): the card\'s own box never ends its span', () => {
    const FILED = new Date(Date.parse(ROW_AT) + 1_300).toISOString()
    const t = thread(T_ID, [{ ...MINE, re: 'description' }], { reply: ANSWER, replyAt: FILED, by: 'agent' })
    expect(shown(t, { at: ROW_AT, box: 'description' })).toEqual([['tm-00000000dd12', true]])
    // The same card once a newer summary took the place of its words (in no box any more): the span it had is closed.
    const newer = thread(T_ID, [{ ...MINE, re: 'description' }], { reply: 'The pump is primed.', replyAt: at(12), by: 'agent' })
    expect(shown(newer, { at: ROW_AT, box: null })).toEqual([])
  })

  it('words that name the reply he wrote them on: under that card after a reload, never under the newest one, which he left alone', () => {
    const NEWER = 'The pump is primed again.'
    const reply = (id: string, name: string, text: string, when: string) => ({ id, name, at: when, filedAt: when, kind: 'answer', text, from: 'answer', placed: true })
    const t = thread(T_ID, [
      { ...ASKED, req: 1, round: 'A', replies: [reply('rp-drip', 'A1', ANSWER, ROW_AT), reply('rp-pump', 'A2', NEWER, at(15))] } as Msg,
      { ...MINE, req: 1, replyTo: { thread: T_ID, id: 'rp-drip' } } as Msg,
    ])
    const older = { at: ROW_AT, replies: [{ id: 'rp-drip', at: ROW_AT }] }, newest = { at: at(15), replies: [{ id: 'rp-pump', at: at(15) }] }
    expect(shown(t, older).map(([id]) => id)).toEqual(['tm-00000000dd12'])
    expect(shown(t, newest)).toEqual([])
    // What the card's part is on the thread says that reply, and his next Reply names it.
    expect(replyTargetOf(t, EMPTY, NOW, null, older.replies)).toEqual({ threadId: T_ID, box: { re: 'tm-00000000dd11', at: ROW_AT, reply: 'rp-drip' } })
    // It says how far that card went, not how far the thread goes now: the newer reply is his to read.
    expect(replyTargetOf({ ...t, drawn_to: at(15) }, EMPTY, NOW, null, older.replies, ROW_AT).box).toEqual({ re: 'tm-00000000dd11', at: ROW_AT, reply: 'rp-drip', drewTo: ROW_AT })
    expect(replyTargetOf({ ...t, drawn_to: at(15) }, EMPTY, NOW, 'tm-00000000dd11', [], ROW_AT).box?.drewTo).toBe(ROW_AT)
  })

  it('words he typed in the chat itself: the chat draws them as his own row, never under a card; nor his pick on a decision', () => {
    const typed = { ...MINE, re: undefined, via: 'chat' as const }
    expect(shown(thread(T_ID, [ASKED, typed]))).toEqual([])
    const pick = { ...MINE, re: undefined, chose: true as const }
    expect(shown(thread(T_ID, [ASKED, pick]))).toEqual([])
  })

  it('the page\'s guess of words on their way: under no card (it may be his pick on a decision), his own Reply being drawn from his Enter', () => {
    const guess = heardOn({ ...thread(T_ID, [ASKED]), state: 'needs' }, undefined, '1 November', at(10))
    expect(guess.messages.at(-1)?.text).toBe('1 November')
    expect(shown(guess)).toEqual([])
  })
  it('a Follow up filed with no box (threads_box_input off, a card opened again by it): his words all the same, as stored', () => {
    const plain = { ...MINE, re: undefined }
    const t = thread(T_ID, [ASKED, plain])
    expect(shown(t)).toEqual([['tm-00000000dd12', true]])
    // Sent from a card on this page: under that card, never under another one of the thread.
    chatReplies.add(CARD, 'send-1')
    expect(shown(t, ROW, chatReplies.all())).toEqual([['tm-00000000dd12', true]])
    expect(shown(t, ROW, chatReplies.all(), 'card-other')).toEqual([])
  })

  it('a send this page made from an older card of the thread stays under that card, never under two', () => {
    // Sent from the card of 20 minutes ago though the node wrote again 15 minutes ago.
    const t = thread(T_ID, [ASKED, { id: 'tm-00000000dd15', at: at(16), text: 'And the pump?', answer: { at: at(15), text: 'The pump is primed.' } }, MINE])
    const sends = new Map([['send-1', 'card-old']])
    expect(shown(t, ROW, sends, 'card-old')).toEqual([['tm-00000000dd12', true]])
    expect(shown(t, { at: at(15) }, sends, 'card-new')).toEqual([])
    // After a reload the page holds no send: under the card that was the node's newest word then.
    expect(shown(t, { at: at(15) }, NONE, 'card-new')).toEqual([['tm-00000000dd12', true]])
  })

  it('a Reply whose way to the task ended for good (its stored delivery dropped) says so instead of waiting', () => {
    const undelivered = (t: OrgThread) => sentRepliesOf(t, ROW, CARD, NONE).map((r) => [r.m.id, r.undelivered])
    const on = (state: string) => thread(T_ID, [ASKED, { ...MINE, delivery: { state, at: at(9) } } as Msg])
    expect(undelivered(on('dropped'))).toEqual([['tm-00000000dd12', true]])
    for (const state of ['pending', 'claimed', 'delivered']) expect(undelivered(on(state))).toEqual([['tm-00000000dd12', false]])
    expect(undelivered(thread(T_ID, [ASKED, MINE]))).toEqual([['tm-00000000dd12', false]])
  })

  it('a row with no time shows only what this page sent from it; a failed send files nothing', () => {
    expect(shown(thread(T_ID, [ASKED, MINE]), { at: '' })).toEqual([])
    expect(shown(thread(T_ID, [ASKED]), ROW, chatReplies.all())).toEqual([])
  })
})

describe('a Reply on a card he acknowledged, filed by the server\'s own rule', () => {
  const START = Date.parse('2026-12-12T09:00:00.000Z')
  const min = (n: number) => new Date(START + n * 60_000).toISOString()
  const CARD_ROW = { at: min(5), box: 'description' }
  /** His ask, the node's answer five minutes on (the chat card), his Acknowledge a minute later: the card closes. */
  function acknowledged() {
    const asked = fileMessage(emptyThreads('lead-1'), { text: 'Is the drip line fixed?', via: 'chat', at: min(0) })
    const id = asked.thread.id
    const answered = updateThread(asked.file, id, { state: 'answered', reply: ANSWER }, 'task:lead-1', min(5)).file
    return { id, file: updateThread(answered, id, { close: 'acked' }, 'human', min(6)).file }
  }
  const web = (threads: readonly unknown[]) => threads as unknown as OrgThread[]
  const under = (threads: OrgThread[], id: string, sends: ReadonlyMap<string, string> = new Map()) =>
    sentRepliesOf(threads.find((x) => x.id === id)!, CARD_ROW, 'card-ack', sends, threads).map((r) => [r.m.text, r.t.id, r.waits])

  // Since 2026-12-19 a reply on a closed card opens that card again, however long ago it closed (threads-model.ts fileMessage).
  it('an hour later: the server opens the same thread again; his words sit under the card he replied on, waiting', () => {
    const { id, file } = acknowledged()
    const target = replyTargetOf(web(file.threads).find((x) => x.id === id)!, EMPTY, START + 60 * 60_000, 'description')
    expect(target).toEqual({ threadId: id })
    const r = fileMessage(file, { text: 'Can it wait until the weekend?', via: 'follow-up', threadId: target.threadId, key: 'send-9', at: min(60) })
    expect([r.created, r.thread.id, r.thread.follows, !!r.thread.closed]).toEqual([false, id, undefined, false])
    const threads = web(r.file.threads)
    expect(under(threads, id)).toEqual([['Can it wait until the weekend?', id, true]])
    // The page that sent it holds its send id: the same, under that card alone.
    expect(under(threads, id, new Map([['send-9', 'card-ack']]))).toEqual([['Can it wait until the weekend?', id, true]])
    expect(under(threads, id, new Map([['send-9', 'card-other']]))).toEqual([])
    // The node's answer under his words ends the wait.
    const answered = threads.map((x) => ({ ...x, messages: x.messages.map((m) => (m.key === 'send-9' ? { ...m, answer: { at: min(70), text: 'Yes, Saturday is fine.', part: true } } : m)) })) as OrgThread[]
    expect(under(answered, id)).toEqual([['Can it wait until the weekend?', id, false]])
  })

  it('a thread an older server opened to follow the closed card, as stored: his words still sit under the card he replied on', () => {
    const { id, file } = acknowledged()
    const next = 'th-00000000dd09'
    const follow = thread(next, [{ id: 'tm-00000000dd19', at: min(60), text: 'Can it wait until the weekend?', via: 'follow-up', key: 'send-9' }], { state: 'new', follows: id, createdAt: min(60), updatedAt: min(60) })
    const threads = [...web(file.threads), follow]
    // The card he acknowledged stays closed: nothing of it comes back.
    expect(threads.find((x) => x.id === id)!.closed).toBeTruthy()
    expect(under(threads, id)).toEqual([['Can it wait until the weekend?', next, true]])
    expect(under(threads, id, new Map([['send-9', 'card-ack']]))).toEqual([['Can it wait until the weekend?', next, true]])
    expect(under(threads, id, new Map([['send-9', 'card-other']]))).toEqual([])
    // The node's answer under his words, on the thread that follows it, ends the wait.
    const answered = threads.map((x) => (x.id !== next ? x : { ...x, state: 'answered', messages: x.messages.map((m) => ({ ...m, answer: { at: min(70), text: 'Yes, Saturday is fine.', part: true } })) })) as OrgThread[]
    expect(under(answered, id)).toEqual([['Can it wait until the weekend?', next, false]])
  })

  it('minutes later: the server opens the same thread again, and his words are under its card as stored', () => {
    const { id, file } = acknowledged()
    const r = fileMessage(file, { text: 'And the pump?', via: 'follow-up', threadId: id, at: min(9) })
    expect([r.created, r.thread.id, !!r.thread.closed]).toEqual([false, id, false])
    expect(under(web(r.file.threads), id)).toEqual([['And the pump?', id, true]])
  })
})

describe('a Reply naming his message\'s box, its card\'s turn also writing the summary, filed by the server\'s own rule', () => {
  const START = Date.parse('2026-12-12T09:00:00.000Z')
  const min = (n: number) => new Date(START + n * 60_000).toISOString()
  const ROW_AT = min(5)
  const WORDS = 'The seed tray sprouted: twelve of sixteen cells show leaves.'
  const web = (threads: readonly unknown[]) => threads as unknown as OrgThread[]
  /** His ask; the node's part under it at the row's time, and its summary the same turn filed a moment later (the server's clock). */
  function answered() {
    const asked = fileMessage(emptyThreads('lead-1'), { text: 'How is the seed tray?', via: 'chat', at: min(0), sid: SID })
    const id = asked.thread.id
    const withPart = { ...asked.file, threads: asked.file.threads.map((t) => (t.id !== id ? t : { ...t, messages: t.messages.map((m) => ({ ...m, answer: { at: ROW_AT, text: WORDS, part: true, sid: SID } })) })) }
    const filed = new Date(Date.parse(ROW_AT) + 1_300).toISOString()
    return { id, mid: asked.message.id, file: updateThread(withPart as never, id, { state: 'answered', reply: WORDS }, 'task:lead-1', filed).file }
  }
  /** What the card of row ROW_AT shows, its box as the card finds it (partStandingOf), read from the stored threads alone (a reload: no send held). */
  function under(threads: OrgThread[], id: string, now: number) {
    const t = threads.find((x) => x.id === id)!
    const box = partStandingOf(t, EMPTY, now, { at: ROW_AT, streaming: false }, { words: WORDS, closed: true }).answer?.box ?? null
    return { box, shown: sentRepliesOf(t, { at: ROW_AT, box }, 'card-seed', new Map(), threads).map((r) => [r.m.text, r.waits]) }
  }

  it('his words show under the card before any answer, after holding words, and after the answer (then not waiting); under no later card', () => {
    const { id, mid, file } = answered()
    const at10 = START + 10 * 60_000
    const target = replyTargetOf(web(file.threads).find((x) => x.id === id)!, EMPTY, at10, mid)
    expect(target).toEqual({ threadId: id, box: { re: mid, at: ROW_AT } })
    const r = fileMessage(file, { text: 'Should the tray go outside?', via: 'follow-up', threadId: id, re: target.box!.re, reAt: target.box!.at!, key: 'send-7', at: min(10), sid: SID })
    expect(r.message.re).toBe(mid)
    // Before any answer (a reload, a second window).
    const before = under(web(r.file.threads), id, at10)
    expect(before.box).toBe(mid)
    expect(before.shown).toEqual([['Should the tray go outside?', true]])
    // Holding words under his Reply, the summary as it was.
    const hold = web(r.file.threads).map((x) => (x.id !== id ? x : { ...x, state: 'working', messages: x.messages.map((m) => (m.id !== r.message.id ? m : { ...m, answer: { at: min(11), text: 'Checking the forecast.', part: true, sid: SID } })) })) as OrgThread[]
    expect(under(hold, id, at10).shown).toEqual([['Should the tray go outside?', false]])
    // The real answer: under his Reply and as the new summary.
    const real = updateThread(r.file, id, { state: 'answered', reply: 'Yes, from Saturday.' }, 'task:lead-1', min(12)).file
    const realThreads = web(real.threads).map((x) => (x.id !== id ? x : { ...x, messages: x.messages.map((m) => (m.id !== r.message.id ? m : { ...m, answer: { at: min(12), text: 'Yes, from Saturday.', part: true, sid: SID } })) })) as OrgThread[]
    expect(under(realThreads, id, at10).shown).toEqual([['Should the tray go outside?', false]])
    // The answer's own card (a later row) never shows it.
    const t = realThreads.find((x) => x.id === id)!
    expect(sentRepliesOf(t, { at: min(12), box: r.message.id }, 'card-later', new Map(), realThreads)).toEqual([])
  })

  it('a summary filed again later with the card\'s own words never moves the card\'s span past his Reply', () => {
    const asked = fileMessage(emptyThreads('lead-1'), { text: 'How is the drip line?', via: 'chat', at: min(0), sid: SID })
    const id = asked.thread.id
    const card = updateThread(asked.file, id, { state: 'answered', reply: WORDS }, 'task:lead-1', min(5)).file
    const r = fileMessage(card, { text: 'Can it wait?', via: 'follow-up', threadId: id, re: 'description', key: 'send-8', at: min(10), sid: SID })
    expect(r.message.re).toBe('description')
    const row = { at: ROW_AT, box: 'description' }
    expect(sentRepliesOf(web(r.file.threads).find((x) => x.id === id)!, row, 'card-drip', new Map()).map((x) => x.m.text)).toEqual(['Can it wait?'])
    // The summary's time read now is later than his Reply (its box stamped again after it): the card's span still starts at its own row.
    const again = { ...web(r.file.threads).find((x) => x.id === id)!, replyAt: min(11) } as OrgThread
    expect(sentRepliesOf(again, row, 'card-drip', new Map()).map((x) => [x.m.text, x.waits])).toEqual([['Can it wait?', true]])
  })
})

describe('two cards of one thread in the chat: each Reply under one card, the thread\'s last at or before it', () => {
  const START = Date.parse('2026-12-12T09:00:00.000Z')
  const sec = (n: number) => new Date(START + n * 1000).toISOString()
  const WORDS = 'The seed tray sprouted: twelve of sixteen cells show leaves.'
  const web = (threads: readonly unknown[]) => threads as unknown as OrgThread[]
  const A_AT = sec(300)
  const B_AT = sec(340)
  /** Card A's row answers his message at A_AT; card B, a later row of the thread, writes only the summary 45 s after A's row. */
  function twoCards() {
    const asked = fileMessage(emptyThreads('lead-1'), { text: 'How is the seed tray?', via: 'chat', at: sec(0), sid: SID })
    const id = asked.thread.id
    const withPart = { ...asked.file, threads: asked.file.threads.map((t) => (t.id !== id ? t : { ...t, messages: t.messages.map((m) => ({ ...m, answer: { at: A_AT, text: WORDS, part: true, sid: SID } })) })) }
    return { id, mid: asked.message.id, file: updateThread(withPart as never, id, { state: 'answered', reply: 'The tray needs more light.' }, 'task:lead-1', sec(345)).file }
  }
  // The chat's rows: his ask, card A's row, card B's row (each names the thread as served).
  const rows = (id: string) => [{ role: 'user', timestamp: sec(0) }, { role: 'assistant', timestamp: A_AT, thread: { id } }, { role: 'assistant', timestamp: B_AT, wrote: [{ id }] }]
  const under = (t: OrgThread, row: { at: string; box?: string | null; nextAt?: string | undefined }, card: string) =>
    sentRepliesOf(t, row, card, new Map()).map((r) => r.m.text)

  it('the chat gives each card the time of its thread\'s next card, and none to the newest', () => {
    const times = cardTimesOf([...rows('th-00000000ee01'), { role: 'assistant', timestamp: sec(400), thread: { id: 'th-00000000ee02' } }])
    expect(nextCardAtOf(times, ['th-00000000ee01'], A_AT)).toBe(B_AT)
    expect(nextCardAtOf(times, ['th-00000000ee01'], B_AT)).toBeUndefined()
    // The thread it was merged into and the one the part named: the nearer next card of either.
    expect(nextCardAtOf(times, ['th-00000000ee02', 'th-00000000ee01'], A_AT)).toBe(B_AT)
    expect(nextCardAtOf(null, ['th-00000000ee01'], A_AT)).toBeUndefined()
  })

  it('a later card that wrote only the summary 45 s after the earlier row: his Reply on it after a reload shows under it alone', () => {
    const { id, mid, file } = twoCards()
    const r = fileMessage(file, { text: 'Should the tray go outside?', via: 'follow-up', threadId: id, re: 'description', key: 'send-5', at: sec(400), sid: SID })
    const t = web(r.file.threads).find((x) => x.id === id)!
    const times = cardTimesOf(rows(id))
    expect(under(t, { at: A_AT, box: mid, nextAt: nextCardAtOf(times, [id], A_AT) }, 'card-a')).toEqual([])
    expect(under(t, { at: B_AT, box: 'description', nextAt: nextCardAtOf(times, [id], B_AT) }, 'card-b')).toEqual(['Should the tray go outside?'])
  })

  it('two Replies from the two cards: each under its own card', () => {
    const { id, mid, file } = twoCards()
    const first = fileMessage(file, { text: 'Is it warm enough?', via: 'follow-up', threadId: id, re: mid, key: 'send-3', at: sec(320), sid: SID })
    const second = fileMessage(first.file, { text: 'Should the tray go outside?', via: 'follow-up', threadId: id, re: 'description', key: 'send-4', at: sec(400), sid: SID })
    const t = web(second.file.threads).find((x) => x.id === id)!
    const times = cardTimesOf(rows(id))
    expect(under(t, { at: A_AT, box: mid, nextAt: nextCardAtOf(times, [id], A_AT) }, 'card-a')).toEqual(['Is it warm enough?'])
    expect(under(t, { at: B_AT, box: 'description', nextAt: nextCardAtOf(times, [id], B_AT) }, 'card-b')).toEqual(['Should the tray go outside?'])
  })

  it('his own row filed under the thread (his first Reply, read back in the history) is no card: his second Reply still shows under the card', () => {
    const { id, file } = twoCards()
    const first = fileMessage(file, { text: 'Is it warm enough?', via: 'follow-up', threadId: id, re: 'description', key: 'send-7', at: sec(400), sid: SID })
    const second = fileMessage(first.file, { text: 'Should the tray go outside?', via: 'follow-up', threadId: id, re: 'description', key: 'send-8', at: sec(500), sid: SID })
    const t = web(second.file.threads).find((x) => x.id === id)!
    // His first Reply's row in the chat, `thread` set to the thread it was filed under.
    const times = cardTimesOf([...rows(id), { role: 'user', timestamp: sec(401), thread: { id } }])
    expect(nextCardAtOf(times, [id], B_AT)).toBeUndefined()
    expect(under(t, { at: B_AT, box: 'description', nextAt: nextCardAtOf(times, [id], B_AT) }, 'card-b')).toEqual(['Is it warm enough?', 'Should the tray go outside?'])
  })

  it('the newest card with no later write of the node: its Reply shows under it, waiting', () => {
    const { id, file } = twoCards()
    const r = fileMessage(file, { text: 'Should the tray go outside?', via: 'follow-up', threadId: id, re: 'description', key: 'send-6', at: sec(900), sid: SID })
    const t = web(r.file.threads).find((x) => x.id === id)!
    expect(sentRepliesOf(t, { at: B_AT, box: 'description' }, 'card-b', new Map()).map((x) => [x.m.text, x.waits])).toEqual([['Should the tray go outside?', true]])
  })
})

describe('his Reply on its way: drawn under the card from his Enter until the stored thread holds it', () => {
  const T_ID = 'th-00000000ff01'
  const MINE: Msg = { id: 'tm-00000000ff12', at: at(10), text: 'Can it wait until the weekend?', via: 'follow-up', key: 'send-ff' }

  it('from his Enter, before the server answered; still after its answer until the thread read here holds it; then the stored one alone', () => {
    chatReplies.sending('card-ff', 'Can it wait until the weekend?', at(10))
    const going = chatReplies.pendingAll().get('card-ff')
    expect(pendingShown(going, [])).toBe(true)
    chatReplies.add('card-ff', 'send-ff')
    const answered = chatReplies.pendingAll().get('card-ff')
    expect(answered?.id).toBe('send-ff')
    expect(pendingShown(answered, [])).toBe(true)
    const stored = sentRepliesOf(thread(T_ID, [MINE]), { at: at(20) }, 'card-ff', chatReplies.all())
    expect(stored.map((r) => r.m.id)).toEqual(['tm-00000000ff12'])
    expect(pendingShown(answered, stored)).toBe(false)
  })

  it('a send that did not go takes them away: the field has them back', () => {
    chatReplies.sending('card-fg', 'Is the hose long enough?', at(5))
    chatReplies.failed('card-fg')
    expect(chatReplies.pendingAll().get('card-fg')).toBeUndefined()
    expect(pendingShown(undefined, [])).toBe(false)
  })

  it('a send that went with no id (a resend of a waiting send, a redirect, an answer naming no message): the card stops drawing it', () => {
    chatReplies.sending('card-fh', 'Is the hose long enough?', at(5))
    chatReplies.went('card-fh')
    expect(chatReplies.pendingAll().get('card-fh')).toBeUndefined()
  })

  it('a send that went with its id: the card keeps drawing it until the stored thread holds it', () => {
    chatReplies.sending('card-fi', 'Is the hose long enough?', at(5))
    chatReplies.add('card-fi', 'send-fi')
    chatReplies.went('card-fi')
    expect(chatReplies.pendingAll().get('card-fi')?.id).toBe('send-fi')
  })

  it('one Reply on its way per card: while the first has no id, the card says a second must wait; once taken, it may go', () => {
    const soon = Date.parse(at(5)) + 1_000
    expect(sendingFrom('card-fj', soon)).toBe(false)
    chatReplies.sending('card-fj', 'Water at dawn?', at(5))
    expect(sendingFrom('card-fj', soon)).toBe(true)
    expect(sendingFrom('card-other', soon)).toBe(false)
    chatReplies.add('card-fj', 'send-fj')
    expect(sendingFrom('card-fj', soon)).toBe(false)
    expect([...chatReplies.all()].filter(([, card]) => card === 'card-fj')).toEqual([['send-fj', 'card-fj']])
  })

  it('a send the server never answers holds the card\'s next Reply back only for SENDING_HOLD_MS, never until a reload', () => {
    const sent = Date.parse(at(5))
    chatReplies.sending('card-fk', 'Prune the pear tree?', at(5))
    expect(sendingFrom('card-fk', sent + SENDING_HOLD_MS - 1)).toBe(true)
    expect(sendingFrom('card-fk', sent + SENDING_HOLD_MS)).toBe(false)
  })

  it('the late answer of an earlier send never marks or drops the card\'s newer one', () => {
    chatReplies.sending('card-fl', 'Prune the pear tree?', at(5))
    chatReplies.sending('card-fl', 'And the plum?', at(4))
    // The first send (named by its time) settles late, each way it can.
    chatReplies.add('card-fl', 'send-first', at(5))
    expect(chatReplies.pendingAll().get('card-fl')).toEqual({ text: 'And the plum?', at: at(4) })
    chatReplies.went('card-fl', at(5))
    chatReplies.failed('card-fl', at(5))
    expect(chatReplies.pendingAll().get('card-fl')).toEqual({ text: 'And the plum?', at: at(4) })
    // Its own answer still does.
    chatReplies.add('card-fl', 'send-second', at(4))
    expect(chatReplies.pendingAll().get('card-fl')?.id).toBe('send-second')
    chatReplies.sending('card-fm', 'Mulch now?', at(3))
    chatReplies.went('card-fm', at(3))
    expect(chatReplies.pendingAll().has('card-fm')).toBe(false)
  })
})

describe('his words stand once: the chat shows them, the card does not repeat them', () => {
  const TH = 'th-00000000ff01', OTHER = 'th-00000000ff02'
  const mine = (text: string, thread: string | null = TH, minAgo = 5) => ({ role: 'user', text, timestamp: at(minAgo), ...(thread ? { thread: { id: thread } } : {}) })
  const own = (...rows: Array<Record<string, unknown>>) => chatSaidOf(rows)
  const said = (chat: ReturnType<typeof chatSaidOf>, text: string, threads: Array<string | undefined> = [TH], minAgo = 5) => saidUnder(chat, 'msg-1', threads, text, at(minAgo))
  it('finds what he said on the thread in the history, and a send on its way by the thread it named, spaces aside', () => {
    const chat = chatSaidKept(null, own(mine('Water\n at dawn?'), { role: 'assistant', text: 'At dawn.' }), [{ kind: 'user', msg: { role: 'user', text: 'And the plum?', timestamp: at(4), threadId: TH } }])
    expect(said(chat, 'Water at dawn?')).toBe(true)
    expect(said(chat, 'And the plum?')).toBe(true)
    expect(said(chat, 'At dawn.')).toBe(false)
  })
  it('a row of his whose thread is not read yet is his words all the same: they never show on the card and then go', () => {
    expect(said(own(mine('Water at dawn?', null)), 'Water at dawn?')).toBe(true)
    // As a line of its own among what Walnut and Claude Code add, and a long one by its start.
    expect(said(own(mine('[Images attached by the user: 1]\n/tmp/garden/bed.png\n\nWater\n  at dawn?\n\n<walnut-hint>filed</walnut-hint>', null)), 'Water\nat dawn?')).toBe(true)
    const long = 'Water the beds at dawn. '.repeat(400)
    expect(said(own(mine(`And the plum?\n${long}`, null)), `${long.slice(0, 4000)}\u2026`)).toBe(true)
  })
  it('a row filed on no thread that only holds his words inside a longer line, or stands minutes away, is not his send', () => {
    expect(said(own(mine('Looks ok, water the beds too', null)), 'ok')).toBe(false)
    expect(said(own(mine('ok', null, 1)), 'ok'), 'the same word four minutes later').toBe(false)
    expect(said(own(mine('ok', null, 9)), 'ok'), 'and four minutes before').toBe(false)
    expect(said(own(mine('ok', null, 4)), 'ok')).toBe(true)
  })
  it.each([
    ['a picture\'s lines above them', '[Images attached by the user: 1]\n/tmp/garden/bed.png\n\nWater at dawn?'],
    ['Walnut\'s notes under them', 'Water at dawn?\n\n<walnut-hint>filed on the thread</walnut-hint>'],
    ['another send taken in the same line', 'And the plum?\nWater at dawn?'],
  ])('a row that says more than his words: %s', (_name, row) => {
    expect(said(own(mine(row)), 'Water at dawn?')).toBe(true)
  })
  it('the same short words on another thread, or long before, are not these', () => {
    expect(said(own(mine('ok', OTHER)), 'ok')).toBe(false)
    expect(said(own(mine('ok', TH, 60)), 'ok')).toBe(false)
    // Merged since: the thread it was filed on, and the one it is in now.
    expect(said(own(mine('ok', OTHER)), 'ok', [TH, OTHER])).toBe(true)
  })
  it('a long message: the store keeps its start only', () => {
    const long = 'Water the beds at dawn. '.repeat(400)
    expect(said(own(mine(long)), `${long.slice(0, 4000)}\u2026`)).toBe(true)
  })
  it('pictures alone say no words', () => {
    expect(own(mine('  ')).said).toEqual([])
    expect(said(own(mine('Water at dawn?')), '  ')).toBe(false)
  })
  it('stays itself while it says the same, so no card draws again', () => {
    const first = chatSaidKept(null, own(mine('And the plum?')))
    expect(chatSaidKept(first, own(mine('And the plum?')))).toBe(first)
    expect(chatSaidKept(first, own(mine('And the pear?')))).not.toBe(first)
    expect(chatSaidKept(first, own({ role: 'assistant', msgId: 'msg-1', hidden: '<walnut-card open="th-00000000ff01"/>' }, mine('And the plum?')))).not.toBe(first)
  })
})

describe('his Reply on a card whose words are no whole reply of the thread, after a reload', () => {
  const FIRST = at(20), LAST = at(18)
  const his = (extra: Record<string, unknown>): Msg => ({ id: 'tm-00000000dd12', at: at(10), text: 'Which joint was it?', via: 'follow-up', re: 'tm-00000000dd11', reReplies: ['A0'], ...extra } as never)
  const under = (m: Msg) => {
    const t = thread('th-00000000dd01', [ASKED, m])
    const cards = [{ at: FIRST, nextAt: LAST, replies: [] }, { at: LAST, replies: [{ id: 'rp-garden-1', at: LAST }] }, { at: at(12), replies: [] }]
    return cards.flatMap((c, k) => (sentRepliesOf(t, { box: null, ...c }, `card-${k}`, new Map()).length ? [k] : []))
  }

  it('names the card he pressed it on by its time, beside the name no reply holds, and says it showed nothing later', () => {
    const t = thread('th-00000000dd01', [ASKED])
    expect(replyTargetOf(t, EMPTY, NOW, null, [], FIRST).box).toEqual({ re: 'tm-00000000dd11', at: FIRST, drewTo: FIRST, replies: ['A0'] })
  })

  it('stands under that card alone, never under the one his time falls in', () => {
    expect(under(his({ fromCard: FIRST }))).toEqual([0])
    expect(under(his({ fromCard: at(12) }))).toEqual([2])
  })

  it('one an older version filed, naming no card, stands where its time puts it', () => {
    expect(under(his({}))).toEqual([2])
  })
})
