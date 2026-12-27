/**
 * The agent's own word on a reply's kind (src/core/org/reply-said.ts,
 * thread-requests-replies.ts fileReplies, thread-requests-write.ts withRequests `said`), the pure
 * layer: a write that carries its card line's word files the words it wrote with that kind, marked
 * `said`; a write that carries none files exactly as before (C10); a guess never moves a said kind
 * between holding words and news; a decision is always the rule's; the places a line names are
 * applied (thread-requests-said-place.test.ts holds their scenarios); a step run twice comes out the same (C18); a file with said replies
 * reads the same through every normalize an older build shares (C17). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { normalizeRequestFields, requestsOf, TOLD, validReplies, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { withRequests, type NumberMarks } from '../../../src/core/org/thread-requests-write.js'
import { saidOfLine, saidOfLines, type SaidLine } from '../../../src/core/org/reply-said.js'
import { readCardTags } from '../../../src/lib/card-tag.js'

const NODE = 'node-garden'
const T = 'th-eeeeee000001'
const OTHER = 'th-eeeeee000002'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const msg = (id: string, min: number, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text, via: 'chat', ...extra })
const thread = (id: string, min: number, messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Bed ${id}`, state: 'working', messages, createdAt: at(min), updatedAt: at(min), ...extra,
} as OrgThread)
const put = (f: ThreadsFile, t: OrgThread): ThreadsFile => ({ ...f, threads: f.threads.some((x) => x.id === t.id) ? f.threads.map((x) => (x.id === t.id ? t : x)) : [...f.threads, t] })
const get = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!
const M: NumberMarks = { req: 1, thread: 1 }
function write(before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, min: number, said?: readonly SaidLine[] | null) {
  return withRequests(before, change(before), { node: NODE, marks: M, at: at(min), ...(said !== undefined ? { said } : {}) }).file
}
const withAnswer = (t: OrgThread, id: string, text: string, min: number, extra: Partial<NonNullable<ThreadMessage['answer']>> = {}): OrgThread =>
  ({ ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, answer: { text, at: at(min), ...extra } } : m)) })
/** His question, numbered #1 on a thread of its own, and another thread beside it. */
const asked = () => write(file([]), (f) => put(put(f, thread(T, 1, [msg('tm-f00001', 1, 'How deep do the tulip bulbs go?')])), thread(OTHER, 1, [msg('tm-f00002', 1, 'Is the mulch too thick?')])), 1)
const replies = (f: ThreadsFile, id = T) => requestsOf(get(f, id)).flatMap((r) => r.replies.map((x) => ({ req: r.no, name: x.name, kind: x.told ? 'told' : x.kind, said: x.said ?? false })))

/** Holding words over the 120 characters the guess reads as news. */
const LONG_HOLDING = 'Still on it: I measured beds 1 to 3 and the soil is heavy clay there, so I am checking whether 15 cm still holds for bulbs in clay before I say.'
const said = (kind: SaidLine['kind'] | 'told', extra: Partial<SaidLine> = {}, thread = T): SaidLine => ({ thread, ...(kind === 'told' ? TOLD : { kind }), ...extra })

describe('a line\'s word, built from the line', () => {
  it('each state says its kind; a merge alone says none', () => {
    const read = readCardTags([
      `<walnut-card thread="${T}" state="snoozed" needs="nothing" continues="#1"/>`,
      `<walnut-card thread="${OTHER}" state="done" needs="nothing" replaces="#2 A1"/>`,
    ].join('\n'), { said: true })
    expect(saidOfLines(read.cards)).toEqual([{ thread: T, ...TOLD, reqs: [1] }, { thread: OTHER, kind: 'answer', done: true, replaces: { req: 2, name: 'A1' } }])
    expect(saidOfLine({ thread: T, state: 'working', nothing: true })).toEqual({ thread: T, ...TOLD })
    expect(saidOfLine({ thread: T, state: 'working' })).toEqual({ thread: T, kind: 'update' })
    expect(saidOfLine({ thread: T, state: 'answered' })).toEqual({ thread: T, kind: 'answer' })
    expect(saidOfLine({ thread: T, state: 'needs', ask: 'Now?' })).toEqual({ thread: T, kind: 'ask' })
    expect(saidOfLine({ thread: T, merge: OTHER })).toBeNull()
  })

  it('a line that said update is news, read as working by everything else', () => {
    const read = readCardTags(`<walnut-card thread="${T}" state="update" continues="#1"/>`, { said: true })
    expect(read.cards).toEqual([{ thread: T, state: 'working', update: true, continues: [1] }])
    expect(saidOfLines(read.cards)).toEqual([{ thread: T, kind: 'update', reqs: [1] }])
  })
})

