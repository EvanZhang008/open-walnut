/**
 * No merge is refused for its length, and none cuts words the user has not read. Until 2026-12-24
 * a merge of two cards whose results did not fit in one
 * summary was refused (cut_unread) and the session told to shorten one.
 *
 * What holds instead, whatever the lengths: every message of both cards is whole on the kept card after the
 * merge, one of its own, unread where he had not read it (thread-merge-keeps.ts), and as many
 * replies are unread as before. Also: a card whose own work goes on is not turned into a finished one
 * by a result that joins it. Made-up garden data, the model alone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fileMessage, mergeThreads, THREAD_REPLY_MAX, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model'
import { setChoiceReads } from '../../../src/core/org/choice-reads-switch'
import { setChoiceReadsRead, setReadsNothingRead } from '../../../src/core/org/reads-nothing'
import { cardView, exchangesOf, hasThreadNews, shownOnlyAnswered, shownToHim, summaryUnread, unreadReplies } from '../../../src/core/org/thread-view'
import { boxesOfCard, historyOf } from '../../../src/core/org/thread-card-boxes'
import { descriptionOf, drawnSummary, replyKeyOf } from '../../../src/core/org/thread-reply-view'
import { unmergeThread } from '../../../src/core/org/thread-unmerge'
import { readMarks } from '../../../src/core/org/organize/guards'
import { ackHoldsResult, saidMoreSinceAck } from '../../../src/core/org/thread-known'
import { settleVerdict } from '../../../src/core/org/thread-settle'
import { asStored, mergeLoss } from '../../../src/core/org/thread-merge-keeps'
import { owedQuestions } from '../../../src/core/org/thread-owed'
import { putSummary, takeSummary } from '../../../src/core/org/thread-covered'
import { leftWrite } from '../../../src/core/org/thread-merge-left'
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write'
import { named } from '../../../src/core/org/which-message-name.js'
import { mergeStored, messagesOn, numbered } from '../../helpers/numbered-threads'

const BY = 'task:garden' as const
/** When the merges here are made. */
const JOINED = '2026-12-26T09:00:00.000Z'
const at = (min: number) => new Date(Date.UTC(2026, 11, 9, 9, min)).toISOString()
const words = (tag: string, n: number) => `${tag} ${'the pear rows were pruned and tied to the wire. '.repeat(400)}`.slice(0, n - 5).trimEnd().padEnd(n - 5, 'x') + ` ${tag.slice(0, 4)}`

/** A card with one question of his and its answer, the summary too; `read`: he read it. */
function card(id: string, text: string, min: number, read = false, more: Partial<OrgThread> = {}): OrgThread {
  const reply = { name: 'A1', at: at(min + 1), filedAt: at(min + 1), kind: 'answer', text, from: 'answer', ...(read ? { acted: { at: at(min + 2), how: 'ack' } } : {}) }
  return {
    id, title: `Matter ${id}`, titled: true, state: 'answered', createdAt: at(min), updatedAt: at(min + 1), by: BY,
    messages: [{ id: `tm-${id.slice(3)}01`, at: at(min), text: `Question of ${id}?`, via: 'chat', req: min, readsNothing: true, answer: { text, at: at(min + 1), part: true }, replies: [reply], ...(read ? { readAt: at(min + 2) } : {}) }],
    reply: text, replyAt: at(min + 1), reply_by: BY, ...(read ? { ackedAt: at(min + 2), entriesRead: { description: at(min + 1) } } : {}), ...more,
  } as unknown as OrgThread
}
const merged = (from: OrgThread, into: OrgThread, by: 'human' | typeof BY = BY) =>
  mergeThreads({ version: 1, taskId: 'garden', threads: [named(from), named(into)] } as unknown as ThreadsFile, from.id, into.id, by, JOINED, {}).thread
