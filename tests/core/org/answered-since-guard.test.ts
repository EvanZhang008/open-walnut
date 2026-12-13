/**
 * The class of the 2026-12-12 overdue loop (answered-since.ts): every term that can make a thread due
 * the reply reminder (thread-view.ts overdueBy, `why`) and every sentence the reminder can say
 * (thread-recheck.ts threadRecheckBody), read from the source. Each has a row here; a new term or a
 * new sentence fails until it has one. For each, a thread the node answered after his last message is
 * not due and gets no line, and the row's owed shape still reaches it (so the row is a real one).
 * And (2026-12-13) the rule reads only the thread's record: answered-since.ts imports nothing that
 * holds live task state, and the answered thread of the replay (orchard-thread.ts) reads the same in
 * every reader whatever the live state of its handed task. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { blankComments, sourceLiterals } from '../../helpers/source-literals.js'
import { answeredSince, heldOwed, owesNothingSince } from '../../../src/core/org/answered-since.js'
import { threadOverdue, type ThreadOverdue } from '../../../src/core/org/thread-view.js'
import { threadRecheckBody, threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { handedWorkOf, type StampedTask } from '../../../src/core/org/thread-at-work.js'
import { setHandedWorkRead, type HandedWorkOf } from '../../../src/core/org/handed-work-read.js'
import { needName, resultDue } from '../../../src/core/sessions/status-thread-pick.js'
import { SUB, at, orchardThread, teammate } from './orchard-thread.js'

afterEach(() => { setThreadsKept(false); setHandedWorkRead(() => undefined) })

const root = path.resolve(import.meta.dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')
/** The body of `function name` in `src`, comments blanked. */
const bodyOf = (src: string, name: string) => new RegExp(`function ${name}\\b[\\s\\S]*?\\n\\}`).exec(blankComments(src))?.[0] ?? ''
/** How many parameters `fn` declares, defaults included: its source's first parameter list, split at depth 0. */
function declaredParams(fn: (...a: never[]) => unknown): number {
  const s = fn.toString()
  const open = s.indexOf('(')
  let depth = 0, count = 0, any = false
  for (let i = open + 1; i < s.length; i++) {
    const c = s[i]!
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) { if (depth === 0) break; depth-- }
    else if (c === ',' && depth === 0) count++
    else if (!/\s/.test(c)) any = true
  }
  return any ? count + 1 : 0
}

const day = (h: number, m: number) => new Date(Date.UTC(2026, 2, 21, h, m)).toISOString()
const NODE = 'task:node-1' as const
const SUMMARY = 'Sow the carrots in rows a hand apart, thin them after three weeks.'
const SAYS_OWED = /holding|no reply|still answered/
type Msg = OrgThread['messages'][number]

function thread(state: OrgThread['state'], messages: Msg[], replyAt: string): OrgThread {
  return {
    id: 'th-carrots', title: 'Carrot rows', state, createdAt: messages[0]?.at ?? replyAt, updatedAt: replyAt, by: NODE,
    reply: SUMMARY, replyAt, reply_by: NODE, messages,
  } as OrgThread
}
const ask = (id: string, at: string, text: string, extra: Partial<Msg> = {}): Msg => ({ id, at, text, via: 'chat', ...extra }) as Msg
const hold = (at: string) => ({ answer: { text: 'Looking into it.', at, part: true, interim: true } }) as Partial<Msg>

/**
 * One row per term of `why` in overdueBy: `owed` reaches the reply reminder through that term, and
 * `answered` is the same thread answered after his last message (null where the term is a state the
 * rule never reads as answered: then answeredSince never holds for it).
 */
