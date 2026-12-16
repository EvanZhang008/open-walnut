/**
 * The Threads benchmark's counts, verdict and stored rows (src/core/org/thread-benchmark-rules.ts,
 * thread-benchmark-store.ts): pure, on made-up threads of a bakery's order desk.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { closeQuoteOf, updateThread, type OrgThread, type ThreadsFile, type ThreadClosed, type ThreadMessage } from '../../../src/core/org/threads-model.js'
import {
  CLOSE_CLASSES, DAY_MS, FAST_MERGE_MS, TOO_MANY_SHARE, VERDICT_MIN_MESSAGES, addCounts, closeClass, dayCounts, dayVerdict, messagesById, openNow, zeroCounts,
  type CloseClass,
} from '../../../src/core/org/thread-benchmark-rules.js'
import { asksToClose, quotedSentences } from '../../../src/core/org/thread-close-ask.js'
import { wordsKey } from '../../../src/core/org/thread-question.js'
import { DAYS_KEPT, benchView, normalizeBench, readOf, totalsOf, trimBench, withRows, type BenchRow } from '../../../src/core/org/thread-benchmark-store.js'
import { BACKFILL_DAYS, benchDates, emptyDay, nodeDates } from '../../../src/core/org/thread-benchmark.js'

const DAY = '2026-03-10'
const at = (hhmm: string, day = DAY) => `${day}T${hhmm}:00.000Z`
let seq = 0
const msg = (text: string, when: string, via: ThreadMessage['via'] = 'chat'): ThreadMessage => ({ id: `tm-${(++seq).toString(16).padStart(6, '0')}`, at: when, text, via })
const thread = (id: string, when: string, messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id: `th-${id.padStart(6, '0')}`, title: messages[0]?.text.slice(0, 30) ?? 'a title', state: 'answered', messages, createdAt: when, updatedAt: when, ...extra })
/** A merged thread's record: no messages, closed at the merge, pointing at where it went. */
const mergedRecord = (id: string, made: string, mergedAt: string, by: 'him' | 'node' = 'him', merger: 'agent' | 'human' = 'agent'): OrgThread =>
  thread(id, made, [], { closed: { how: 'dropped', at: mergedAt, by: merger, told: true }, mergedInto: { id: 'th-0000aa', title: 'Rye order', at: mergedAt, by: merger }, opened: { by, at: made } } as Partial<OrgThread>)

