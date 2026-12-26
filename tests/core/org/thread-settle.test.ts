/**
 * The settled rule (src/core/org/thread-settle.ts): a thread closes
 * by itself only when nothing on it is unanswered or running, it holds no decision of his, he reacted to
 * every answer on it (never merely wrote about something else), and it is his own request. Each condition
 * on its own keeps it open, then the positive case, the close it writes and the node's own close it lets through.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { numbered, readUpTo } from '../../helpers/numbered-threads.js'
import { emptyThreads, fileMessage, mergeThreads, updateThread, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { patchForLine } from '../../../src/core/sessions/status-threads.js'
import { setBranchKeepsParent } from '../../../src/core/org/thread-layers-switch.js'
import { drawDoneGroup } from '../../../src/core/org/thread-done-kind.js'
import { beforeHisOpenWord, closeSettles, doneDayFile, reopenSettled, settleFile, settleVerdict, settledByWalnut, settledThread } from '../../../src/core/org/thread-settle.js'
import { newestAnswerAt, touchedSince } from '../../../src/core/org/thread-settle-run.js'
import { exchangesOf, shownToHim } from '../../../src/core/org/thread-view.js'
import { hisWordOpen } from '../../../src/core/org/thread-ended.js'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js'

const TASK = 'garden-lead'
const T0 = Date.parse('2026-11-30T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 120 * 60_000
const SID = 'sess-garden-1'

/**
 * He asks about the compost in the chat, gets the chat reply a minute later, then asks about the fence.
 * `reacted`: the node's seen mark on his words about the compost, at minute 11 (default: he reacted).
 */
function asked(over: { answer?: Record<string, unknown>; thread?: Partial<OrgThread>; message?: Record<string, unknown>; next?: Record<string, unknown> | null; reacted?: false } = {}): { file: ThreadsFile; id: string; next?: string } {
  const one = fileMessage(emptyThreads(TASK), { text: 'How long does compost take to be ready?', via: 'chat', sid: SID, at: at(0), newThreadId: 'th-aaaa01' })
  const answered: OrgThread = {
    ...one.thread, state: 'answered', reply: 'Compost is ready in about three months.', replyAt: at(1.2), lineReplyAt: at(1.2), reply_by: `task:${TASK}`,
    latest: 'Compost: ready in about three months.',
    messages: [{ ...one.thread.messages[0], ...(over.message ?? {}), answer: { text: 'About three months in warm weather.', at: at(1), sid: SID, ...(over.answer ?? {}) } }],
    ...(over.thread ?? {}),
  }
  let file: ThreadsFile = { ...one.file, threads: [answered] }
  if (over.next !== null && over.reacted !== false) {
    const [q] = answered.messages
    answered.messages = [{ ...q, readAt: at(10) }]
    answered.known ??= { through: q.id, by: 'agent', at: at(11) }
  }
  if (over.next === null) return { file: numbered(file, at(12)), id: answered.id }
  const next = fileMessage(file, { text: 'Is the fence paint dry yet?', via: 'chat', sid: SID, at: at(10), newThreadId: 'th-bbbb02', ...(over.next ?? {}) })
  file = next.file
  return { file: numbered(file, at(12), over.reacted === false ? {} : { [answered.id]: at(11) }), id: answered.id, next: next.thread.id }
}

const verdict = (f: { file: ThreadsFile; id: string }, opts: Parameters<typeof settleVerdict>[2] = { now: NOW }) =>
  settleVerdict(f.file.threads.find((t) => t.id === f.id)!, f.file, opts)
const stays = (f: { file: ThreadsFile; id: string }, opts?: Parameters<typeof settleVerdict>[2]) => {
  const v = verdict(f, opts)
  return v.closes ? 'closes' : v.why
}

afterEach(() => { setBranchKeepsParent(false); drawDoneGroup(false) })

