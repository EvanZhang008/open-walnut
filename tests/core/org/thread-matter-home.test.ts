/**
 * His chat message goes to the matter he is on (experiment threads_matter_home,
 * src/core/org/thread-matter-home.ts; the lead's decision of 2026-12-11). The filing (threads-model.ts
 * fileMessage): his quote of the node's words on one open thread, his previous message (a question
 * too), the node's answer he just got; no own_question refusal (P2); no title from quoted words (P4);
 * the note on his message (thread-capture.ts threadHintText). Off: today's filing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-matter-home'))

import {
  emptyThreads, fallbackTitle, fileMessage, mergeThreads, normalizeThreads, SAME_CONVERSATION_MS, updateThread,
  type FileMessageResult, type OrgThread, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { setEachQuestion } from '../../../src/core/org/thread-question.js'
import { setMatterHome } from '../../../src/core/org/thread-matter-home-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { justAnswered, quotedHome, quotedSpans, withoutQuoted } from '../../../src/core/org/thread-matter-home.js'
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

function on(): void { setMatterHome(true); setThreadsRequests(true); setReplyTag(true) }
afterEach(() => { setMatterHome(false); setThreadsRequests(false); setReplyTag(false); setEachQuestion(false) })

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

describe('recent: right after his previous message, a question too', () => {
  it('his question a minute after his last message goes where that one went, with each question on', () => {
    const { f, t3 } = garden()
    setEachQuestion(true)
    on()
    const r = chat(f, 'is the hose reel worth oiling?', 1260)
    expect(r.thread.id).toBe(t3)
    expect(r.home).toBe('recent')
    expect(r.message).toMatchObject({ joined: 'recent', home: 'recent' })
  })
})

describe('answered: right after the node answered him on one thread', () => {
  it('one thread written since his last message, within two hours: it goes there, the node\'s turn again', () => {
    const g = garden()
    const f = updateThread(g.f, g.t3, { reply: 'Oil the axle with a drop of machine oil.' }, NODE, at(1300)).file
    on()
    expect(justAnswered(f, at(1900))?.id).toBe(g.t3)
    const r = chat(f, 'what kind of oil?', 1900)
    expect(r.thread.id).toBe(g.t3)
    expect(r.home).toBe('answered')
    expect(r.thread.state).toBe('working')
    // Past two hours: no longer the answer he just got.
    expect(justAnswered(f, at(1300 + 2 * 3600 + 1))).toBeUndefined()
  })

  it('two threads written since his last message: no home', () => {
    const g = garden()
    let f = updateThread(g.f, g.t3, { reply: 'Oil the axle with a drop of machine oil.' }, NODE, at(1300)).file
    f = updateThread(f, g.t1, { reply: 'Beer traps work as well.' }, NODE, at(1310)).file
    on()
    expect(justAnswered(f, at(1900))).toBeUndefined()
    expect(chat(f, 'what kind of oil?', 1900).created).toBe(true)
  })

  it('a message of his since the answer: no home', () => {
    const g = garden()
    let f = updateThread(g.f, g.t3, { reply: 'Oil the axle with a drop of machine oil.' }, NODE, at(1300)).file
    f = chat(f, 'the gate latch is stiff', 1400).file
    on()
    expect(justAnswered(f, at(1900))).toBeUndefined()
    expect(chat(f, 'what kind of oil?', 1900).created).toBe(true)
  })

  it('a card waiting on his decision: no home', () => {
    const g = garden()
    const answered = updateThread(g.f, g.t3, { reply: 'Oil the axle with a drop of machine oil.' }, NODE, at(1300)).file
    const f: ThreadsFile = { ...answered, threads: answered.threads.map((t) => (t.id === g.t3 ? { ...t, state: 'needs' as const } : t)) }
    on()
    expect(justAnswered(f, at(1900))).toBeUndefined()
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

  it('an unknown home value is dropped on read, the join mark kept', () => {
    const { f, t1 } = garden()
    const raw = { ...f, threads: f.threads.map((t) => (t.id === t1 ? { ...t, messages: [...t.messages, { id: 'tm-aaaaaaaaaaaa', at: at(1800), text: 'x', via: 'chat', joined: 'recent', home: 'elsewhere' }] } : t)) }
    const m = normalizeThreads(raw, TASK).threads.find((t) => t.id === t1)!.messages[1]!
    expect(m.joined).toBe('recent')
    expect(m.home).toBeUndefined()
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
    expect(threadHintText({ ...base, home: 'answered' })).toContain('it came right after your answer there.')
  })
})