describe('the day\'s counts', () => {
  it('counts what his messages opened and what became of each thread', () => {
    const threads: OrgThread[] = [
      // Opened by his message, kept and titled, a second message of his joined it.
      thread('a1', at('09:00'), [msg('when does the rye order ship', at('09:00')), msg('and can it go by van', at('09:20'))], { titled: true }),
      // Opened by his message, kept, still untitled, one message.
      thread('a2', at('10:00'), [msg('the oven door sticks', at('10:00'))]),
      // Opened by his messages, merged away: one after 2 minutes, one after 3 hours.
      mergedRecord('b1', at('11:00'), at('11:02')),
      mergedRecord('b2', at('12:00'), at('15:00')),
      // Opened by the node: one kept, one merged.
      thread('c1', at('13:00'), [], { opener: { text: 'the flour delivery is late', at: at('13:00'), from: 'node', by: 'agent' } }),
      mergedRecord('c2', at('13:30'), at('13:31'), 'node'),
      // A message taken out of the thread it was filed on.
      thread('d1', at('14:00'), [msg('also the till is short', at('08:55'), 'split')], { splitOut: at('14:00') }),
      // The day before and the day after: neither is this day's.
      thread('e1', at('23:59', '2026-03-09'), [msg('yesterday\'s question', at('23:59', '2026-03-09'))]),
      thread('e2', at('00:00', '2026-03-11'), [msg('tomorrow\'s question', at('00:00', '2026-03-11'))]),
    ]
    const c = dayCounts(threads, DAY)
    // 09:00, 09:20, 10:00 and the split one said at 08:55.
    expect(c.messages).toBe(4)
    expect(c).toMatchObject({ opened: 4, merged: 2, mergedFast: 1, kept: 2, keptUntitled: 1, keptOneMessage: 1, nodeOpened: 2, nodeMerged: 1, splits: 1, hisMerges: 0, agentMerges: 3 })
    // Two merges: 2 minutes and 3 hours; the median of two is their mean.
    expect(c.mergeMsMedian).toBe(Math.round((2 * 60_000 + 3 * 3_600_000) / 2))
    expect(FAST_MERGE_MS).toBe(10 * 60_000)
  })

  it('leaves out an imported message, a thread moved to another node and a record with no opener on record', () => {
    const threads: OrgThread[] = [
      thread('f1', at('09:00'), [msg('an old note brought in', at('09:00'), 'import')]),
      thread('f2', at('09:10'), [msg('moved with its work', at('09:10'))], { closed: { how: 'dropped', at: at('09:30'), by: 'agent' }, movedTo: { task: 't-other', title: 'Other', at: at('09:30'), by: 'agent' } }),
      { ...mergedRecord('f3', at('09:40'), at('09:41')), opened: undefined } as OrgThread,
    ]
    const c = dayCounts(threads, DAY)
    expect(c.messages).toBe(0)
    // An import is no thread his message of the day opened; the moved one is counted where it lives now, the record with no opener nowhere.
    expect(c).toMatchObject({ opened: 0, merged: 0, kept: 0, nodeOpened: 0 })
    expect(Object.values(c.closed).reduce((a, b) => a + b, 0)).toBe(0)
  })

  it('counts a merge on the day it was made, by who made it: he in the list, or an agent', () => {
    const threads: OrgThread[] = [
      // Made two days before, merged by him today; made today, merged by an agent today; merged the day after.
      mergedRecord('m1', at('09:00', '2026-03-08'), at('10:00'), 'him', 'human'),
      mergedRecord('m2', at('09:00'), at('09:01')),
      mergedRecord('m3', at('23:00'), at('00:05', '2026-03-11')),
    ]
    expect(dayCounts(threads, DAY)).toMatchObject({ hisMerges: 1, agentMerges: 1, opened: 2, merged: 2 })
    expect(dayCounts(threads, '2026-03-11')).toMatchObject({ hisMerges: 0, agentMerges: 1, opened: 0 })
  })

  it('counts the messages whose words may read upset by his own words, never by the ask a card answer quotes', () => {
    const threads: OrgThread[] = [
      thread('g1', at('09:00'), [
        msg('why did you open three cards for one thing???', at('09:00')),
        msg('thanks, that works', at('09:05')),
        // The quoted ask is the agent's: "again" in it is no word of his.
        msg('Answer to "Run the import again?": yes', at('09:10')),
      ], { titled: true }),
    ]
    expect(dayCounts(threads, DAY).upsetWords).toBe(1)
  })
})

/** Where `words` are in a message of his, as a node's close keeps it (ThreadClosed.quoted). */
const span = (m: ThreadMessage, words: string): NonNullable<ThreadClosed['quoted']> => {
  const from = wordsKey(m.text).indexOf(wordsKey(words))
  return { message: m.id, from, to: from + wordsKey(words).length }
}

