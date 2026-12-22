/**
 * His chat message goes to the matter he is on (experiment threads_matter_home,
 * src/core/org/thread-matter-home.ts; the lead's decision of 2026-12-11). The filing (threads-model.ts
 * fileMessage): his quote of the node's words on one open thread; any other message as today, his
 * question its own thread with threads_each_question on (the lead's option A, 2026-12-13); never the
 * node's answer he just got (that rule was taken out, 2026-12-13); no own_question refusal (P2); no
 * title from quoted words (P4); the note on his message (thread-capture.ts threadHintText). Off:
 * today's filing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-matter-home'))

import {
  emptyThreads, fallbackTitle, fileMessage, mergeThreads, normalizeThreads, SAME_CONVERSATION_MS, splitThreadMessage, updateThread,
  type FileMessageResult, type OrgThread, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { eachQuestionFilingNow, eachQuestionNow, isQuestionThread, setEachQuestion } from '../../../src/core/org/thread-question.js'
import { mergeOneReply } from '../../../src/core/org/thread-one-reply.js'
import { matterHomeNow, setMatterHome } from '../../../src/core/org/thread-matter-home-switch.js'
import { setApartOwnCard } from '../../../src/core/org/reply-card-apart-switch.js'
import { clearJoin } from '../../../src/core/sessions/status-thread-split.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { hasQuote, judgedJoin, quotedHome, quotedSpans, withoutQuoted } from '../../../src/core/org/thread-matter-home.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'

const TASK = 'garden-matter-home'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-12-13T08:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const chat = (f: ThreadsFile, text: string, sec: number): FileMessageResult => fileMessage(f, { text, via: 'chat', at: at(sec), joinRecent: SAME_CONVERSATION_MS })

const Q1 = 'how do I keep slugs off the lettuce bed?'
const R1 = 'Copper tape around the raised bed edges keeps most slugs out.'
const M2 = 'the tomato stakes are leaning after the storm'
const R2 = 'Tie them to the fence with soft garden twine tonight.'
const M3 = 'the hose reel squeaks when I wind it'

function on(): void { setMatterHome(true); setThreadsRequests(true); setReplyTag(true); setApartOwnCard(true) }
afterEach(() => { setMatterHome(false); setThreadsRequests(false); setReplyTag(false); setApartOwnCard(false); setEachQuestion(false) })

/** The node answers his newest message on `id` (the answer under it, as a turn he started writes it) and the card's summary. */
function answer(f: ThreadsFile, id: string, text: string, sec: number): ThreadsFile {
  const g = updateThread(f, id, { reply: text }, NODE, at(sec)).file
  return { ...g, threads: g.threads.map((t) => (t.id !== id ? t : { ...t, messages: t.messages.map((m, i, all) => (i === all.length - 1 ? { ...m, answer: { text, at: at(sec) } } : m)) })) }
}
const OIL = 'Oil the axle with a drop of machine oil.'

/**
 * Built with the switch off: T1 his slug question, answered at 60 s; T2 the tomato stakes, answered
 * at 660 s; T3 the hose reel at 1200 s, unanswered (his newest message, after every node word).
 */
function garden(r2 = R2): { f: ThreadsFile; t1: string; t2: string; t3: string } {
  const one = chat(emptyThreads(TASK), Q1, 0)
  let f = updateThread(one.file, one.thread.id, { reply: R1 }, NODE, at(60)).file
  const two = chat(f, M2, 600)
  f = updateThread(two.file, two.thread.id, { reply: r2 }, NODE, at(660)).file
  const three = chat(f, M3, 1200)
  return { f: three.file, t1: one.thread.id, t2: two.thread.id, t3: three.thread.id }
}
const byId = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!