const WHY_TERMS: Record<string, { at: string; owed: () => OrgThread; answered: (() => OrgThread) | null }> = {
  "t.state === 'new'": { at: day(12, 0), owed: () => thread('new', [ask('tm-1', day(9, 0), 'how deep?')], day(8, 0)), answered: null },
  "t.state === 'working'": { at: day(12, 0), owed: () => thread('working', [ask('tm-1', day(9, 0), 'how deep?')], day(8, 0)), answered: null },
  joinedWaits: {
    at: day(10, 0),
    owed: () => thread('answered', [ask('tm-1', day(9, 0), 'how deep?', { joined: 'recent' } as Partial<Msg>)], day(8, 0)),
    answered: () => thread('answered', [ask('tm-1', day(9, 0), 'how deep?', { joined: 'recent' } as Partial<Msg>)], day(9, 20)),
  },
  heldWaits: {
    at: day(12, 0),
    owed: () => thread('answered', [ask('tm-1', day(9, 0), 'how deep?', hold(day(11, 5))), ask('tm-2', day(9, 5), 'how far apart?')], day(11, 0)),
    answered: () => thread('answered', [ask('tm-1', day(9, 0), 'how deep?', hold(day(9, 2))), ask('tm-2', day(9, 5), 'how far apart?')], day(11, 0)),
  },
  'boxAskWaits(t)': {
    at: day(12, 0),
    owed: () => thread('answered', [ask('tm-1', day(9, 0), 'how deep?', { inBox: true } as Partial<Msg>)], day(8, 0)),
    answered: () => thread('answered', [ask('tm-1', day(9, 0), 'how deep?', { inBox: true } as Partial<Msg>)], day(11, 0)),
  },
}

describe('every term that makes a thread due the reply reminder has a row', () => {
  const overdue = bodyOf(read('src/core/org/thread-view.ts'), 'overdueBy')
  const terms = /const why = ([\s\S]*?) \? 'reply'/.exec(overdue)?.[1].split('||').map((x) => x.trim()) ?? []

  it('the rows are exactly the terms of `why`', () => {
    expect(terms.length).toBeGreaterThan(0)
    expect(terms.sort()).toEqual(Object.keys(WHY_TERMS).sort())
  })

  for (const [term, row] of Object.entries(WHY_TERMS)) {
    it(`${term}: its owed shape is due; answered after his last message it is not, and no sentence says it is owed`, () => {
      const now = Date.parse(row.at)
      const owed = row.owed()
      expect(threadOverdue(owed, now)?.why, term).toBe('reply')
      expect(threadsDueRecheck([owed], now).length, term).toBe(1)
      if (!row.answered) {
        expect(answeredSince(owed)).toBe(false)
        return
      }
      const t = row.answered()
      expect(answeredSince(t), term).toBe(true)
      expect(threadOverdue(t, now), term).toBeNull()
      expect(threadsDueRecheck([t], now + 24 * 3600_000), term).toEqual([])
    })
  }
})

/** One row per sentence of threadRecheckBody: words of it to find it by, and the overdue and switch that reach it. */
const SENTENCES: Record<string, { o: Partial<ThreadOverdue>; kept: boolean }> = {
  'waits on him with nothing new since': { o: { why: 'needs' }, kept: false },
  'only your holding words so far': { o: { why: 'reply', holding: true }, kept: false },
  'Answer it now; its line': { o: { why: 'reply', unanswered: true }, kept: true },
  'unchanged since': { o: { why: 'reply' }, kept: true },
  'Answer it now: thread_update': { o: { why: 'reply', unanswered: true }, kept: false },
  'with nothing new since ${ago}; he does not see it': { o: { why: 'reply' }, kept: false },
}

describe('every sentence of the reminder has a row', () => {
  const src = read('src/core/org/thread-recheck.ts')
  const start = src.indexOf('export function threadRecheckBody')
  const end = start + bodyOf(src.slice(start), 'threadRecheckBody').length
  const lines = sourceLiterals(src).filter((l) => l.start > start && l.start < end && l.quote === '`' && l.body.startsWith('- ${t.id}'))

  it('each sentence of threadRecheckBody matches exactly one row, and each row one sentence', () => {
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.length).toBe(Object.keys(SENTENCES).length)
    for (const l of lines) expect(Object.keys(SENTENCES).filter((k) => l.body.includes(k)), l.body).toHaveLength(1)
    for (const k of Object.keys(SENTENCES)) expect(lines.filter((l) => l.body.includes(k)), k).toHaveLength(1)
  })

  const now = Date.parse(day(12, 0))
  const base: ThreadOverdue = { why: 'reply', since: day(9, 0), dueAt: day(9, 30), showAt: day(10, 0), unanswered: false, hisAt: day(9, 0) }
  for (const [words, row] of Object.entries(SENTENCES)) {
    it(`"${words}": said for a thread that owes it, never for one answered after his last message`, () => {
      setThreadsKept(row.kept)
      const o = { ...base, ...row.o }
      const owing = thread('working', [ask('tm-1', day(9, 0), 'how deep?', hold(day(9, 2)))], day(8, 0))
      const plain = words.split('${')[0]
      expect(threadRecheckBody([{ thread: owing, overdue: o }], now)).toContain(plain)
      const t = WHY_TERMS.heldWaits.answered!()
      expect(owesNothingSince(t)).toBe(true)
      const body = threadRecheckBody([{ thread: t, overdue: o }], now)
      expect(body).not.toContain(t.id)
      expect(body).not.toMatch(SAYS_OWED)
    })
  }
})