describe('who closed a thread', () => {
  const asks = msg('that order shipped, close this one', at('09:30'))
  const reacts = msg('looks good, thanks', at('09:30'))
  const closed = (c: Partial<ThreadClosed>, extra: Partial<OrgThread> = {}, last: ThreadMessage = asks): OrgThread =>
    thread('h1', at('09:00'), [msg('when does the rye order ship', at('09:00')), last], { closed: { how: 'acked', at: at('10:00'), by: 'agent', ...c }, ...extra })
  const cases: Record<CloseClass, OrgThread> = {
    himself: closed({ by: 'human' }),
    asked: closed({ by: 'agent', onHisWord: true, quoted: span(asks, 'close this one') }),
    his_word: closed({ by: 'task:t-1', onHisWord: true }),
    walnut: closed({ by: 'agent', settled: 'chat' }),
    node: closed({ by: 'agent', why: 'the order shipped' }),
    reacted: closed({ by: 'human', reacted: true }),
  }

  // One case per class: a class added to CLOSE_CLASSES without a case here fails.
  it.each(CLOSE_CLASSES.map((k) => [k]))('reads a %s close', (k) => {
    expect(cases[k], `no case for the close class ${k}`).toBeDefined()
    expect(closeClass(cases[k])).toBe(k)
    expect(dayCounts([cases[k]], DAY).closed).toEqual({ ...Object.fromEntries(CLOSE_CLASSES.map((x) => [x, 0])), [k]: 1 })
  })

  it('calls a close that quotes a plain reaction of his no request: an agent closed it on his word', () => {
    // "looks good, thanks" quoted by the agent: he reacted, he did not ask for the close.
    expect(closeClass(closed({ by: 'agent', onHisWord: true, quoted: span(reacts, 'looks good, thanks') }, {}, reacts))).toBe('his_word')
    // The quoted message is no longer on the node's threads, or the quote is not where it was: on his word, never guessed a request.
    expect(closeClass(closed({ by: 'agent', onHisWord: true, quoted: { message: 'tm-00dead', from: 0, to: 5 } }))).toBe('his_word')
    expect(closeClass(closed({ by: 'agent', onHisWord: true, quoted: { message: asks.id, from: 20, to: 900 } }))).toBe('his_word')
    // A shape this build does not write (a bare message id): the same.
    expect(closeClass(closed({ by: 'agent', onHisWord: true, quoted: asks.id as never }))).toBe('his_word')
    // His own close in the list stays his, whatever the thread says.
    expect(closeClass(closed({ by: 'human', quoted: span(asks, 'close this one') }))).toBe('himself')
  })

  it('reads the sentences the quote is in, never the rest of the message', () => {
    const cls = (text: string, words: string) => { const m = msg(text, at('09:30')); return closeClass(closed({ by: 'agent', onHisWord: true, quoted: span(m, words) }, {}, m)) }
    // A thanks, then new work with a verb the rule knows: the thanks was quoted.
    expect(cls('looks good, thanks. Next, remove the debug flag', 'looks good, thanks')).toBe('his_word')
    // The agent quoted the half of the sentence before the request: the sentence asks.
    expect(cls('that order shipped, close this one', 'that order shipped')).toBe('asked')
    // The question mark after the quote is read with it.
    expect(cls('ok. is the rye order done?', 'is the rye order done')).toBe('his_word')
    expect(cls('ok. the rye order is done. what about the buns?', 'the rye order is done')).toBe('asked')
    // A card answer: the ask the agent wrote is none of his words.
    expect(cls('Answer to "Shall I mark this done": no', 'no')).toBe('his_word')
    expect(cls('Answer to "Keep the rye order open": no, close it', 'no, close it')).toBe('asked')
    expect(quotedSentences('one. two three. four', 5, 8)).toBe('two three.')
    expect(quotedSentences('one two', 4, 9)).toBeUndefined()
  })

  it('counts one message of his that closes three threads as three closes he asked for', () => {
    // Three notices the agent opened; he answers all three in one message, filed on a thread of its own.
    const notice = (id: string, title: string, i: number): OrgThread =>
      thread(id, at(`09:0${i}`), [], { title, state: 'working', opener: { text: `The ${title.toLowerCase()} is late.`, at: at(`09:0${i}`), from: 'node', by: 'agent' } })
    const said = msg('drop those three delivery notices, no longer needed', at('09:30'))
    let file: ThreadsFile = { version: 1, taskId: 'lead-1', threads: [notice('n1', 'Flour delivery', 0), notice('n2', 'Yeast delivery', 1), notice('n3', 'Sugar delivery', 2), thread('z9', at('09:30'), [said])] }
    const ids = file.threads.slice(0, 3).map((t) => t.id)
    for (const [i, id] of ids.entries()) file = updateThread(file, id, { close: 'dropped', user_words: 'drop those three delivery notices' }, 'agent', at(`09:4${i}`)).file
    const notices = file.threads.filter((t) => ids.includes(t.id))
    // Each close keeps where his words are, in the one message on another thread; none of his words.
    for (const t of notices) expect(t.closed).toMatchObject({ onHisWord: true, quoted: { message: said.id, from: 0 } })
    expect(JSON.stringify(notices.map((t) => t.closed))).not.toContain('delivery notices')
    expect(closeQuoteOf(file, notices[0], 'words he never said')).toBeNull()
    // On its own thread the message is not found; over the node's threads it is.
    expect(closeClass(notices[1])).toBe('his_word')
    expect(closeClass(notices[1], messagesById(file.threads))).toBe('asked')
    expect(dayCounts(file.threads, DAY).closed).toMatchObject({ asked: 3, his_word: 0, node: 0 })
  })

  it('reads a request to close in his words, English and Chinese, and none in a thanks, a question, a negation or work he asks for', () => {
    for (const yes of [
      'close this thread', 'that one is done', 'we are finished here', 'archive it', 'please clean this up', 'clean them up', 'drop it', 'no longer needed',
      'never mind', 'you can delete that', 'mark it resolved', 'ok, close', 'can you close this one?', 'we\'re good here', 'done',
      '\u8fd9\u4e2a\u5173\u6389\u5427', // zhe ge guan diao ba (close this one)
      '\u53ef\u4ee5\u5173', // ke yi guan (you can close)
      '\u5df2\u7ecf\u5b8c\u6210\u4e86', // yi jing wan cheng le (already finished)
      '\u4e0d\u7528\u4e86', // bu yong le (not needed any more)
      '\u628a\u8fd9\u4e9b\u6e05\u7406\u6389', // ba zhe xie qing li diao (clean these up)
      '\u8fd9\u4e2a\u53ef\u4ee5\u4e86', // zhe ge ke yi le (this one is fine now)
      '\u5e2e\u6211\u5173\u6389\u597d\u5417', // bang wo guan diao hao ma (close it for me, will you)
    ]) expect(asksToClose(yes), yes).toBe(true)
    for (const no of [
      'looks good, thanks', 'ok', 'why is the oven still cold', 'the door will not shut', 'what about the rye order',
      // The review's list (2026-12-17): work he asks for, questions, negations.
      'looks good, thanks. Next, remove the debug flag', 'is it done?', 'is it all done', 'how close are we', 'so close to done', 'close enough', 'not done yet, don\'t close it',
      'what have you done', 'delete the old price list', 'no need to close it', 'we need to close the gap with the supplier',
      '\u5b8c\u6210\u4e86\u5417', // wan cheng le ma (is it finished?)
      '\u5220\u9664\u90a3\u4e2a\u5b57\u6bb5', // shan chu na ge zi duan (delete that field)
      '\u4e0d\u9700\u8981\u6539 UI', // bu xu yao gai UI (no need to change the UI)
      '\u6e05\u7406\u4e00\u4e0b', // qing li yi xia (tidy up a bit: no object)
      '\u8fd8\u6ca1\u5b8c\u6210', // hai mei wan cheng (not finished yet)
      '\u4e0d\u7528\u5173\u6389', // bu yong guan diao (no need to close it)
      '\u5173\u4e8e\u8fd9\u4e2a\u8ba2\u5355', // guan yu zhe ge ding dan (about this order)
      '\u8c22\u8c22', // xie xie (thanks)
    ]) expect(asksToClose(no), no).toBe(false)
  })

  // The class guard: every field a close can carry is either read by closeClass or named here as no closer.
  // A field added to ThreadClosed fails this until someone says which close class it means.
  it('knows every field of a stored close', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/core/org/threads-model.ts'), 'utf8')
    const body = /export interface ThreadClosed \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? ''
    const fields = [...body.matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]).sort()
    const KNOWN: Record<string, string> = {
      reacted: 'class reacted', by: 'himself when human', quoted: 'asked or his_word by the quoted message', onHisWord: 'his_word', settled: 'walnut, with by agent',
      how: 'acked or dropped: no closer', at: 'when: the day it counts on', told: 'the node was told: no closer', why: 'a node\'s own close: node',
      pressedBy: 'who pressed the Organize key: no closer (that close is by agent, settled organize: walnut)',
    }
    expect(fields.length).toBeGreaterThan(5)
    expect(fields).toEqual(Object.keys(KNOWN).sort())
    const rules = fs.readFileSync(path.join(process.cwd(), 'src/core/org/thread-benchmark-rules.ts'), 'utf8')
    for (const f of ['reacted', 'by', 'quoted', 'onHisWord', 'settled']) expect(rules, `closeClass reads closed.${f}`).toMatch(new RegExp(`c\\.${f}\\b`))
  })

  it('calls an open, a moved and a merged thread no close', () => {
    expect(closeClass(thread('i1', at('09:00'), []))).toBeNull()
    expect(closeClass(closed({ by: 'human' }, { movedTo: { task: 't-2', title: 'Two', at: at('10:00'), by: 'agent' } }))).toBeNull()
    expect(closeClass(mergedRecord('i2', at('09:00'), at('09:01')))).toBeNull()
  })

  it('counts a close on the day it was closed, not the day the thread was made', () => {
    const t = thread('j1', at('09:00', '2026-03-08'), [msg('an older ask', at('09:00', '2026-03-08'))], { closed: { how: 'acked', at: at('10:00'), by: 'human' } })
    expect(dayCounts([t], DAY).closed.himself).toBe(1)
    expect(dayCounts([t], '2026-03-08').closed.himself).toBe(0)
  })
})