/** The file as the store keeps it; `read`: the cards he had read all of. */
const kept0f = (read: string[], ...threads: OrgThread[]) => numbered({ version: 1, taskId: 'garden', threads } as unknown as ThreadsFile, at(50), Object.fromEntries(read.map((id) => [id, at(50)])))
/** The merge into INTO as stored. */
const stored = (file: ThreadsFile, by: 'human' | typeof BY = BY, from = FROM) => mergeStored(file, from, INTO, by, JOINED, {})
const LATER = '2026-12-26T09:00:01.000Z'
/** What the merge left open, written on the kept card as the store writes it (thread-merge-left.ts noteLeft). */
function leave(file: ThreadsFile, left: string): OrgThread {
  const kept = file.threads.find((t) => t.id === INTO)!, w = leftWrite(kept, { id: FROM }, left)!
  // A reply with no state beside a decision that waits is filed, and nothing else of the card is written (threads-store.ts patchThread).
  const summed = takeSummary(kept, w.patch, BY, LATER)
  const after = summed ? file : updateThread(file, INTO, w.patch, BY, LATER).file
  return withRequests(file, after, { node: 'garden', marks: FIRST_MARKS, at: LATER, said: w.said ?? [], spoke: new Set([INTO]), ...(summed ? { file: { thread: INTO, put: (e) => { putSummary(e, summed.summary, '') } } } : {}) }).file.threads.find((t) => t.id === INTO)!
}
/** Each of these texts is a message of the card, once, with this status. */
function says(t: OrgThread, ...words: Array<[string, 'read' | 'acknowledged' | 'decide']>): void {
  const all = messagesOn(t, LATER)
  for (const [w, status] of words) expect(all.filter(([x]) => x === w), w.slice(0, 40)).toEqual([[w, status]])
}
const FROM = 'th-0000000c9e01'
const INTO = 'th-0000000c9e02'

beforeEach(() => setReadsNothingRead(() => true))
afterEach(() => setReadsNothingRead(() => false))

describe('a merge of any length', () => {
  const HEAD = '\n\nEarlier on this card: '.length
  const lengths: Array<[string, number, number]> = [
    ['short', 200, 200],
    ['both exactly at what one summary holds', 900, THREAD_REPLY_MAX - 900 - HEAD],
    ['one character more', 900, THREAD_REPLY_MAX - 900 - HEAD + 1],
    ['both nearly full', 1900, 1900],
    ['both full', THREAD_REPLY_MAX, THREAD_REPLY_MAX],
  ]
  for (const [name, a, b] of lengths) {
    for (const [who, fromRead, intoRead] of [['both unread', false, false], ['only the moving one unread', false, true], ['only the kept one unread', true, false]] as const) {
      it(`${name}, ${who}: goes, and loses no unread word`, () => {
        const from = card(FROM, words('MOVED', a), 1, fromRead)
        const into = card(INTO, words('KEPTS', b), 10, intoRead)
        const before = unreadReplies(from).length + unreadReplies(into).length
        expect(before).toBe(Number(!fromRead) + Number(!intoRead))
        const kept = merged(from, into)
        expect(unreadReplies(kept)).toHaveLength(before)
        says(stored(kept0f([], from, into)).thread, [from.reply!, fromRead ? 'acknowledged' : 'read'], [into.reply!, intoRead ? 'acknowledged' : 'read'])
        expect(kept.reply!.length).toBeLessThanOrEqual(THREAD_REPLY_MAX)
      })
    }
  }

  it('his own merge of two cards the node opened keeps every word too', () => {
    const opener = { text: 'Pruning report.', at: at(0), from: 'node', by: BY } as OrgThread['opener']
    const from = card(FROM, words('MOVED', 1900), 1, false, { opener, messages: [] })
    const into = card(INTO, words('KEPTS', 1900), 10, false, { opener, messages: [] })
    says(stored(kept0f([], from, into), 'human').thread, [from.reply!, 'read'], [into.reply!, 'read'])
  })

  it('two long reports, each kept whole beside its own head, are both whole on the kept card', () => {
    const long = (tag: string, n: number, id: string, min: number) => {
      const text = words(tag, n)
      const reply = text.slice(0, THREAD_REPLY_MAX)
      return card(id, text, min, false, { reply, replyWhole: text, replyKey: replyKeyOf(reply) } as Partial<OrgThread>)
    }
    const from = long('MOVED', 9000, FROM, 1)
    const into = long('KEPTS', 12000, INTO, 10)
    says(stored(kept0f([], from, into)).thread, [from.replyWhole!, 'read'], [into.replyWhole!, 'read'])
    expect(unreadReplies(merged(from, into))).toHaveLength(2)
  })

  for (const n of [300, 1900]) {
    it(`taken back (${n} characters each), each card has its own words and its own unread reply again`, () => {
      const from = card(FROM, words('MOVED', n), 1)
      const into = card(INTO, words('KEPTS', n), 10)
      const file = mergeThreads({ version: 1, taskId: 'garden', threads: [from, into] } as unknown as ThreadsFile, FROM, INTO, BY, JOINED, { undo: true }).file
      const back = unmergeThread(file, INTO, FROM, 'human', '2026-12-26T10:00:00.000Z')!.file.threads
      for (const was of [from, into]) {
        const now = back.find((t) => t.id === was.id)!
        expect([now.title, now.reply, now.replyWhole, now.replyEarlier]).toEqual([was.title, was.reply, undefined, undefined])
        expect(unreadReplies(now).map((x) => x.answer!.text)).toEqual([was.reply])
      }
    })
  }

  it('a merge of a pair of any length loses nothing', () => {
    const losesNothing = (from: OrgThread, into: OrgThread) => {
      const before = { version: 1, taskId: 'garden', threads: [from, into] } as unknown as ThreadsFile
      const kept = asStored(before, mergeThreads(before, FROM, INTO, BY, JOINED, { carry: true }).file, Date.parse(JOINED)).threads.find((t) => t.id === INTO)!
      return mergeLoss(from, into, kept, Date.parse(JOINED)) === null
    }
    const pairOf = (from: OrgThread, into: OrgThread) => kept0f([], from, into).threads as [OrgThread, OrgThread]
    const long = (id: string, text: string, min: number) => { const reply = `${text.slice(0, 1990)}\u2026`; return opened(id, reply, min, false, { replyWhole: text, replyKey: replyKeyOf(reply) } as Partial<OrgThread>) }
    expect(losesNothing(...pairOf(long(FROM, words('MOVED', 3400), 1), long(INTO, words('KEPTS', 4300), 10)))).toBe(true)
    for (const n of [300, 1276, 1900]) expect(losesNothing(...pairOf(card(FROM, words('MOVED', n), 1), card(INTO, words('KEPTS', n), 10)))).toBe(true)
  })

  it('what the merge leaves open goes above both, and still cuts neither', () => {
    const from = card(FROM, words('MOVED', 1900), 1)
    const into = card(INTO, words('KEPTS', 1900), 10)
    const t = leave(stored(kept0f([], from, into)).file, 'The wire is not tight yet.')
    expect(t.reply!.startsWith('The wire is not tight yet.')).toBe(true)
    says(t, [t.reply!, 'read'], [from.reply!, 'read'], [into.reply!, 'read'])
  })
})