/** His reply's words above a line, read the way the turn's end reads them, and the line's word for the write (reply-card.ts saidLinesNow). */
const lineSaid = (state: string, more = '') => saidOfLines(readCardTags(`<walnut-card thread="${T}" state="${state}"${more}/>`, { said: true }).cards)
/** The line's part as the turn's end files it under his message: holding words for working and update alike (reply-part-answers.ts HOLDING). */
const part = (text: string) => (x: ThreadsFile) => put(x, withAnswer(get(x, T), 'tm-f00001', text, 5, { part: true, interim: true }))

describe('C1 and C2 as the layer sees them: the line, read, then the write it makes', () => {
  it('C1: 160 characters of holding words that say nothing for him are no card: #1 stays in progress, by the wip its slot keeps as by the word of its line', () => {
    const words = 'OK, I\'ll check the soil pH in beds 1 to 3 this afternoon with the new test kit, and once the readings are in I will tell you which beds need lime.'.padEnd(160, '.')
    expect(words.length).toBe(160)
    expect(replies(write(asked(), part(words), 5, lineSaid('wip', ' needs="nothing"')))).toEqual([{ req: 1, name: 'A1', kind: 'told', said: true }])
    expect(replies(write(asked(), part(words), 5))).toEqual([{ req: 1, name: 'A1', kind: 'told', said: false }])
  })

  it('C2: "Bed 3 planted." on a wip line is an update card; held by a wip line it only tells', () => {
    expect(replies(write(asked(), part('Bed 3 planted.'), 5, lineSaid('update')))).toEqual([{ req: 1, name: 'A1', kind: 'update', said: true }])
    expect(replies(write(asked(), part('Bed 3 planted.'), 5, lineSaid('wip')))).toEqual([{ req: 1, name: 'A1', kind: 'update', said: true }])
    expect(replies(write(asked(), part('Bed 3 planted.'), 5))).toEqual([{ req: 1, name: 'A1', kind: 'told', said: false }])
  })

  it('C2 by the summary: an update line\'s short summary is news, the thread\'s state still working', () => {
    const change = (x: ThreadsFile) => put(x, { ...get(x, T), state: 'working', reply: 'Bed 3 planted.', replyAt: at(5) } as OrgThread)
    const f = write(asked(), change, 5, lineSaid('update'))
    expect(replies(f)).toEqual([{ req: 1, name: 'A1', kind: 'update', said: true }])
    expect(get(f, T).state).toBe('working')
    // A write that says nothing of its words: his to read, however short.
    expect(replies(write(asked(), change, 5))).toEqual([{ req: 1, name: 'A1', kind: 'update', said: false }])
  })
})