describe('quote: his quote of the node\'s words on one open thread', () => {
  it('a > block of one thread\'s summary files there as a new request, marked joined, no new thread', () => {
    const { f, t1 } = garden()
    on()
    const r = chat(f, '> Copper tape around the raised bed edges\n\nwhere do I buy it?', 1800)
    expect(r.created).toBe(false)
    expect(r.thread.id).toBe(t1)
    expect(r.joined).toBe('recent')
    expect(r.home).toBe('quote')
    expect(r.message).toMatchObject({ joined: 'recent', home: 'quote' })
    // His new request there: the node's turn again.
    expect(r.thread.state).toBe('working')
    expect(r.file.threads).toHaveLength(3)
  })

  it('a span in quote marks counts too, and an answer under his message is the node\'s words', () => {
    const { f, t2 } = garden()
    on()
    const r = chat(f, '"tie them to the fence with soft garden twine" which twine is soft enough?', 1800)
    expect(r.thread.id).toBe(t2)
    expect(r.home).toBe('quote')
  })

  it('two threads holding the quoted words: no home, his message opens its own thread', () => {
    const { f } = garden('Copper tape around the raised bed edges works for the tomato pots too.')
    on()
    const r = chat(f, '> Copper tape around the raised bed edges\nwhere do I buy it?', 1800)
    expect(r.created).toBe(true)
    expect(r.home).toBeUndefined()
  })

  it('a quote narrower than QUOTE_MIN_WIDTH places nothing', () => {
    const { f } = garden()
    on()
    expect(quotedSpans('> copper tape\nok and?')).toEqual([])
    const r = chat(f, '> copper tape\nok and?', 1800)
    expect(r.created).toBe(true)
  })

  it('a card waiting on his decision never takes it', () => {
    const { f, t1 } = garden()
    const asks: ThreadsFile = { ...f, threads: f.threads.map((t) => (t.id === t1 ? { ...t, state: 'needs' as const } : t)) }
    on()
    expect(quotedHome(asks, '> Copper tape around the raised bed edges\nwhere do I buy it?')).toBeUndefined()
    const r = chat(asks, '> Copper tape around the raised bed edges\nwhere do I buy it?', 1800)
    expect(r.created).toBe(true)
    expect(byId(r.file, t1).messages).toHaveLength(1)
  })
})

describe('a quote is a > block or a span between matched quote marks (review r2, R2)', () => {
  const POSS = "the growers' list and the neighbours' plots both lost their labels"

  it('plural possessives are no quote: 60 s after his message it joins by the three-minute rule, as with the switch off', () => {
    expect(hasQuote(POSS)).toBe(false)
    for (const sw of [false, true]) {
      if (sw) on(); else setMatterHome(false)
      const one = chat(emptyThreads(TASK), 'the plant labels in the shed are all faded', 0)
      const two = chat(one.file, POSS, 60)
      expect(two.thread.id).toBe(one.thread.id)
      expect(two.joined).toBe('recent')
      expect(two.home).toBe(sw ? 'recent' : undefined)
    }
  })

  it('a lone apostrophe, a closing mark with no opening one, or two marks of other kinds quote nothing', () => {
    expect(quotedSpans("'tis the season to cover the dahlias before the frost")).toEqual([])
    // An opening elision and a later plural possessive never pair into a quote (the R2 known miss).
    expect(quotedSpans("'cause the growers' list and the neighbours' plots both lost their labels")).toEqual([])
    expect(hasQuote("'cause the growers' list and the neighbours' plots both lost their labels")).toBe(false)
    expect(quotedSpans('the trellis \u300d leans on the shed wall and the fence posts \u300d')).toEqual([])
    expect(quotedSpans('the \u300cgreen bean rows by the north fence" are flooded')).toEqual([])
  })

  it('matched marks still quote: single, double, curly, corner brackets, and a possessive inside a double quote', () => {
    expect(quotedSpans("he said 'water the seedlings every morning' twice")).toEqual([['water', 'the', 'seedlings', 'every', 'morning']])
    // A single-quoted span ending in an "s" word at the line's end still quotes.
    expect(quotedSpans("she wrote 'move the pots under the trellis'")).toEqual([['move', 'the', 'pots', 'under', 'the', 'trellis']])
    expect(quotedSpans('\u201cTie them to the fence\u201d was the answer')).toEqual([['tie', 'them', 'to', 'the', 'fence']])
    expect(quotedSpans('\u300ctomato stakes are leaning\u300d')).toEqual([['tomato', 'stakes', 'are', 'leaning']])
    expect(quotedSpans('"the growers\' list is on the shed door" ok')).toEqual([['the', 'growers', 'list', 'is', 'on', 'the', 'shed', 'door']])
  })
})