describe('what he did on the kept card before the merge', () => {
  const kept = (more: Partial<OrgThread> = {}) => card(INTO, words('KEPTS', 300), 10, true, more)
  const followUp = (min: number) => ({ id: 'tm-0000000c9eff', at: at(min), text: 'And the gate?', via: 'follow-up', req: 99, readsNothing: true }) as unknown as OrgThread['messages'][number]
  for (const requests of [true, false]) {
    for (const [name, into] of [
      ['his Acknowledge', () => kept()],
      ['his message there', () => { const t = kept(); return { ...t, ackedAt: undefined, messages: [...t.messages, followUp(20)] } as unknown as OrgThread }],
      ['the known mark', () => ({ ...kept(), ackedAt: undefined, known: { through: `tm-${INTO.slice(3)}01`, at: at(20), by: 'human' } }) as unknown as OrgThread],
    ] as Array<[string, () => OrgThread]>) {
      it(`${name} reads no older answer that joins it (replies as cards ${requests ? 'on' : 'off'})`, () => {
        setReadsNothingRead(() => requests)
        const from = card(FROM, words('MOVED', 300), 1)
        const t = merged(from, into())
        expect(exchangesOf(t).filter((x) => x.answer && !x.known).map((x) => x.answer!.text)).toEqual([from.reply])
        expect(hasThreadNews(t)).toBe(true)
        // Once more, into a third card: still unread there.
        const third = mergeThreads({ version: 1, taskId: 'garden', threads: [t, card('th-0000000c9e03', words('THIRD', 300), 30, true)] } as unknown as ThreadsFile, INTO, 'th-0000000c9e03', BY, '2026-12-26T10:00:00.000Z', {}).thread
        expect(exchangesOf(third).filter((x) => x.answer && !x.known).map((x) => x.answer!.text)).toEqual([from.reply])
        // His Acknowledge after it came reads it.
        expect(hasThreadNews({ ...t, ackedAt: '2026-12-27T09:00:00.000Z' } as OrgThread)).toBe(false)
      })
    }
  }

  it('an own update of the moving card, no answer of any message, is unread there too', () => {
    const from = card(FROM, words('MOVED', 300), 1, false, { messages: [], opener: { text: 'Pruning report.', at: at(0), from: 'node', by: BY } as OrgThread['opener'], entriesRead: { opener: at(0) } })
    const t = merged(from, kept({ opener: { text: 'Wire report.', at: at(9), from: 'node', by: BY } as OrgThread['opener'] }))
    expect(summaryUnread(t)).toBe(true)
    expect(t.reply).toContain(from.reply)
  })

  it('a long result he had read stays read beside an unread one of a card the node opened, whose first post he had not read either', () => {
    const opener = (text: string) => ({ text, at: at(0), from: 'node', by: BY }) as OrgThread['opener']
    const from = card(FROM, words('MOVED', 1900), 20, false, { messages: [], opener: opener('Look into the wire.') })
    const into = card(INTO, words('KEPTS', 1900), 10, true, { messages: [], opener: opener('Look into the pears.') })
    const t = stored(kept0f([INTO], from, into)).thread
    expect(descriptionOf(t)).toBe(from.reply)
    says(t, [from.reply!, 'read'], ['Look into the wire.', 'read'], [into.reply!, 'acknowledged'])
  })

  it('what he had read on its own card stays read, and the card keeps his Acknowledge', () => {
    const t = merged(card(FROM, 'The leaves went along.', 1, true), kept())
    expect(t.ackedAt).toBe(at(12))
    expect(hasThreadNews(t)).toBe(false)
  })
})