describe('the kind a write files (C1 as the layer sees it)', () => {
  it('long words held as working only tell, marked said when the line said it', () => {
    const change = (x: ThreadsFile) => put(x, withAnswer(get(x, T), 'tm-f00001', LONG_HOLDING, 5, { part: true, interim: true }))
    expect(replies(write(asked(), change, 5, [said('told')]))).toEqual([{ req: 1, name: 'A1', kind: 'told', said: true }])
    expect(replies(write(asked(), change, 5))).toEqual([{ req: 1, name: 'A1', kind: 'told', said: false }])
  })

  it('a summary the line wrote takes its word: a done line\'s short summary is the result', () => {
    const change = (x: ThreadsFile) => put(x, { ...get(x, T), state: 'done', reply: 'Bed 3 planted.', replyAt: at(5) } as OrgThread)
    expect(replies(write(asked(), change, 5, [said('answer')]))).toEqual([{ req: 1, name: 'A1', kind: 'answer', said: true }])
    expect(replies(write(asked(), change, 5))).toEqual([{ req: 1, name: 'A1', kind: 'update', said: false }])
  })

  it('holding words a result line could not place (fate unsure) are his to read', () => {
    const change = (x: ThreadsFile) => put(x, withAnswer(get(x, T), 'tm-f00001', 'Maybe this was about the tulips.', 5, { part: true, interim: true }))
    expect(replies(write(asked(), change, 5, [said('answer')]))).toEqual([{ req: 1, name: 'A1', kind: 'update', said: false }])
  })

  it('a decision is always the rule\'s: an ask reply with its fields, never the line\'s other word', () => {
    const change = (x: ThreadsFile) => put(x, { ...get(x, T), state: 'needs', ask: 'Plant now or wait for rain?', askId: 'ak-0000000001', options: [{ label: 'Now' }, { label: 'Wait' }], reply: 'Plant now or wait?', needsAt: at(5) } as OrgThread)
    const f = write(asked(), change, 5, [said('answer')])
    const got = requestsOf(get(f, T))[0]!.replies
    expect(got.map((r) => [r.kind, r.said ?? false, r.ask])).toEqual([['ask', false, 'Plant now or wait for rain?']])
    expect(write(asked(), change, 5, [said('ask')])).toEqual(write(asked(), change, 5))
  })

  it('an older slot filed by this write keeps the rule\'s kind: the word is for the words the write put there', () => {
    // An answer written while the layer was off (no mark), filed at the next write, which only retitles.
    const base = asked()
    const old = put(base, withAnswer(get(base, T), 'tm-f00001', LONG_HOLDING, 3, { interim: true }))
    const f = write(old, (x) => put(x, { ...get(x, T), title: 'Tulip depth' }), 6, [said('told')])
    expect(replies(f)).toEqual([{ req: 1, name: 'A1', kind: 'update', said: false }])
  })

  it('a guess never moves a said kind between holding words and news; a result still raises it', () => {
    const one = write(asked(), (x) => put(x, withAnswer(get(x, T), 'tm-f00001', LONG_HOLDING, 5, { part: true, interim: true, sid: 'ses-garden' })), 5, [said('told')])
    // The same session's summary a minute later, by a write that carries no word (a thread_update op):
    // with the switch on the store hands such a write [] (threads-store.ts mutateThreads).
    const summary = (x: ThreadsFile) => put(x, { ...get(x, T), reply: `${LONG_HOLDING} Clay holds water.`, replyAt: at(6), reply_sid: 'ses-garden' } as OrgThread)
    expect(replies(write(one, summary, 6, []))).toEqual([{ req: 1, name: 'A1', kind: 'told', said: true }])
    const answered = (x: ThreadsFile) => put(x, { ...get(x, T), state: 'answered', reply: `${LONG_HOLDING} 15 cm, also in clay.`, replyAt: at(6), reply_sid: 'ses-garden' } as OrgThread)
    expect(replies(write(one, answered, 6, []))).toEqual([{ req: 1, name: 'A1', kind: 'answer', said: true }])
  })

  it('with the switch off a stored said mark is kept and ignored: the kind follows today\'s rule', () => {
    const one = write(asked(), (x) => put(x, withAnswer(get(x, T), 'tm-f00001', LONG_HOLDING, 5, { part: true, interim: true, sid: 'ses-garden' })), 5, [said('told')])
    const summary = (x: ThreadsFile) => put(x, { ...get(x, T), reply: `${LONG_HOLDING} Clay holds water.`, replyAt: at(6), reply_sid: 'ses-garden' } as OrgThread)
    // Off, the store hands the layer no word at all (null): today's guess raises the holding words to news.
    expect(replies(write(one, summary, 6, null))).toEqual([{ req: 1, name: 'A1', kind: 'update', said: true }])
  })
})