describe('a thread with nothing left for him closes', () => {
  it('closes when he reacted to its answer', () => {
    const f = asked()
    const v = verdict(f)
    expect(v).toEqual({ closes: true, seenAt: at(11) })
    const r = settleFile(f.file, { now: NOW, except: new Set([f.next!]) })
    expect(r.closed).toEqual([f.id])
    const t = r.file.threads.find((x) => x.id === f.id)!
    expect(t.closed).toEqual({ how: 'acked', at: new Date(NOW).toISOString(), by: 'agent', settled: 'chat' })
    expect(t.known).toMatchObject({ through: t.messages[0].id, by: 'agent' })
    expect(exchangesOf(t).every((x) => x.known)).toBe(true)
    expect(shownToHim(t, new Set(), NOW)).toBe(false)
    // A thread that took a message in the turn just ended is left alone.
    expect(r.file.threads.find((x) => x.id === f.next)!.closed).toBeUndefined()
  })

  it('threads_branch_keeps_parent on: a matter card with an open sub-card under it stays while that work runs; a closed or merged sub-card does not hold it; off, it closes as on main (r27)', () => {
    const f = asked()
    const hung = (extra: Partial<OrgThread>) => ({ ...f, file: { ...f.file, threads: f.file.threads.map((t) => (t.id === f.next ? { ...t, branchOf: { id: f.id, by: `task:${TASK}`, at: at(11), via: 'said' as const }, ...extra } : t)) } })
    expect(stays(hung({}))).toBe('closes')
    setBranchKeepsParent(true)
    expect(stays(hung({}))).toBe('running')
    expect(stays(hung({ closed: { how: 'acked', at: at(12), by: 'human' } }))).toBe('closes')
    expect(stays(hung({ mergedInto: { id: 'th-cccc03', title: 'Fence', at: at(12), by: 'human' } }))).toBe('closes')
    // A closed sub-card with an open one under it: that work is below the matter card all the same.
    const closed = hung({ closed: { how: 'acked', at: at(12), by: 'human' } })
    const low = { ...closed.file.threads.find((t) => t.id === f.next)!, id: 'th-cccc04', title: 'Gate', closed: undefined, branchOf: { id: f.next, by: `task:${TASK}`, at: at(12), via: 'said' as const } }
    expect(stays({ ...closed, file: { ...closed.file, threads: [...closed.file.threads, low] } })).toBe('running')
  })

  it('a settle pass reads the tree once, however many parents it asks of', () => {
    setBranchKeepsParent(true)
    const f = asked()
    const base = f.file.threads.find((t) => t.id === f.id)!
    const ids = (i: number) => `th-0000000${(i + 256).toString(16).padStart(5, '0')}`
    const reads = (parents: number): number => {
      let n = 0
      const threads = Array.from({ length: parents }, (_, i) => [{ ...base, id: ids(i * 2) }, { ...base, id: ids(i * 2 + 1), state: 'working', branchOf: { id: ids(i * 2), by: 'human', at: at(11), via: 'moved' } }] as OrgThread[]).flat()
        .map((t) => new Proxy(t, { get(target, key, receiver) { if (key === 'branchOf') n++; return Reflect.get(target, key, receiver) } }))
      settleFile({ ...f.file, threads }, { now: NOW })
      return n
    }
    // Eight times the threads, eight times the links read; one read of the list for each parent would be sixty-four.
    expect(reads(160) / reads(20)).toBeLessThan(10)
  })

  it('threads_branch_keeps_parent on: the day clock never closes a done card with an open sub-card under it (review r27 M1)', () => {
    const f = asked()
    const file = { ...f.file, threads: f.file.threads.map((t) => (t.id === f.id ? { ...t, doneAt: at(2) } : t.id === f.next ? { ...t, branchOf: { id: f.id, by: `task:${TASK}`, at: at(11), via: 'said' as const } } : t)) }
    drawDoneGroup(false)
    const day = { now: T0 + 30 * 3600_000 }
    expect(doneDayFile(file, day).closed).toContain(f.id)
    setBranchKeepsParent(true)
    expect(doneDayFile(file, day).closed).not.toContain(f.id)
  })

  it('a sweep reads his words only up to a message a running turn still has to answer', () => {
    const f = asked()
    // His fence question (minute 10) has no answer yet: a sweep reads up to just before it, so the compost thread waits for that turn's end.
    expect(beforeHisOpenWord(f.file, T0 + 15 * 60_000)).toBe(new Date(T0 + 10 * 60_000 - 1).toISOString())
    // An hour on, an unanswered message is no running turn.
    expect(beforeHisOpenWord(f.file, T0 + 2 * 3600_000)).toBeUndefined()
  })

  it('1. a message of his still unanswered keeps it', () => {
    const f = asked({ thread: {} })
    const t = f.file.threads.find((x) => x.id === f.id)!
    t.messages.push({ id: 'tm-cccc03', at: at(5), text: 'And what about leaves in winter?', via: 'chat', sid: SID })
    expect(stays(f)).toBe('unanswered')
  })

  it('1. a task it lists still running keeps it', () => {
    const f = asked({ thread: { tasks: ['task-shed'] } })
    expect(stays(f, { now: NOW, tasks: new Map([['task-shed', { id: 'task-shed', phase: 'IN_PROGRESS' }]]) })).toBe('running')
    expect(stays(f, { now: NOW, tasks: new Map([['task-shed', { id: 'task-shed', phase: 'COMPLETE' }]]) })).toBe('closes')
  })

  it('1. watched or snoozed keeps it', () => {
    expect(stays(asked({ thread: { watched: { at: at(2), by: 'human' } } }))).toBe('watched')
    expect(stays(asked({ thread: { snoozed: { until: at(600), at: at(2), by: 'human' } } }))).toBe('watched')
  })

  it('2. a decision keeps it: needs, options, a letter', () => {
    expect(stays(asked({ thread: { state: 'needs' } }))).toBe('needs')
    expect(stays(asked({ thread: { options: [{ label: 'Wood' }, { label: 'Plastic' }] as never } }))).toBe('needs')
    expect(stays(asked({ thread: { letter: { id: 'lt-aaaa01' } as never } }))).toBe('decision')
  })

  it('3. an answer he did not react to keeps it, whatever he wrote about something else since', () => {
    expect(stays(asked({ next: null }))).toBe('unread')
    expect(stays(asked({ reacted: false }))).toBe('unread')
  })

  it('3. a summary written after his reaction is not seen', () => {
    expect(stays(asked({ thread: { replyAt: at(20), lineReplyAt: '1970-01-01T00:00:00.000Z' } }))).toBe('unread')
  })

  it('3. one chat reply filed under his messages in three threads settles none of them: it cannot tell which it answered', () => {
    // Three short questions seconds apart, three threads, one progress reply filed under all three;
    // the turn end's lines gave each its own summary. He wrote again ten minutes later.
    let file = emptyThreads(TASK)
    const ids: string[] = []
    const qs = ['Are the tulip bulbs in?', 'Did the hose get fixed?', 'Is the shed roof dry?']
    qs.forEach((text, i) => {
      const r = fileMessage(file, { text, via: 'chat', sid: SID, at: at(i * 0.1), newThreadId: `th-cccc0${i}` })
      file = r.file; ids.push(r.thread.id)
    })
    const reply = { text: 'Working through the garden list now; more soon.', at: at(1), sid: SID }
    file = { ...file, threads: file.threads.map((t, i) => ({ ...t, state: 'answered' as const, reply: ['All forty bulbs are in.', 'The hose is fixed.', 'The roof is dry.'][i], replyAt: at(1.1), lineReplyAt: at(1.1), reply_by: `task:${TASK}`, messages: t.messages.map((m) => ({ ...m, answer: reply })) })) }
    file = fileMessage(file, { text: 'And the compost?', via: 'chat', sid: SID, at: at(10), newThreadId: 'th-cccc09' }).file
    for (const id of ids) expect(stays({ file, id }), id).toBe('unread')
    expect(settleFile(file, { now: NOW }).closed).toEqual([])
  })

  it('3. a summary naming a proof the chat answer never showed keeps it; the same proof in the answer closes', () => {
    const proof = '/tmp/garden/compost-chart.png'
    const unseen = asked({ reacted: false, thread: { reply: `Compost is ready in about three months; the chart is at ${proof}` } })
    expect(stays(unseen)).toBe('unread')
    const seen = asked({ answer: { text: `About three months in warm weather; the chart is at ${proof}.` }, thread: { reply: `Compost is ready in about three months; the chart is at ${proof}` } })
    expect(stays(seen)).toBe('closes')
    // A single thread whose own reply answers it still closes.
    expect(stays(asked())).toBe('closes')
  })

  it('4. a thread the node opened is never closed this way', () => {
    const f = asked({ thread: { opener: { text: 'A mail about the seed order came in.', at: at(-5), from: 'mail', by: `task:${TASK}` } } })
    expect(stays(f)).toBe('node_opened')
  })

  it('the close is the ordinary one, and his next word on it opens it again (2026-11-30 review: a new thread beside it split his subject)', () => {
    const f = asked()
    const closed = settledThread(f.file.threads.find((x) => x.id === f.id)!, at(10), at(20))
    expect(closed.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'chat' })
    const file = { ...f.file, threads: f.file.threads.map((t) => (t.id === f.id ? closed : t)) }
    const again = fileMessage(file, { text: 'One more on compost?', via: 'follow-up', threadId: f.id, sid: SID, at: at(30) })
    expect(again.created).toBe(false)
    expect(again.thread.id).toBe(f.id)
    expect(again.joined).toBe('reopened')
  })
})