describe('a card whose own work goes on', () => {
  it('stays working when a result he has not read joins it, and that result is still his to read', () => {
    const from = card(FROM, 'The leaves go along with it.', 10, false, { latest: 'Leaves go along' })
    const into = card(INTO, 'Two gardens are asked for a seed list.', 1, false, { state: 'working', latest: 'Asked for lists' })
    into.messages = [{ ...into.messages[0]!, answer: undefined, replies: undefined } as unknown as OrgThread['messages'][number]]
    const kept = merged(from, into)
    expect(kept.state).toBe('working')
    expect(kept.latest).toBe('Asked for lists')
    expect(merged(from, { ...into, latest: undefined } as OrgThread).latest).toBeUndefined()
    expect(unreadReplies(kept)).toHaveLength(1)
  })

  it('comes into his sight as answered where no reply is kept unread by itself', () => {
    setReadsNothingRead(() => false)
    const kept = merged(card(FROM, 'The leaves go along with it.', 10), card(INTO, 'Two gardens are asked for a seed list.', 1, true, { state: 'working' }))
    expect(kept.state).toBe('answered')
  })
})

/** Two cards the node opened: each result is in its card's summary alone, no message of his. */
const opened = (id: string, text: string, min: number, read = false, more: Partial<OrgThread> = {}) =>
  card(id, text, min, read, { messages: [], opener: { text: `Look into ${id}.`, at: at(min - 1), from: 'node', by: BY } as OrgThread['opener'], ...(read ? { entriesRead: { opener: at(min - 1), description: at(min + 1) } } : {}), ...more })
/** A card he read and acknowledged. */
const kept0 = () => card(INTO, 'The pears are pruned.', 10, true)
/** Every word the page draws of the card: what a client is sent, as its boxes and its folded history. */
const drawn = (t: OrgThread) => {
  const d = drawnSummary(t)
  const card = cardView(d, new Set(), { reply: true })
  return JSON.stringify([descriptionOf(d), openBoxes(t).map(([x]) => (x === descriptionOf(d) ? '' : x)), historyOf(d, card, exchangesOf(d)).map((h) => h.text)])
}
/** The open boxes the page draws, each as its words and its Acknowledge. */
const openBoxes = (t: OrgThread): Array<[string, unknown]> => {
  const d = drawnSummary(t)
  return boxesOfCard(d as Parameters<typeof boxesOfCard>[0], cardView(d, new Set(), { reply: true }), new Set(), d.state === 'needs', Date.parse(JOINED)).open.map((b) => [b.text ?? '', b.ack])
}
const fileOf = (...threads: OrgThread[]) => ({ version: 1, taskId: 'garden', threads }) as unknown as ThreadsFile