describe('a write with no word files as before (C10)', () => {
  const changes: Array<[string, (x: ThreadsFile) => ThreadsFile]> = [
    ['a part', (x) => put(x, withAnswer(get(x, T), 'tm-f00001', LONG_HOLDING, 5, { part: true, interim: true }))],
    ['a summary', (x) => put(x, { ...get(x, T), state: 'answered', reply: 'Fifteen centimetres, pointed end up.', replyAt: at(5) } as OrgThread)],
    ['a decision', (x) => put(x, { ...get(x, T), state: 'needs', ask: 'Plant now?', options: [{ label: 'Yes' }, { label: 'No' }] } as OrgThread)],
  ]
  it.each(changes)('%s: no said, said null, none for it, or said empty are the same file', (_, change) => {
    const plain = write(asked(), change, 5)
    expect(write(asked(), change, 5, null)).toEqual(plain)
    expect(write(asked(), change, 5, [])).toEqual(plain)
    expect(write(asked(), change, 5, [said('told', {}, OTHER)])).toEqual(plain)
  })
})

describe('places are applied (slice 3b; the full set: thread-requests-said-place.test.ts)', () => {
  it('a line that continues #1 and replaces its answer while #3 is his newest files under #1, folding A1', () => {
    let f = asked()
    f = write(f, (x) => put(x, withAnswer(get(x, T), 'tm-f00001', 'Fifteen centimetres.', 3)), 3)
    f = write(f, (x) => put(x, { ...get(x, T), messages: [...get(x, T).messages, msg('tm-f00003', 4, 'And the mulch on top?')] }), 4)
    const change = (x: ThreadsFile) => put(x, { ...get(x, T), state: 'answered', reply: 'Bulb depth checked again: 15 cm holds in clay too.', replyAt: at(8) } as OrgThread)
    const withWord = write(f, change, 8, [said('answer', { reqs: [1], replaces: { req: 1 } })])
    // Today's rule files the same words under #3 (#2 is the other thread's).
    expect(replies(write(f, change, 8)).at(-1)).toMatchObject({ req: 3, name: 'B1', kind: 'answer' })
    expect(replies(withWord).map((r) => [r.req, r.name])).toEqual([[1, 'A1'], [1, 'A2']])
    expect(requestsOf(get(withWord, T))[0]!.replies[1]).toMatchObject({ name: 'A2', kind: 'answer', said: true, replaces: 'A1' })
  })
})

describe('a step run twice (C18)', () => {
  it('the database may run the step again: the same read and the same word give the same file', () => {
    const before = asked()
    const next = put(before, withAnswer(get(before, T), 'tm-f00001', LONG_HOLDING, 5, { part: true, interim: true }))
    const o = { node: NODE, marks: M, at: at(5), said: [said('told')] }
    const a = withRequests(before, next, o)
    const b = withRequests(before, next, o)
    expect(b).toEqual(a)
    expect(replies(b.file)).toEqual([{ req: 1, name: 'A1', kind: 'told', said: true }])
  })
})

describe('a file with said replies, read by what an older build shares (C17)', () => {
  const reply: ThreadReply = { name: 'A1', at: at(5), filedAt: at(5), ...TOLD, text: LONG_HOLDING, from: 'answer', said: true, acted: { at: at(5), how: 'told' } }
  it('kept whole: the reply, its head and the request read the same', () => {
    expect(validReplies([reply])).toEqual([reply])
    const head = { ...msg('tm-f00001', 1, 'How deep?'), req: 1, round: 'A', replies: [reply] }
    expect(normalizeRequestFields(head)).toBe(head)
    const f = file([thread(T, 1, [head], { tno: 1 })])
    expect(requestsOf(get(f, T))[0]!.replies).toEqual([reply])
  })
  it('a said that is no `true` is taken off, the reply kept', () => {
    const { said: _s, ...rest } = reply
    expect(validReplies([{ ...reply, said: 'yes' }])).toEqual([rest])
  })
})