describe('only the three-minute rule\'s home goes to the subject judge (review r2, R1)', () => {
  it('judgedJoin: a quote home never, the recent home and a plain join yes', () => {
    expect(judgedJoin('quote')).toBe(false)
    expect(judgedJoin('recent')).toBe(true)
    expect(judgedJoin(undefined)).toBe(true)
  })
})

describe('his words on a home read what he answered (review r2, R3)', () => {
  it('a quote home marks the answer under his message read and known; a question the three-minute rule placed reads nothing before the judge', () => {
    const one = chat(emptyThreads(TASK), 'when should I sow the carrots?', 0)
    const f = answer(one.file, one.thread.id, 'Mid April, once the soil is above 7 C.', 60)
    on()
    const q = chat(f, '> Mid April, once the soil is above 7 C\nhow do I measure that?', 1800)
    expect(q.home).toBe('quote')
    expect(q.thread.messages.find((m) => m.id === one.message.id)!.readAt).toBe(at(1800))
    expect(q.thread.known?.through).toBe(one.message.id)
    const r = chat(f, 'and what depth do they need?', 90)
    expect(r.home).toBe('recent')
    expect(r.thread.messages.find((m) => m.id === one.message.id)!.readAt).toBeUndefined()
  })
})

describe('each question: filed as today, its merge holds step aside (option A, 2026-12-13)', () => {
  it('the filing reads the switch as set; the merge holds read off, and his question\'s thread is no question thread', () => {
    setEachQuestion(true)
    const t = chat(emptyThreads(TASK), Q1, 0).thread
    expect(eachQuestionNow()).toBe(true)
    expect(isQuestionThread(t)).toBe(true)
    on()
    expect(eachQuestionFilingNow()).toBe(true)
    expect(eachQuestionNow()).toBe(false)
    expect(isQuestionThread(t)).toBe(false)
  })

  it('two question cards one reply answers still become one card', () => {
    setEachQuestion(true)
    on()
    const a = chat(emptyThreads(TASK), 'when do I sow the leeks?', 0)
    const b = chat(a.file, 'and how deep do they go?', 20)
    expect(b.thread.id).not.toBe(a.thread.id)
    const said = { text: 'March under glass, a finger deep.', at: at(60) }
    const f = { ...b.file, threads: b.file.threads.map((t) => ({ ...t, state: 'answered' as const, messages: t.messages.map((m) => ({ ...m, answer: said })) })) }
    const r = mergeOneReply(f, at(61), b.file)
    expect(r.merged).toEqual([{ into: a.thread.id, from: [b.thread.id] }])
  })
})

describe('recent: right after his previous message, as today (option A, 2026-12-13)', () => {
  it('with each question on, his question a minute after his last message opens its own thread, as with the switch off', () => {
    const run = (): string => {
      const { f } = garden()
      const r = chat(f, 'is the hose reel worth oiling?', 1260)
      return JSON.stringify({ ...r, file: undefined }).replace(/t[hm]-[0-9a-f]{12}/g, 'ID')
    }
    setEachQuestion(true)
    const off = run()
    on()
    const { f, t3 } = garden()
    const r = chat(f, 'is the hose reel worth oiling?', 1260)
    expect(r.created).toBe(true)
    expect(r.thread.id).not.toBe(t3)
    expect(r.home).toBeUndefined()
    expect(byId(r.file, t3).messages).toHaveLength(1)
    expect(run()).toBe(off)
  })

  it('a remark a minute after his last message joins that thread, as today, marked home recent, the card keeping its state', () => {
    const { f, t3 } = garden()
    setEachQuestion(true)
    on()
    const r = chat(f, 'the reel is green, by the way', 1260)
    expect(r.thread.id).toBe(t3)
    expect(r.home).toBe('recent')
    expect(r.message).toMatchObject({ joined: 'recent', home: 'recent' })
    expect(r.thread.state).toBe(byId(f, t3).state)
  })

  it('with each question on, a question quoting one thread\'s words goes to that thread', () => {
    const { f, t1 } = garden()
    setEachQuestion(true)
    on()
    const r = chat(f, '> Copper tape around the raised bed edges\nis copper tape safe for the cat?', 1230)
    expect(r.thread.id).toBe(t1)
    expect(r.home).toBe('quote')
    expect(r.thread.state).toBe('working')
  })
})