describe('a node\'s own close of a settled thread', () => {
  it('goes through where the settled rule holds', () => {
    const f = asked()
    expect(closeSettles(f.file, f.file.threads.find((t) => t.id === f.id)!, at(20))).toBe(true)
    const r = updateThread(f.file, f.id, { close: 'acked' }, `task:${TASK}`, at(20))
    expect(r.thread.closed).toMatchObject({ how: 'acked', by: `task:${TASK}` })
  })

  it('threads_branch_keeps_parent on: refused while an open sub-card hangs under it, the refusal naming that sub-card (review r27 M4)', () => {
    // His other message came before the answer: he has not reacted to it, so the close is refused.
    const f = asked({ next: { at: at(0.5) }, reacted: false })
    for (const r of f.file.threads.flatMap((t) => t.messages).flatMap((m) => m.replies ?? [])) r.acted ??= { at: at(12), how: 'done' }
    const file = { ...f.file, threads: f.file.threads.map((t) => (t.id === f.next ? { ...t, title: 'Fence paint', branchOf: { id: f.id, by: `task:${TASK}`, at: at(11), via: 'said' as const } } : t)) }
    setBranchKeepsParent(true)
    let err: unknown
    try { updateThread(file, f.id, { close: 'acked' }, `task:${TASK}`, at(20)) } catch (e) { err = e }
    expect(err).toBeInstanceOf(ThreadError)
    expect((err as ThreadError).code).toBe('not_reacted')
    expect((err as ThreadError).message).toContain(`${f.next} "Fence paint"`)
  })

  it('stays refused on a thread the rule keeps', () => {
    const f = asked({ next: null })
    expect(() => updateThread(f.file, f.id, { close: 'acked' }, `task:${TASK}`, at(20))).toThrow(ThreadError)
  })
})