describe('what the merge does not touch (review of 2026-12-24)', () => {
  it('his question nobody answered stays unanswered, and the summary keeps its own time', () => {
    const from = opened(FROM, 'The wire is tight.', 1)
    const asked = { id: 'tm-0000000c9e99', at: at(20), text: 'Is the gate shut?', via: 'follow-up', req: 7 } as unknown as OrgThread['messages'][number]
    const into = card(INTO, 'The pears are pruned.', 10, false, { state: 'working', opener: from.opener })
    into.messages = [...into.messages, asked]
    const before = owedQuestions(into).length
    expect(before).toBe(1)
    const t = merged(from, into)
    expect(owedQuestions(t)).toHaveLength(before)
    if (t.reply!.startsWith('The wire')) expect(t.replyAt).toBe(at(2))
  })

  it('an unread summary merged in is not read by what he did there before, and is by its own mark', () => {
    const t = merged(opened(FROM, 'The wire is tight.', 1), opened(INTO, 'The pears are pruned.', 10, true))
    expect([t.reply!.split('\n')[0], t.replyAt, summaryUnread(t)]).toEqual(['The wire is tight.', at(2), true])
    // Still so once a second card he had read joins it.
    const again = merged(opened('th-0000000c9e04', 'The shed is swept.', 4, true), t)
    expect(summaryUnread(again)).toBe(true)
    expect(summaryUnread({ ...t, entriesRead: { description: t.replyAt } } as OrgThread)).toBe(false)
  })

  it('what is left open, written on the card, wipes no unread result', () => {
    const [from, into] = [opened(FROM, words('MOVED', 1900), 1), opened(INTO, words('KEPTS', 1900), 10)]
    const t = leave(stored(kept0f([], from, into)).file, 'The wire is not tight yet.')
    says(t, [t.reply!, 'read'], [from.reply!, 'read'], [into.reply!, 'read'])
    expect(shownToHim(t, undefined, Date.parse(JOINED))).toBe(true)
  })

  it('a result that fills a whole summary by itself stays whole and unread beside what is left', () => {
    const text = words('MOVED', 15_990)
    const reply = `${text.slice(0, 1990)}\u2026`
    const from = opened(FROM, reply, 20, false, { replyWhole: text, replyKey: replyKeyOf(reply) } as Partial<OrgThread>)
    const t = leave(stored(kept0f([INTO], from, opened(INTO, 'The pears are pruned.', 10, true))).file, 'The wire is not tight yet.')
    expect(t.reply!.startsWith('The wire is not tight yet.')).toBe(true)
    says(t, [text, 'read'])
  })

  for (const left of ['', 'The gate is open.']) {
    it(`a decision that waits on him keeps its words, and the result that joins it is a message of its own, unread (${left ? 'something, one more message,' : 'nothing'} left open)`, () => {
      for (const read of [true, false]) {
        const into = opened(INTO, words('DECIDE', 1900), 10, read, { state: 'needs', needsAt: at(11), ask: 'Which wire?', options: [{ id: 'o1', label: 'Steel' }] })
        const from = opened(FROM, words('MOVED', 1900), 20)
        const m = stored(kept0f([], from, into)), t = left ? leave(m.file, left) : m.thread
        expect([t.state, t.options?.length]).toEqual(['needs', 1])
        expect(descriptionOf(t)).toBe(into.reply)
        says(t, [from.reply!, 'read'], ...(left ? [[`${left}\n\nMerged in: [${FROM}](thread:${FROM})`, 'read'] as [string, 'read']] : []))
        expect(messagesOn(t, LATER).filter(([, status]) => status === 'decide').map(([w]) => w.startsWith(into.reply!))).toEqual([true])
      }
    })
  }

  for (const left of ['', 'The gate is open.']) {
    it(`a long result he had read is whole and read beside the new one (${left ? 'something' : 'nothing'} left open)`, () => {
      const [from, into] = [opened(FROM, words('MOVED', 1900), 20), opened(INTO, words('KEPTS', 1900), 10, true)]
      const m = stored(kept0f([INTO], from, into)), t = left ? leave(m.file, left) : m.thread
      says(t, [into.reply!, 'acknowledged'], [from.reply!, 'read'])
    })
  }

  it('a result in the summary alone keeps its card in his sight, whatever else on it is unread', () => {
    const from = opened(FROM, 'The wire has rust.', 30)
    const t = merged(from, card(INTO, 'The pears are pruned.', 10, false, { state: 'working', opener: from.opener }))
    expect(shownOnlyAnswered(t)).toBe(true)
    const read = { ...t, messages: t.messages.map((m) => ({ ...m, readAt: '2026-12-27T09:00:00.000Z' })) } as OrgThread
    expect(summaryUnread(read)).toBe(true)
    expect(shownToHim(read, undefined, Date.parse(JOINED))).toBe(true)
  })

  it('three unread results of any length, then a card he had read: all three stay whole and unread', () => {
    const all = [words('ONEEE', 9000), words('TWOOO', 9000), words('THREE', 9000)]
    const long = (id: string, text: string, min: number) => { const reply = text.slice(0, THREAD_REPLY_MAX); return opened(id, reply, min, false, { replyWhole: text, replyKey: replyKeyOf(reply) } as Partial<OrgThread>) }
    let file = kept0f(['th-0000000c9e06'], long(INTO, all[0]!, 10), long(FROM, all[1]!, 20), long('th-0000000c9e05', all[2]!, 30), opened('th-0000000c9e06', 'The shed is swept.', 40, true))
    for (const id of [FROM, 'th-0000000c9e05', 'th-0000000c9e06']) file = stored(file, BY, id).file
    says(file.threads.find((t) => t.id === INTO)!, ...all.map((w) => [w, 'read'] as [string, 'read']), ['The shed is swept.', 'acknowledged'])
  })

  // The class: every rule that compares what he did on a card with its summary's time (review of the fix, 2026-12-24).
  it('no close Walnut makes by itself takes a card whose merged-in result he has not read', () => {
    const his = (min: number, text: string) => ({ id: `tm-0000000c9e${min}`, at: at(min), text, via: 'chat' }) as unknown as OrgThread['messages'][number]
    const from = card(FROM, 'The wire is tight.', 1, true, { reply: 'The pears have fire blight.', replyAt: at(5) })
    const into = card(INTO, 'The pears are pruned.', 10, true)
    into.messages = [{ ...into.messages[0]!, readsNothing: undefined }, { ...his(25, 'ok thanks'), asksNothing: { by: BY, at: at(26) } }]
    Object.assign(into, { ackedAt: undefined, reactedAt: at(25), known: { through: 'tm-0000000c9e25', at: at(28), by: BY } })
    const m = mergeThreads(fileOf(from, into), FROM, INTO, BY, JOINED, {})
    expect([m.thread.state, summaryUnread(m.thread)]).toEqual(['answered', true])
    const verdict = settleVerdict(m.thread, m.file, { now: Date.parse('2026-12-28T09:00:00.000Z') } as Parameters<typeof settleVerdict>[2])
    expect(verdict).toEqual({ closes: false, why: 'unread' })
    // His Acknowledge from before holds no result that came after it: the node's done line may not close it.
    const acked = { ...m.thread, known: undefined, reactedAt: at(12), ackedAt: at(12), messages: m.thread.messages.filter((x) => x.id !== 'tm-0000000c9e25') } as OrgThread
    expect([ackHoldsResult(acked), saidMoreSinceAck(acked)]).toEqual([false, true])
  })

  it('a result a status line wrote is no routine word of the card it joins, which he acknowledged before', () => {
    for (const state of ['answered', 'working'] as const) {
      const from = opened(FROM, 'The wire has rust.', 30, false, { lineReplyAt: at(31) } as Partial<OrgThread>)
      expect(summaryUnread(from)).toBe(true)
      const t = merged(from, opened(INTO, 'The pears are pruned.', 10, true, { state }))
      expect([summaryUnread(t), shownToHim(t, undefined, Date.parse(JOINED))]).toEqual([true, true])
    }
  })

  it('under a decision that is the answer to his question, the result is a message of its own, read with his pick as the rest of that Request is', () => {
    setChoiceReads(true)
    setChoiceReadsRead(() => true)
    try {
      for (const read of [true, false]) {
        const into = card(INTO, 'Which wire do you want?', 10, read, { state: 'needs', needsAt: at(11), ask: 'Which wire?', options: [{ id: 'o1', label: 'Steel' }] })
        const m = stored(kept0f([], opened(FROM, words('MOVED', 1900), 20), into))
        const pick = { threadId: INTO, text: 'Steel', at: '2026-12-26T09:00:03.000Z', via: 'follow-up', id: 'tm-0000000c9e78', option: 'o1', choice: 'o1', chose: true }
        const filed = fileMessage(m.file, pick as unknown as Parameters<typeof fileMessage>[1]).file
        const picked = withRequests(m.file, filed, { node: 'garden', marks: FIRST_MARKS, at: pick.at }).file.threads.find((x) => x.id === INTO)!
        says(m.thread, [words('MOVED', 1900), 'read'])
        says(picked, [words('MOVED', 1900), 'acknowledged'])
      }
    } finally { setChoiceReads(false); setChoiceReadsRead(() => false) }
  })

  it('a decision asked after its answer never takes the result for its own words', () => {
    for (const read of [true, false]) {
      const into = card(INTO, 'Oak is dry and steel is on sale.', 10, read, { state: 'needs', needsAt: at(15), ask: 'Oak or steel?', options: [{ id: 'o1', label: 'Steel' }] })
      const t = stored(kept0f([], opened(FROM, words('MOVED', 1900), 20), into)).thread
      says(t, [words('MOVED', 1900), 'read'])
      expect(messagesOn(t, LATER).filter(([w, status]) => status === 'decide' && w.includes('MOVED'))).toEqual([])
    }
  })

  it('a result a merge brought asks him to read it till he answers the decision of that Request, which reads it', () => {
    setChoiceReads(true)
    setChoiceReadsRead(() => true)
    try {
      for (const read of [true, false]) {
        const into = opened(INTO, 'Which wire do you want?', 10, read, { state: 'needs', needsAt: at(11), ask: 'Which wire?', options: [{ id: 'o1', label: 'Steel' }] })
        const m = stored(kept0f([], opened(FROM, words('MOVED', 600), 20), into))
        says(m.thread, [words('MOVED', 600), 'read'])
        const pick = { threadId: INTO, text: 'Steel', at: '2026-12-26T09:00:03.000Z', via: 'follow-up', id: 'tm-0000000c9e77', option: 'o1', choice: 'o1', chose: true }
        const filed = fileMessage(m.file, pick as unknown as Parameters<typeof fileMessage>[1]).file
        const t = withRequests(m.file, filed, { node: 'garden', marks: FIRST_MARKS, at: pick.at }).file.threads.find((x) => x.id === INTO)!
        expect([t.state, t.options]).toEqual(['working', undefined])
        says(t, [words('MOVED', 600), 'acknowledged'])
      }
    } finally { setChoiceReads(false); setChoiceReadsRead(() => false) }
  })

  it('words that quote the note\'s own label keep what stands after it', () => {
    const quoted = `The gate is shut.\n\n**Earlier on this card:** ${words('OLDER', 900)}`
    const t = stored(kept0f([], opened(FROM, 'The leaves are raked.', 1, false, { opener: { text: quoted, at: at(0), from: 'node', by: BY } as OrgThread['opener'] }), opened(INTO, 'The pears are pruned.', 10))).thread
    expect(messagesOn(t, LATER).map(([w]) => w).join('\n')).toContain(words('OLDER', 900))
  })

  it('a decision that fills a whole summary stays as it is, and what is left open is one more message, to its last word', () => {
    const text = words('DECIDE', 15_950)
    const reply = `${text.slice(0, 1990)}\u2026`
    const into = opened(INTO, reply, 10, false, { state: 'needs', ask: 'Which wire?', replyWhole: text, replyKey: replyKeyOf(reply) } as Partial<OrgThread>)
    const t = leave(stored(kept0f([], opened(FROM, 'The wire has rust.', 20, true), into)).file, `The gate is open. ${'Ask the smith about the hinge. '.repeat(4)}Before Friday.`)
    expect(descriptionOf(t)).toBe(text)
    expect(messagesOn(t, LATER).filter(([w, status]) => status === 'read' && w.includes('Before Friday.'))).toHaveLength(1)
    expect(summaryUnread(t)).toBe(true)
  })

  it('what he had read stays read when a second card he had read joins an unread result', () => {
    const file = kept0f([INTO, 'th-0000000c9e07'], opened(FROM, 'The wire has rust.', 20), opened(INTO, 'The pears are pruned.', 10, true), opened('th-0000000c9e07', 'The shed is swept.', 4, true))
    const t = stored(stored(file).file, BY, 'th-0000000c9e07').thread
    says(t, ['The pears are pruned.', 'acknowledged'], ['The shed is swept.', 'acknowledged'], ['The wire has rust.', 'read'])
  })

  it('a newer result he had read by its own box goes under the kept one, never on top as new', () => {
    const t = merged(opened(FROM, 'The wire is tight.', 20, true, { ackedAt: undefined }), opened(INTO, 'The pears are pruned.', 10, true, { ackedAt: undefined }))
    expect(summaryUnread(t)).toBe(false)
  })

  it('his Acknowledge of the moving card is no new read mark to Organize', () => {
    const file = fileOf(card(FROM, 'The wire is tight.', 1, true), card(INTO, 'The pears are pruned.', 10))
    const bare = { ...file, threads: file.threads.map((t) => ({ ...t, messages: t.messages.map(({ readAt: _r, ...m }) => ({ ...m, replies: undefined })) })) } as unknown as ThreadsFile
    const after = mergeThreads(bare, FROM, INTO, 'human', JOINED, { carry: true }).file
    expect(readMarks(after).messages).toEqual(readMarks(bare).messages)
  })

  it('two merges in a row draw each answer once, and what he had read stays read', () => {
    const POSTS = 'The pears stay even on the wire, and every row was tied three times this week.'
    const WIRE = 'The wire is tight at each post.\n\nThe smith tied it twice, so it holds until the spring.'
    const GRAVEL = 'The path is dry now, and the gravel comes on Thursday with the same van.'
    const base = opened(INTO, POSTS, 10, true, { opener: { text: POSTS, at: at(9), from: 'node', by: BY } as OrgThread['opener'] })
    const file = fileOf(card(FROM, GRAVEL, 20), card('th-0000000c9e07', WIRE, 20), base)
    const one = mergeThreads(file, FROM, INTO, BY, JOINED, {}).file
    const two = mergeThreads(one, 'th-0000000c9e07', INTO, BY, JOINED, {})
    const w = leftWrite(two.thread, { id: 'th-0000000c9e07' }, 'The smith waits for a word.')!
    const t = updateThread(two.file, INTO, w.patch, BY, '2026-12-26T09:00:01.000Z').thread
    for (const x of [two.thread, t]) {
      const card = cardView(x, new Set(), { reply: true })
      const b = boxesOfCard(x as Parameters<typeof boxesOfCard>[0], card, new Set(), false, Date.parse(JOINED))
      const all = [...b.open, ...b.earlier].map((y) => [y.text, ...(y.messages ?? []).map((m) => m.answer?.text)].join('\n')).join('\n')
      const note = historyOf(x as Parameters<typeof historyOf>[0], card, exchangesOf(x)).map((h) => h.text).join('\n')
      for (const said of [POSTS, WIRE, GRAVEL]) expect(note).not.toContain(said)
      for (const said of [WIRE, GRAVEL]) expect(all).toContain(said)
      // A first post is no answer; both answers that came are unread, the post he acknowledged is not.
      expect(unreadReplies(x).filter((y) => y.answer).map((y) => y.answer!.text).sort()).toEqual([GRAVEL, WIRE])
    }
  })

  it('stays unread after more merges than the card remembers ids', () => {
    let t = merged(card(FROM, 'The wire is tight.', 1), kept0())
    for (let i = 0; i < 24; i++) t = merged(card(`th-0000000d${String(i).padStart(4, '0')}`, `Row ${i} is weeded.`, 2, true), t)
    expect(exchangesOf(t).filter((x) => x.answer && !x.known).map((x) => x.answer!.text)).toEqual(['The wire is tight.'])
  })

  it('a merge an older version made reads as it did', () => {
    const t = merged(card(FROM, 'The wire is tight.', 1), kept0())
    const { replyJoined: _r, ...older } = { ...t, messages: t.messages.map((m) => { const { mergedAt: _at, ...rest } = m; return rest }) }
    expect(hasThreadNews(older as unknown as OrgThread)).toBe(false)
  })
})