describe('the open threads now', () => {
  it('counts the open ones, the ones still untitled or with one message of his, and the old ones not yet answered', () => {
    const now = Date.parse(at('12:00'))
    const threads: OrgThread[] = [
      thread('k1', at('11:00'), [msg('one', at('11:00'))], { state: 'needs', titled: true }),
      thread('k2', at('11:10'), [msg('two', at('11:10'))], { state: 'new' }),
      thread('k3', at('09:00', '2026-03-08'), [msg('three', at('09:00', '2026-03-08')), msg('three b', at('09:00', '2026-03-09'))], { state: 'working', titled: true }),
      thread('k4', at('11:20'), [msg('closed', at('11:20'))], { closed: { how: 'acked', at: at('11:30'), by: 'human' } }),
      mergedRecord('k5', at('11:40'), at('11:41')),
    ]
    expect(openNow(threads, now)).toEqual({ total: 3, needs: 1, answered: 0, untitled: 1, oneMessage: 2, old: 1 })
  })
})

describe('the verdict of a day', () => {
  const c = (over: Partial<ReturnType<typeof zeroCounts>>) => ({ ...zeroCounts(), ...over })
  it('is quiet under the minimum of his messages', () => {
    expect(dayVerdict(c({ messages: VERDICT_MIN_MESSAGES - 1, opened: 2, merged: 2 }))).toBe('quiet')
  })
  it('says too many when a large share of what his messages opened was merged away', () => {
    // The count that started this: 77 messages opened 48 threads, 37 were merged into another.
    expect(dayVerdict(c({ messages: 77, opened: 48, merged: 37, kept: 11 }))).toBe('too_many')
    expect(37 / 48).toBeGreaterThan(TOO_MANY_SHARE)
  })
  it('counts a kept thread of the day the model read as a repeat with the merged ones', () => {
    const counts = c({ messages: 10, opened: 6, merged: 1, kept: 5 })
    expect(dayVerdict(counts)).toBe('reasonable')
    expect(dayVerdict(counts, { threads: 5, same: 2, sameNew: 2, several: 0 })).toBe('too_many')
  })
  it('never counts a repeat among older threads against what the day opened', () => {
    // Six messages on four older threads and one new one; the model calls two older pairs the same matter.
    const counts = c({ messages: 6, opened: 1, kept: 1 })
    expect(dayVerdict(counts, { threads: 5, same: 2, sameNew: 0, several: 0 })).toBe('reasonable')
    // The repeats of the day are never more than the threads of the day still there.
    expect(dayVerdict(c({ messages: 9, opened: 5, merged: 1, kept: 0 }), { threads: 4, same: 3, sameNew: 3, several: 0 })).toBe('reasonable')
  })
  it('says too few when threads hold several matters or messages had to be split out', () => {
    expect(dayVerdict(c({ messages: 12, opened: 3, kept: 3 }), { threads: 3, same: 0, sameNew: 0, several: 2 })).toBe('too_few')
    expect(dayVerdict(c({ messages: 12, opened: 3, kept: 3, splits: 3 }))).toBe('too_few')
    // One thread of several in a long list is no pattern.
    expect(dayVerdict(c({ messages: 30, opened: 12, kept: 12 }), { threads: 12, same: 0, sameNew: 0, several: 1 })).toBe('reasonable')
  })
  it('says mixed when both hold, reasonable when neither', () => {
    expect(dayVerdict(c({ messages: 20, opened: 6, merged: 4, kept: 2, splits: 2 }))).toBe('mixed')
    expect(dayVerdict(c({ messages: 20, opened: 6, merged: 1, kept: 5 }))).toBe('reasonable')
  })
})