describe('a settled thread takes his words again', () => {
  const closedOne = () => {
    const f = asked()
    return settledThread(f.file.threads.find((x) => x.id === f.id)!, at(10), at(20))
  }

  it('reopens for a join, keeping its messages and known marks; only its close goes', () => {
    const t = closedOne()
    expect(settledByWalnut(t)).toBe(true)
    const open = reopenSettled(t, at(30))
    expect(open.closed).toBeUndefined()
    expect(open.messages).toEqual(t.messages)
    expect(open.known).toEqual(t.known)
    expect(open.state).toBe('answered')
    expect(exchangesOf(open).every((x) => x.known)).toBe(true)
  })

  it('refuses a thread he closed or acknowledged, one dropped, moved or merged', () => {
    const t = closedOne()
    for (const closed of [{ how: 'acked', at: at(20), by: 'human' }, { how: 'dropped', at: at(20), by: 'agent' }, { how: 'acked', at: at(20), by: `task:${TASK}` }] as const) {
      const other = { ...t, closed: { ...closed } } as OrgThread
      expect(settledByWalnut(other), JSON.stringify(closed)).toBe(false)
      expect(() => reopenSettled(other, at(30))).toThrow(ThreadError)
    }
    expect(settledByWalnut({ ...t, movedTo: { task: 'x', title: 'X', at: at(20), by: 'agent' } })).toBe(false)
    expect(settledByWalnut({ ...t, closed: undefined })).toBe(false)
  })

  // Wired where the thread is written: his message, a join, a node's news, a card line.
  const settledFile = (): { file: ThreadsFile; id: string; next: string } => {
    const f = asked()
    const r = settleFile(f.file, { now: NOW, except: new Set([f.next!]) })
    expect(r.closed).toEqual([f.id])
    return { file: r.file, id: f.id, next: f.next! }
  }
  const his = (f: ThreadsFile, id: string): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, closed: { how: 'acked' as const, at: at(20), by: 'human' } } : t)) })

  it('his message in it (a Follow up) opens it again, the node\'s turn; one he closed himself long ago opens again too', () => {
    const { file, id } = settledFile()
    const r = fileMessage(file, { text: 'And when should it be turned?', via: 'follow-up', sid: SID, at: at(200), threadId: id })
    expect(r.created).toBe(false)
    expect(r.thread.id).toBe(id)
    expect(r.thread.closed).toBeUndefined()
    expect(r.thread.state).toBe('working')
    // His reply on a closed card reopens it whoever closed it and however long ago (threads-model.ts fileMessage `reopened`).
    const mine = fileMessage(his(file, id), { text: 'And when should it be turned?', via: 'follow-up', sid: SID, at: at(200), threadId: id })
    expect(mine.created).toBe(false)
    expect(mine.joined).toBe('reopened')
    expect(mine.thread.id).toBe(id)
    expect(mine.thread.closed).toBeUndefined()
  })

  it('a join of its subject opens it again; a thread he closed still refuses it', () => {
    const { file, id, next } = settledFile()
    const r = mergeThreads(file, next, id, `task:${TASK}`, at(30))
    expect(r.thread.id).toBe(id)
    expect(r.thread.closed).toBeUndefined()
    expect(() => mergeThreads(his(file, id), next, id, `task:${TASK}`, at(30))).toThrow(ThreadError)
  })

  it('a node\'s news on it (thread_update, a card line) opens it again; the same words, a done line, or a thread he closed do not', () => {
    const { file, id } = settledFile()
    const news = updateThread(file, id, { reply: 'Turn the compost every two weeks.' }, `task:${TASK}`, at(30))
    expect(news.thread.closed).toBeUndefined()
    const t = file.threads.find((x) => x.id === id)!
    expect(patchForLine(t, { id, state: 'answered', progress: 'Turn the compost every two weeks.' } as never, undefined, NOW)).toMatchObject({ reopen: true, reply: 'Turn the compost every two weeks.' })
    expect(patchForLine(t, { id, state: 'answered', progress: t.reply } as never, undefined, NOW)).toBeNull()
    expect(patchForLine(t, { id, state: 'done', progress: 'All done.' } as never, undefined, NOW)).toBeNull()
    const mine = his(file, id).threads.find((x) => x.id === id)!
    expect(patchForLine(mine, { id, state: 'answered', progress: 'Turn the compost every two weeks.' } as never, undefined, NOW)).toBeNull()
    expect(() => updateThread(his(file, id), id, { reopen: true }, `task:${TASK}`, at(30))).toThrow(ThreadError)
  })
})