describe('no home for the node\'s answer he just got (the rule taken out, 2026-12-13)', () => {
  it('his message past the three minutes, right after the node answered him on one thread: its own thread, the answered card kept', () => {
    const g = garden()
    const f = answer(g.f, g.t3, OIL, 1300)
    on()
    const r = chat(f, 'what kind of oil?', 1900)
    expect(r.created).toBe(true)
    expect(r.home).toBeUndefined()
    expect(byId(r.file, g.t3).messages).toHaveLength(1)
    expect(byId(r.file, g.t3).state).toBe(byId(f, g.t3).state)
  })
})

describe('a quote that places nothing leaves his message to today\'s path (option A, 2026-12-13; was review r1, M1)', () => {
  const QUOTE = '> Copper tape around the raised bed edges\nis copper tape safe for the cat?'
  it('a quote of a card waiting on his decision, right after the node answered another thread: no home, never that other thread', () => {
    const g = garden()
    let f = answer(g.f, g.t3, OIL, 1300)
    f = { ...f, threads: f.threads.map((t) => (t.id === g.t1 ? { ...t, state: 'needs' as const } : t)) }
    on()
    const r = chat(f, QUOTE, 1900)
    expect(r.created).toBe(true)
    expect(r.home).toBeUndefined()
    expect(byId(r.file, g.t3).messages).toHaveLength(1)
  })

  it('a quote that fits no thread, right after his last message: no quote home, the three-minute rule as today', () => {
    const { f, t3 } = garden()
    const text = '> a passage from a seed catalogue about frost dates\nthat is the same here'
    const off = chat(f, text, 1230)
    on()
    const r = chat(f, text, 1230)
    expect(off.thread.id).toBe(t3)
    expect(r.thread.id).toBe(t3)
    expect(r.home).toBe('recent')
  })

  it('a quote two threads hold, right after an answer: no home', () => {
    const g = garden('Copper tape around the raised bed edges works for the tomato pots too.')
    const f = answer(g.f, g.t3, OIL, 1300)
    on()
    const r = chat(f, QUOTE, 1900)
    expect(r.created).toBe(true)
    expect(r.home).toBeUndefined()
  })
})

describe('the way back out is on too (review r1, M2)', () => {
  it('with threads_apart_own_card off, no home is used: his message opens its own thread', () => {
    const g = garden()
    const f = answer(g.f, g.t3, OIL, 1300)
    on()
    expect(matterHomeNow()).toBe(true)
    setApartOwnCard(false)
    expect(matterHomeNow()).toBe(false)
    const r = chat(f, 'what kind of oil?', 1900)
    expect(r.created).toBe(true)
    expect(r.home).toBeUndefined()
    const q = chat(f, '> Copper tape around the raised bed edges\nwhere do I buy it?', 1900)
    expect(q.created).toBe(true)
  })
})