describe('the rule that decides whether an answered thread owes again reads only the record', () => {
  const src = blankComments(read('src/core/org/answered-since.ts'))
  /** The modules the rule reads: each holds facts of the thread's record, none a task's live state. */
  const RECORD_MODULES = ['./thread-answer-facts.js', './thread-reply-standing.js', './thread-reply-view.js', './thread-summary-content.js']

  it('imports only modules of the thread record (a new import must be judged and listed here)', () => {
    const imports = [...src.matchAll(/^import[^;]*?from '([^']+)'/gm)].map((m) => m[1]!)
    expect(imports.length).toBeGreaterThan(0)
    expect(imports.sort()).toEqual([...RECORD_MODULES].sort())
  })

  it('takes no more than the record: a new parameter (a live reading handed in as a callback) must be judged here first', () => {
    // answeredSince(thread, held?), heldOwed(thread, message), owesNothingSince(thread).
    const limits: [(...a: never[]) => unknown, number][] = [[answeredSince, 2], [heldOwed, 2], [owesNothingSince, 1]]
    for (const [fn, max] of limits) {
      expect(fn.length, fn.name).toBeLessThanOrEqual(max)
      // Function.length stops at the first parameter with a default: count the declared ones too.
      expect(declaredParams(fn), fn.name).toBeLessThanOrEqual(max)
    }
  })

  it('names no live task state: no handed-work lookup, no task list, no status', () => {
    for (const live of [/handed-work-read/, /thread-at-work/, /HandedWork/, /handedWork/i, /\bTask\b/, /\btasks\b/, /user_status/, /\.working\b/, /StampedTask/]) {
      expect(src, String(live)).not.toMatch(live)
    }
  })

  // Every live reading of the handed task: what the task list holds and the lookup built from it.
  const readings: Record<string, { tasks: StampedTask[]; work: HandedWorkOf | undefined }> = {
    'no lookup at all': { tasks: [], work: undefined },
    unknown: { tasks: [], work: handedWorkOf([]) },
    working: { tasks: teammate('working', at(1, 9, 0)), work: handedWorkOf(teammate('working', at(1, 9, 0))) },
    'stopped before the summary': { tasks: teammate('waiting', at(0, 20, 0)), work: handedWorkOf(teammate('waiting', at(0, 20, 0))) },
    'stopped after the summary': { tasks: teammate('waiting', at(1, 9, 0)), work: handedWorkOf(teammate('waiting', at(1, 9, 0))) },
  }

  it('the answered thread of the replay reads the same in every reader for every live reading of its handed task', () => {
    const t = orchardThread()
    expect(t.messages.some((m) => m.answer?.handedTo?.includes(SUB) && !m.answer.handedSettledAt)).toBe(true)
    const answers = Object.entries(readings).map(([name, { tasks, work }]) => {
      setHandedWorkRead(() => work)
      const now = Date.parse(at(1, 9, 31))
      const later = Date.parse(at(1, 15, 0))
      return [name, {
        overdue: [threadOverdue(t, now, undefined, work), threadOverdue(t, later, undefined, work)],
        due: [threadsDueRecheck([t], now, tasks).length, threadsDueRecheck([t], later, tasks).length],
        pick: [needName(t, now), needName(t, later), resultDue(t, work)],
        heldOwed: t.messages.map((m) => heldOwed(t, m)),
      }] as const
    })
    const [, first] = answers[0]!
    for (const [name, a] of answers) expect(a, name).toEqual(first)
    expect(first.overdue).toEqual([null, null])
    expect(first.due).toEqual([0, 0])
    expect(first.heldOwed.some(Boolean)).toBe(false)
  })
})