describe('the turn end leaves alone what took a message in that turn', () => {
  it('reads the turn as what came after the last answer', () => {
    const f = asked()
    const before = newestAnswerAt(f.file, at(30))
    expect(before).toBe(at(1))
    expect([...touchedSince(f.file, before!)]).toEqual([f.next])
  })
})

// Review r1, item 6: a card a status line composed (its words above a result he has not read) is
// dated by the line, but the result under it keeps its own time (`wordsOver.resultAt`). Nothing may
// read the result as seen because the words above it are newer.
describe('a card whose line words went above an unread result', () => {
  const R = 'Turn the pile weekly; it is ready when it smells of soil.'
  const W = 'Checking the pile again on Sunday.'
  const HEAD = '**Earlier on this card:**'
  /** R written by thread_update at minute 6 (no seen turn), then his follow-up at 10, answered at 10.5, and W composed at 11 by that turn's line. */
  function composed(mark: boolean): { file: ThreadsFile; id: string } {
    const f = asked({ next: null, thread: { reply: `${W}\n\n${HEAD} ${R}`, replyAt: at(11), lineReplyAt: at(11), reply_sid: SID } })
    const t = f.file.threads[0]
    t.messages.push({ id: 'tm-cccc04', at: at(10), text: 'Does turning it speed things up?', via: 'chat', sid: SID, answer: { text: 'Yes, turning adds air.', at: at(10.5), sid: SID } })
    if (mark) t.wordsOver = { result: R, at: at(11), resultAt: at(6) }
    // He writes again in that chat later (another subject).
    const next = fileMessage(f.file, { text: 'Is the fence paint dry yet?', via: 'chat', sid: SID, at: at(20), newThreadId: 'th-bbbb02' })
    return { file: next.file, id: t.id }
  }

  it('Walnut never settles it on the words\' turn: the result was written in no turn he saw', () => {
    expect(stays(composed(true))).toBe('unread')
  })

  it('a word of his after the result is answered by the result\'s own time, not lost under the line\'s', () => {
    const f = composed(true)
    const t = f.file.threads.find((x) => x.id === f.id)!
    // His follow-up at 10 is answered at 10.5: nothing of his is open.
    expect(hisWordOpen(t)).toBe(false)
    // A word of his at minute 5, before the node's own result at 6 and with no chat answer: the result answered it.
    const early = { ...t, messages: [t.messages[0], { id: 'tm-cccc05', at: at(5), text: 'And in winter?', via: 'chat' as const, sid: SID }] }
    expect(hisWordOpen(early)).toBe(false)
    // The same card with no mark reads that word as open (the line's summary is no answer).
    expect(hisWordOpen({ ...early, wordsOver: undefined })).toBe(true)
  })
})