describe('a decision waiting on him, and a question\'s state (review r1, M3; option A, 2026-12-13)', () => {
  const decide = (f: ThreadsFile, id: string, sec: number): ThreadsFile =>
    updateThread(f, id, { reply: 'Replace the reel or oil it?', state: 'needs', options: [{ label: 'Keep the reel and oil it', recommended: true }, { label: 'Replace the reel' }], user_kind: 'spending', user_kind_why: 'a new reel costs money from his budget' } as Parameters<typeof updateThread>[2], NODE, at(sec)).file

  it('with each question on, his question right after his message on a card that turned into a decision opens its own thread; the decision stays', () => {
    const g = garden()
    const f = decide(g.f, g.t3, 1230)
    expect(byId(f, g.t3).state).toBe('needs')
    setEachQuestion(true)
    on()
    const r = chat(f, 'how much does a new reel cost?', 1260)
    expect(r.created).toBe(true)
    expect(byId(r.file, g.t3).state).toBe('needs')
    expect(byId(r.file, g.t3).messages).toHaveLength(1)
  })

  it('his plain answer to that decision keeps today\'s path, byte for byte, with no home', () => {
    const run = (): string => {
      const g = garden()
      const r = chat(decide(g.f, g.t3, 1230), 'oil it, a new one is too dear', 1260)
      return JSON.stringify({ ...r, file: undefined }).replace(/t[hm]-[0-9a-f]{12}/g, 'ID')
    }
    setThreadsRequests(true); setReplyTag(true); setApartOwnCard(true)
    const off = run()
    setMatterHome(true)
    const onRun = run()
    expect(onRun).toBe(off)
    expect(onRun).not.toContain('"home"')
    expect(onRun).toContain('"state":"working"')
  })

  it('with each question off, his question right after his last message on a card just answered files as with the switch off, the card keeping its state', () => {
    const run = (text: string): { home?: string; state: string; json: string } => {
      const g = garden()
      const r = chat(answer(g.f, g.t3, OIL, 1230), text, 1260)
      // The one difference the switch makes here is the mark of the rule that placed it.
      const json = JSON.stringify({ ...r, file: undefined }).replace(/t[hm]-[0-9a-f]{12}/g, 'ID').replace(/,"home":"recent"/g, '')
      return { home: r.home, state: r.thread.state, json }
    }
    setThreadsRequests(true); setReplyTag(true); setApartOwnCard(true)
    const off = run('which oil is best for it?')
    setMatterHome(true)
    const onRun = run('which oil is best for it?')
    expect(onRun.home).toBe('recent')
    expect(onRun.state).toBe('answered')
    expect(onRun.json).toBe(off.json)
    expect(run('the reel is green, by the way').state).toBe('answered')
  })
})

describe('the home goes wherever the join mark goes (review r1, m3)', () => {
  it('a split, and the status answer that clears the join, take both off', () => {
    const g = garden()
    on()
    const r = chat(g.f, 'is the hose reel worth oiling?', 1260)
    expect(r.message).toMatchObject({ joined: 'recent', home: 'recent' })
    const split = splitThreadMessage(r.file, g.t3, r.message.id, NODE, at(1300))
    const moved = split.thread.messages.find((m) => m.id === r.message.id)!
    expect(moved.joined).toBeUndefined()
    expect(moved.home).toBeUndefined()
    const cleared = byId(clearJoin(r.file, r.message.id), g.t3).messages.find((m) => m.id === r.message.id)!
    expect(cleared.joined).toBeUndefined()
    expect(cleared.home).toBeUndefined()
  })
})

describe('switch off: today\'s filing', () => {
  it('a quote opens its own thread titled by the quote, nothing marked home', () => {
    const { f } = garden()
    setThreadsRequests(true); setReplyTag(true)
    const r = chat(f, '> Copper tape around the raised bed edges\n\nwhere do I buy it?', 1800)
    expect(r.created).toBe(true)
    expect(r.thread.title).toBe('Copper tape around the raised bed edges')
    expect(JSON.stringify(r.file)).not.toContain('"home"')
    expect(r.home).toBeUndefined()
  })

  it('the switch alone, or without the two it needs, files exactly as off', () => {
    const run = (): string => {
      const g = garden()
      const f = updateThread(g.f, g.t3, { reply: 'Oil the axle with a drop of machine oil.' }, NODE, at(1300)).file
      const a = chat(f, '> Copper tape around the raised bed edges\nwhere do I buy it?', 1800)
      const b = chat(a.file, 'is the hose reel worth oiling?', 1860)
      return JSON.stringify([a, b].map(({ file: _f, ...rest }) => rest)).replace(/t[hm]-[0-9a-f]{12}/g, 'ID')
    }
    setEachQuestion(true)
    const off = run()
    setMatterHome(true)
    expect(run()).toBe(off)
    setMatterHome(false); setThreadsRequests(true); setReplyTag(true)
    expect(run()).toBe(off)
  })

  it('an unknown home value is dropped on read without throwing, the join mark kept (the taken-out answered home too)', () => {
    const { f, t1 } = garden()
    for (const home of ['elsewhere', 'answered', 42, null, { rule: 'quote' }]) {
      const raw = { ...f, threads: f.threads.map((t) => (t.id === t1 ? { ...t, messages: [...t.messages, { id: 'tm-aaaaaaaaaaaa', at: at(1800), text: 'x', via: 'chat', joined: 'recent', home }] } : t)) }
      const m = normalizeThreads(raw, TASK).threads.find((t) => t.id === t1)!.messages[1]!
      expect(m.joined, String(home)).toBe('recent')
      expect(m.home, String(home)).toBeUndefined()
    }
  })
})