describe('the stored rows', () => {
  const row = (over: Partial<BenchRow> = {}): BenchRow => ({ at: at('12:00'), counts: { ...zeroCounts(), messages: 5, opened: 4, merged: 3, kept: 1, mergeMsMedian: 60_000 }, verdict: 'too_many', ...over })
  const now = Date.parse(at('12:00'))

  it('reads a stored file back as written, and anything malformed as empty', () => {
    const file = withRows(normalizeBench(null), [{ date: DAY, taskId: 't-1', row: row({ read: { at: at('12:00'), sig: 'abc', threads: 3, same: 1, sameNew: 1, several: 0, upsetRead: 1, upset: 1, upsetThreads: 1, notes: ['th-1: same matter as th-2'] }, complaints: 2, final: true }) }], now)
    expect(normalizeBench(JSON.parse(JSON.stringify(file)))).toEqual(file)
    expect(normalizeBench('nonsense')).toEqual({ version: 1, days: {} })
    expect(normalizeBench({ days: { 'not-a-day': { 't-1': row() }, [DAY]: { 't-1': { at: 5 }, 't-2': row() } } }).days).toEqual({ [DAY]: { 't-2': row() } })
  })

  it('keeps a number an older or newer file lacks as zero, and a verdict it does not know as the one the counts give', () => {
    const read = normalizeBench({ days: { [DAY]: { 't-1': { at: at('12:00'), counts: { messages: 9, opened: 6, merged: 5 }, verdict: 'a-later-word' } } } }).days[DAY]['t-1']
    expect(read.counts).toMatchObject({ messages: 9, opened: 6, merged: 5, kept: 0, splits: 0 })
    expect(read.counts.closed).toEqual(Object.fromEntries(CLOSE_CLASSES.map((k) => [k, 0])))
    expect(read.verdict).toBe('too_many')
  })

  it('drops the days past what it keeps', () => {
    const old = new Date(now - DAYS_KEPT * DAY_MS).toISOString().slice(0, 10)
    const edge = new Date(now - (DAYS_KEPT - 1) * DAY_MS).toISOString().slice(0, 10)
    const file = trimBench({ version: 1, days: { [old]: { 't-1': row() }, [edge]: { 't-1': row() }, [DAY]: { 't-1': row() } } }, now)
    expect(Object.keys(file.days).sort()).toEqual([edge, DAY].sort())
  })

  it('sums a span per day and overall, one node or all, newest day first', () => {
    const before = '2026-03-09'
    const file = withRows(normalizeBench(null), [
      { date: DAY, taskId: 't-1', row: row() },
      { date: DAY, taskId: 't-2', row: row({ counts: { ...zeroCounts(), messages: 2, opened: 1, kept: 1 }, verdict: 'quiet', complaints: 1 }) },
      { date: before, taskId: 't-1', row: row({ read: { at: at('12:00'), sig: 's', threads: 4, same: 2, sameNew: 1, several: 1, upsetRead: 3, upset: 3, upsetThreads: 2, notes: [] } }) },
    ], now)
    const all = benchView(file, { days: 7 }, now)
    expect(all.days.map((d) => d.date)).toEqual([DAY, before])
    expect(all.days[0].totals.counts).toMatchObject({ messages: 7, opened: 5, merged: 3, kept: 2 })
    expect(all.totals.counts).toMatchObject({ messages: 12, opened: 9, merged: 6 })
    expect(all.totals.read).toEqual({ threads: 4, same: 2, sameNew: 1, several: 1, upsetRead: 3, upset: 3, upsetThreads: 2 })
    expect(all.totals.complaints).toBe(1)
    expect(all.totals.verdict).toBe('too_many')
    const one = benchView(file, { days: 7, task: 't-2' }, now)
    expect(one.days.map((d) => Object.keys(d.nodes))).toEqual([['t-2']])
    expect(one.totals.verdict).toBe('quiet')
    // Only today with days: 1.
    expect(benchView(file, { days: 1 }, now).days.map((d) => d.date)).toEqual([DAY])
    expect(totalsOf([]).verdict).toBe('quiet')
  })

  it('keeps the row counted later when two writes meet, and leaves a failed read out of the verdict and the totals', () => {
    const early = row({ at: at('10:00') })
    const late = row({ at: at('11:00'), read: { at: at('11:00'), sig: 's', threads: 2, same: 1, sameNew: 1, several: 0, upsetRead: 0, upset: 0, upsetThreads: 0, notes: [] } })
    // A run-now wrote the later count; the clock's pass, begun before it, writes its older one after: the later stays.
    let file = withRows(normalizeBench(null), [{ date: DAY, taskId: 't-1', row: late }], now)
    file = withRows(file, [{ date: DAY, taskId: 't-1', row: early }], now)
    expect(file.days[DAY]['t-1']).toEqual(late)
    // A newer count replaces it.
    const newer = row({ at: at('11:30') })
    expect(withRows(file, [{ date: DAY, taskId: 't-1', row: newer }], now).days[DAY]['t-1']).toEqual(newer)
    // An answer nothing could be read from is kept (same input: no second call) and counts for nothing.
    const failed = row({ counts: { ...zeroCounts(), messages: 10, opened: 6, merged: 1, kept: 5 }, verdict: 'reasonable', read: { at: at('12:00'), sig: 'x', threads: 0, same: 0, sameNew: 0, several: 0, upsetRead: 0, upset: 0, upsetThreads: 0, notes: [], failed: true } })
    const back = normalizeBench({ days: { [DAY]: { 't-1': failed } } }).days[DAY]['t-1']
    expect(back.read?.failed).toBe(true)
    expect(totalsOf([back]).read.threads).toBe(0)
    expect(totalsOf([back]).verdict).toBe('reasonable')
    // A read of other threads than the day holds now (no new answer came): kept to be seen, and counts for nothing either.
    const stale = row({ counts: { ...zeroCounts(), messages: 10, opened: 6, merged: 1, kept: 5 }, verdict: 'reasonable', read: { at: at('12:00'), sig: 'y', threads: 5, same: 3, sameNew: 3, several: 0, upsetRead: 0, upset: 0, upsetThreads: 0, notes: [], stale: true } })
    const kept = normalizeBench({ days: { [DAY]: { 't-1': stale } } }).days[DAY]['t-1']
    expect(kept.read).toMatchObject({ stale: true, same: 3 })
    expect(readOf(kept)).toBeUndefined()
    expect(totalsOf([kept])).toMatchObject({ verdict: 'reasonable', read: { threads: 0, same: 0 } })
  })

  it('adds counts class by class', () => {
    const a = { ...zeroCounts(), messages: 1, closed: { ...zeroCounts().closed, himself: 2, asked: 1 }, mergeMsMedian: 5 }
    const b = { ...zeroCounts(), messages: 2, closed: { ...zeroCounts().closed, asked: 3 } }
    const sum = addCounts(a, b)
    expect(sum.messages).toBe(3)
    expect(sum.closed).toMatchObject({ himself: 2, asked: 4, node: 0 })
    expect(addCounts({ ...zeroCounts(), hisMerges: 1, agentMerges: 2, upsetWords: 3 }, { ...zeroCounts(), hisMerges: 4, agentMerges: 5, upsetWords: 6 })).toMatchObject({ hisMerges: 5, agentMerges: 7, upsetWords: 9 })
    expect(sum.mergeMsMedian).toBe(5)
    expect(addCounts(zeroCounts(), zeroCounts()).mergeMsMedian).toBeUndefined()
  })
})