describe('3. his reaction after a summary is timed on the words it was judged unread on (summaryReadText)', () => {
  // 2026-12-07 review: the summary was judged unread on its whole note (kept beside it), then his message
  // after it was looked for with `reply`, the note cut to about 400 characters, and the card closed.
  const SHORT = 'The compost bin is built.'
  const NOTE = 'The pile was turned and watered, the lid fits, and the brown leaves from the hedge went in as the carbon layer. '.repeat(18).trim()
  const CUT = `${NOTE.slice(0, 400).trimEnd()}\u2026`
  const HEAD = '**Earlier on this card:**'
  const stored = `${SHORT}\n\n${HEAD} ${CUT}`
  const after = (sec: number) => new Date(Date.parse(at(1.2)) + sec * 1000).toISOString()
  const card = (sec: number, thread: Partial<OrgThread> = {}) => {
    const f = asked({ thread: { reply: stored, replyEarlier: NOTE, replyKey: replyKeyOf(stored), ...thread }, next: null })
    f.file.threads[0].messages.push({ id: 'tm-dddd06', at: after(sec), text: 'ok thanks', via: 'chat', sid: SID, act: true })
    // Each message is marked read: the summary's own reading time is what is asked here.
    return { ...f, file: readUpTo(f.file, { [f.id]: at(12) }) }
  }

  it('a short summary over a long note kept whole beside it, his message 20 s after: not seen, it stays', () => {
    expect(NOTE.length).toBeGreaterThan(1900)
    expect(stays(card(20))).toBe('not_seen_on_card')
    // Long enough after to have read the whole note: it settles.
    expect(stays(card(120))).toBe('closes')
  })

  it('with the merge mark that the note is words he had read: his message 5 s after the summary reads it', () => {
    expect(stays(card(5, { seenNote: replyKeyOf(stored) }))).toBe('closes')
    expect(stays(card(1, { seenNote: replyKeyOf(stored) }))).toBe('not_seen_on_card')
  })
})