describe('P2: no own_question refusal while the switch is on', () => {
  it('a node may merge his question\'s thread before its answer', () => {
    setEachQuestion(true)
    const one = chat(emptyThreads(TASK), 'which mulch keeps the roses warm?', 0)
    const f = updateThread(one.file, one.thread.id, { title: 'Mulch for the roses', state: 'working' }, NODE, at(30)).file
    const two = chat(f, 'how thick should the mulch be around the roses', 600)
    expect(() => mergeThreads(two.file, two.thread.id, one.thread.id, NODE, at(700))).toThrow(/still waits for its answer/)
    on()
    expect(mergeThreads(two.file, two.thread.id, one.thread.id, NODE, at(700)).thread.id).toBe(one.thread.id)
  })
})

describe('P4: a new thread is never titled by the words he quoted', () => {
  it('his own words name it: after a > block, or after a leading span in quote marks', () => {
    expect(fallbackTitle('> Copper tape around the raised bed edges\nwhere do I buy it?', 'en', true)).toBe('where do I buy it?')
    expect(fallbackTitle('"soft garden twine": which brand?', 'en', true)).toBe('which brand?')
    expect(withoutQuoted('no quote here')).toBe('no quote here')
    // A name in quote marks narrower than a quote is his own words (review r1, m4).
    const named = '"Brandywine" seeds: when to sow?'
    expect(withoutQuoted(named)).toBe(named)
    expect(fallbackTitle(named, 'en', true)).toBe(fallbackTitle(named))
    // Off: today's title, the quoted words.
    expect(fallbackTitle('> Copper tape around the raised bed edges\nwhere do I buy it?')).toBe('Copper tape around the raised bed edges')
  })

  it('a quote alone: "Re: <the title of the thread it quotes>", else the stand-in', () => {
    const { f, t2 } = garden('Copper tape around the raised bed edges works for the tomato pots too.')
    on()
    // Two threads hold it, so no home; the one written last names it.
    const r = chat(f, '> Copper tape around the raised bed edges', 1800)
    expect(r.created).toBe(true)
    expect(r.thread.title).toBe(`Re: ${byId(f, t2).title}`)
    const none = chat(f, '> a passage from somewhere else entirely', 1800)
    expect(none.thread.title).toBe('A quoted passage')
    expect(fallbackTitle('> a passage from somewhere else entirely', 'zh', true)).toBe('\u4e00\u6bb5\u5f15\u7528')
  })
})

describe('the note on his message (threadHintText)', () => {
  const base: ThreadHintState = { threadId: 'th-aaaaaaaaaaaa', title: 'Slugs on the lettuce', created: false, duplicate: false, followUp: false, open: [], closed: [], joined: 'recent' }
  it('off (no home): the words of today', () => {
    expect(threadHintText(base)).toBe('filed under thread th-aaaaaaaaaaaa "Slugs on the lettuce": it came right after his last message there. Another subject: thread_split it out (the status question asks too).')
  })
  it('with a home and a card line asked: why, and the line that moves it out', () => {
    const text = threadHintText({ ...base, home: 'quote', card: true, said: { req: 2 } } as ThreadHintState)
    expect(text).toContain('as #2: it quotes your words there.')
    expect(text).toContain('or end with its line with title= and apart="<why>"')
  })
})