describe('the days a node is counted for', () => {
  const now = Date.parse(at('12:00'))
  const day = (back: number) => new Date(now - back * DAY_MS).toISOString().slice(0, 10)
  const row = (final: boolean): BenchRow => ({ at: at('12:00'), counts: { ...zeroCounts(), messages: 4 }, verdict: 'reasonable', ...(final ? { final: true } : {}) })
  const file = (rows: Record<string, boolean>) => normalizeBench({ days: Object.fromEntries(Object.entries(rows).map(([d, final]) => [d, { 't-1': row(final) }])) })

  it('is today and yesterday for a node counted every day, and the days before too on its first count', () => {
    expect(nodeDates(file({ [day(0)]: false, [day(1)]: false, [day(2)]: true }), 't-1', now)).toEqual(benchDates(now, 2))
    expect(nodeDates(file({ [day(0)]: false, [day(1)]: true }), 't-1', now)).toEqual([day(0), day(1)])
    expect(nodeDates(file({}), 't-1', now)).toEqual(benchDates(now, 2 + BACKFILL_DAYS))
    // Another node's rows are none of this one's.
    expect(nodeDates(file({ [day(0)]: false }), 't-2', now)).toHaveLength(2 + BACKFILL_DAYS)
  })

  it('goes back over the days a server that was off missed, and to a day left open', () => {
    // Counted four days ago (not final yet), then nothing: that day and the three after it.
    expect(nodeDates(file({ [day(5)]: true, [day(4)]: false }), 't-1', now)).toEqual(benchDates(now, 5))
    // The newest final row is three days old: the days after it.
    expect(nodeDates(file({ [day(3)]: true }), 't-1', now)).toEqual([day(0), day(1), day(2)])
    // Never further than the first count goes.
    expect(nodeDates(file({ [day(40)]: true }), 't-1', now)).toHaveLength(2 + BACKFILL_DAYS)
  })

  it('writes a row for a day that holds only merges', () => {
    expect(emptyDay(zeroCounts())).toBe(true)
    expect(emptyDay({ ...zeroCounts(), agentMerges: 1 })).toBe(false)
    expect(emptyDay({ ...zeroCounts(), hisMerges: 1 })).toBe(false)
    expect(emptyDay({ ...zeroCounts(), closed: { ...zeroCounts().closed, asked: 1 } })).toBe(false)
  })
})
