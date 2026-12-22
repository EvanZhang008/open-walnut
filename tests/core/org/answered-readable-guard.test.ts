/**
 * Guard, the class (2026-12-11, production): a thread with no request of his (a subject a node opened
 * itself) stood answered in his For your information with no description and no answer to read. Its
 * status line's words went to the latest line only; three older cards were opened answered by the
 * open route with no summary. One rule now (src/core/org/thread-answered-readable.ts): the words of
 * the write that makes a thread answered become its description when it has none readable, a write
 * with no words may not leave it so, and the open route refuses answered with no summary.
 *
 * (a) every door x {his request, none} x {words, no words}, through the code each door runs (the
 *     status answer's line plan, a reply's card line plan, thread_update): no thread is ever answered
 *     with nothing readable. A status answer's line moves state only (status-thread-line.ts
 *     stateOnlyLine): its words are written nowhere, so at that door words are as no words.
 *     The real server paths are tests/e2e/thread-answered-readable.test.ts.
 * (b) every writer of state answered under src/ is listed with how it meets the rule: a new door fails
 *     until it is (scanned as tests/core/org/reply-writers-guard.test.ts scans the reply writers).
 * Invented garden data.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-answered-readable-guard'))

import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { planThreadWrites, setLineWordsCurrent, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'
import { unwrittenRefusals } from '../../../src/core/org/reply-card-told.js'
import { answeredEmpty, answeredReadable, readableOn } from '../../../src/core/org/thread-answered-readable.js'
import { descriptionOf } from '../../../src/core/org/thread-reply-view.js'
import { emptyThreads, fileMessage, openThread, updateThread, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 11, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const WORDS = 'Two 300 l compost bins ordered for the north bed'
const on = (v: boolean) => { setReplyIsCard(v); setReplyTag(v); setOneMatter(v) }
afterEach(() => on(false))

/** The node's own subject, working (opened as the status answer opens one: answered, then its state); `latest`: its latest line. */
function ownSubject(latest?: string): ThreadsFile {
  const r = openThread(emptyThreads('lead-1'), { title: 'Compost bins', text: 'Comparing two bin sizes', from: 'node', state: 'answered' }, BY, at(0))
  return updateThread(r.file, r.thread.id, { state: 'working', ...(latest ? { latest } : {}) }, BY, at(1), undefined, { line: true }).file
}
/** His request, being worked on, nothing answered yet. */
function hisRequest(latest?: string): ThreadsFile {
  const f = fileMessage(emptyThreads('lead-1'), { text: 'which compost bins should we get?', via: 'chat', at: at(0) }).file
  return updateThread(f, f.threads[0].id, { title: 'Compost bins', state: 'working', ...(latest ? { latest } : {}) }, BY, at(1)).file
}
/** As the 4 production cards stand (written before the rule): answered, its opening line only, no description, no answer. */
function legacyEmpty(): ThreadsFile {
  const f = ownSubject()
  const legacy = { ...f, threads: f.threads.map((t): OrgThread => ({ ...t, state: 'answered', lineState: undefined })) }
  expect(answeredEmpty(legacy.threads[0])).toBe(true)
  return legacy
}

/** The plan's writes applied as the store applies them (threads-store.ts writeOwnThreads: a refused write is left out). */
function apply(file: ThreadsFile, plan: ReturnType<typeof planThreadWrites>): ThreadsFile {
  for (const w of plan.writes) {
    for (const p of [w.patch, w.fallback]) {
      if (!p) continue
      try { file = updateThread(file, w.id, p, BY, at(5), undefined, { line: true }).file; break } catch (err) { if (!(err instanceof ThreadError)) throw err }
    }
  }
  return file
}

type State = StatusThreadLine['state']
type Door = (f: ThreadsFile, id: string, state: State, words: string | undefined) => { file: ThreadsFile; why?: string }
const planned = (f: ThreadsFile, line: StatusThreadLine, side: boolean) => {
  const plan = planThreadWrites(f, [line], [], {}, side)
  return { file: apply(f, plan), why: plan.outcomes[0]?.why }
}
const DOORS: Record<string, Door> = {
  'the status answer\'s line': (f, id, state, words) => planned(f, { id, title: 'Compost bins', state, ...(words ? { progress: words } : {}) }, true),
  'a reply\'s card line with summary=': (f, id, state, words) => planned(f, { id, title: 'Compost bins', state, ...(words ? { progress: words } : {}) }, false),
  'a reply\'s card line with latest= only': (f, id, state, words) => planned(f, { id, title: 'Compost bins', state, ...(words ? { latest: words } : {}) }, false),
  // What thread_update sends: its state and its reply (it has no latest line); the op itself on a real server is the e2e test's.
  'thread_update': (f, id, state, words) => {
    if (state === 'done') return { file: f, why: 'no such state' }
    try { return { file: updateThread(f, id, { state: state === 'waiting' ? 'pending' : state, ...(words ? { reply: words } : {}) }, BY, at(5)).file, why: 'written' } } catch (err) {
      if (!(err instanceof ThreadError)) throw err
      return { file: f, why: err.code }
    }
  },
}
const POINTER = 'See my reply above.'
const STATUS = 'the status answer\'s line'

describe('(a) no door leaves a thread answered with nothing to read', () => {
  for (const [door, run] of Object.entries(DOORS)) {
    for (const [kind, make] of [['no request of his', ownSubject], ['his request', hisRequest]] as const) {
      for (const state of ['answered', 'done'] as const) {
        for (const [say, words] of [['words', WORDS], ['no words', undefined], ['words that only point elsewhere', POINTER], ['words equal to its latest line', WORDS]] as const) {
          if (door === 'thread_update' && state === 'done') continue
          it(`${door}, ${kind}, ${state}, ${say}`, () => {
            on(true)
            const f = make(say.startsWith('words equal') ? WORDS : undefined)
            const id = f.threads[0].id
            const { file, why } = run(f, id, state, words)
            const t = file.threads.find((x) => x.id === id)!
            expect(answeredEmpty(t), `${door} left it answered and empty (${why})`).toBe(false)
            // The status answer's words are written nowhere: its line is a state alone.
            if (door === STATUS && say === 'words') expect(descriptionOf(t) ?? '').not.toBe(WORDS)
            if (!words || words === POINTER || door === STATUS) {
              // No words of its own: it keeps its state, and the writer hears why (a done line on the
              // node's own subject closes it, with nothing to read on a closed card's week in Done).
              if (t.closed) expect([state, kind]).toEqual(['done', 'no request of his'])
              else expect(t.state).toBe('working')
              if (!t.closed) expect(['nothing_to_read', 'answer_in_reply', 'words_dropped', 'bad_input']).toContain(why)
              expect(descriptionOf(t) ?? '').not.toMatch(/reply above/)
            } else if (kind === 'his request' ? why !== 'answer_in_reply' : state === 'answered') {
              // Its words are what he reads (a done line on the node's own subject closes it instead; a
              // status line whose words do not answer his waiting message is answer_in_reply).
              expect(t.state).toBe('answered')
              expect(descriptionOf(t)).toBe(WORDS)
            }
          })
        }
      }
    }
  }

  it('a working or waiting line never fills an empty card, nor keeps it in his sight as a result', () => {
    on(true)
    for (const state of ['working', 'waiting'] as const) {
      for (const [door, run] of Object.entries(DOORS)) {
        const f = legacyEmpty()
        const id = f.threads[0].id
        const { file, why } = run(f, id, state, 'Still on it.')
        const t = file.threads.find((x) => x.id === id)!
        // Out of his For your information; its words a result nowhere (a card line's summary= is a
        // working card's own picture, as on any working card).
        expect(t.state, `${door} ${state} (${why})`).not.toBe('answered')
        if (!door.includes('summary=') && door !== 'thread_update') expect(descriptionOf(t), `${door} ${state} (${why})`).toBeUndefined()
      }
    }
  })

  it('a card answered and empty from before the rule (its opening line only) stays as it is, and the next answered words fill it', () => {
    on(true)
    const f = legacyEmpty()
    const id = f.threads[0].id
    // A write that moves nothing about it is let through (no migration)...
    expect(updateThread(f, id, { title: 'Compost bins for the north bed' }, BY, at(6)).thread.state).toBe('answered')
    // ...a bare line asks nothing of it...
    expect(planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered' }], [], {}, true).outcomes[0]?.why).not.toBe('nothing_to_read')
    // ...words that only point elsewhere do not fill it...
    expect(descriptionOf(apply(f, planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered', progress: POINTER }], [], {}, true)).threads[0])).toBeUndefined()
    // ...nor does the status answer's line with words (it writes a state alone)...
    expect(descriptionOf(apply(f, planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered', progress: WORDS }], [], {}, true)).threads[0])).toBeUndefined()
    // ...and a reply's answered card line with words gives it its description.
    const after = apply(f, planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered', progress: WORDS }], [], {}, false))
    expect(descriptionOf(after.threads[0])).toBe(WORDS)
  })

  it('taking a wrong answer off is never refused for leaving the card with nothing to read', () => {
    on(true)
    const f0 = hisRequest()
    const id = f0.threads[0].id
    // Answered by Walnut's answer under his message alone: the one thing on it to read is that answer.
    const f = { ...f0, threads: f0.threads.map((t): OrgThread => ({ ...t, state: 'answered', messages: t.messages.map((m) => ({ ...m, answer: { text: 'Get the 300 l ones.', at: at(2) } })) })) }
    expect(answeredEmpty(f.threads[0])).toBe(false)
    const off = updateThread(f, id, { answer_off: f.threads[0].messages[0].id }, BY, at(4)).thread
    expect(off.state).toBe('working')
    expect(off.messages[0].answer?.text ?? '').toBe('')
  })

  it('words that ask him never fill an empty card: a card line\'s latest= alone goes the asks_him way, the status answer\'s words are written nowhere', () => {
    const ASK = 'Should I order the 300 l bins now?'
    for (const sw of [true, false]) {
      on(sw)
      setLineWordsCurrent(sw)
      for (const [door, line, side, why] of [
        // Its line is a state alone: answered with nothing to read on the node's own subject.
        [STATUS, { progress: ASK }, true, 'nothing_to_read'],
        ['a reply\'s card line with latest= only', { latest: ASK }, false, 'asks_him'],
      ] as const) {
        const f = ownSubject()
        const id = f.threads[0].id
        const plan = planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered', ...line }], [], {}, side)
        const t = apply(f, plan).threads[0]
        expect(plan.outcomes[0]?.why, `${door}, switch ${sw}`).toBe(why)
        expect(plan.asked, `${door}, switch ${sw}`).toEqual(why === 'asks_him' ? [id] : [])
        expect(t.state, `${door}, switch ${sw}`).toBe('working')
        expect(descriptionOf(t) ?? '', `${door}, switch ${sw}`).not.toBe(ASK)
      }
    }
    setLineWordsCurrent(false)
  })

  it('holding words under his request are nothing to read: a bare answered write on it is refused', () => {
    on(true)
    const f0 = hisRequest()
    const id = f0.threads[0].id
    const f = { ...f0, threads: f0.threads.map((t): OrgThread => ({ ...t, messages: t.messages.map((m) => ({ ...m, answer: { text: 'On it, checking sizes.', at: at(2), interim: true as const } })) })) }
    expect(readableOn(f.threads[0])).toBe(false)
    let code: string | undefined
    try { updateThread(f, id, { state: 'answered' }, BY, at(4)) } catch (err) { if (!(err instanceof ThreadError)) throw err; code = err.code }
    expect(code).toBe('nothing_to_read')
    // A real answer under it is something to read.
    expect(readableOn({ messages: [{ answer: { text: 'Get the 300 l ones.' } }] })).toBe(true)
  })

  it('the open rule: answered needs its reply, needs does not', () => {
    expect('refuse' in answeredReadable(undefined, { state: 'answered', messages: [] }, undefined)).toBe(true)
    expect(answeredReadable(undefined, { state: 'answered', messages: [], reply: 'Vents fitted.' }, undefined)).toEqual({ ok: true })
    expect(answeredReadable(undefined, { state: 'needs', messages: [] }, undefined)).toEqual({ ok: true })
    expect(readableOn({ messages: [{ answer: { text: 'Fitted both vents.' } }] })).toBe(true)
  })

  it('nothing_to_read is told whatever threads_line_words_current says', () => {
    const outcomes = [{ id: 'th-0a1b2c3d', why: 'nothing_to_read' as const, news: true }, { id: 'th-0a1b2c3e', why: 'words_dropped' as const, news: true }]
    for (const v of [true, false]) {
      setLineWordsCurrent(v)
      const told = unwrittenRefusals(outcomes).map((r) => r.thread)
      expect(told, `switch ${v}`).toContain('th-0a1b2c3d')
      expect(told.includes('th-0a1b2c3e'), `switch ${v}`).toBe(v)
    }
    setLineWordsCurrent(false)
  })
})

// 2026-12-12, production (build 0c5debea6): a reply opened a subject, wrote only these words (Chinese:
// "working on it, will reply later") and an answered line for it; the card read answered with them.
const HELD: Record<string, string> = { English: 'On it, will report back shortly.', Chinese: '\u6b63\u5728\u5904\u7406\uff0c\u7a0d\u540e\u56de\u590d\u3002' }
// A real result in Chinese (two compost bins ordered, delivered Friday): it still fills the card.
const RESULT_ZH = '\u4e24\u4e2a 300 \u5347\u5806\u80a5\u7bb1\u5df2\u4e0b\u5355\uff0c\u5468\u4e94\u9001\u5230\u3002'
// Results that read like holding words (review r1): "it's working now" (B1), and Chinese "done, details later" (M1).
const RESULTS: Record<string, string> = {
  'a real result in Chinese': RESULT_ZH,
  'English "It\'s working now."': 'It\'s working now.',
  'Chinese "done, details later"': '\u597d\u4e86\uff0c\u7a0d\u540e\u544a\u8bc9\u4f60\u7ed3\u679c',
}
const HELD_DOORS: Record<string, Door> = {
  // The production shape: the reply's own words above its card line (CardTag part).
  'a reply\'s card line under its words': (f, id, state, words) => planned(f, { id, title: 'Compost bins', state, ...(words ? { progress: words, part: true as const } : {}) }, false),
  'the status answer\'s line': DOORS['the status answer\'s line'],
  'a reply\'s card line with summary=': DOORS['a reply\'s card line with summary='],
  'thread_update': DOORS['thread_update'],
}

describe('(a2) words that only hold the work are nothing to read, in English and Chinese, at every door', () => {
  for (const [door, run] of Object.entries(HELD_DOORS)) {
    for (const [kind, make] of [['no request of his', ownSubject], ['his request', hisRequest]] as const) {
      for (const [lang, held] of Object.entries(HELD)) {
        it(`${door}, ${kind}, answered under ${lang} holding words: it keeps its state, and the writer is told`, () => {
          on(true)
          const f = make()
          const id = f.threads[0].id
          const { file, why } = run(f, id, 'answered', held)
          const t = file.threads.find((x) => x.id === id)!
          expect(t.state, `${door} (${why})`).toBe('working')
          expect(descriptionOf(t) ?? '', `${door} (${why})`).not.toBe(held)
          expect(answeredEmpty(t)).toBe(false)
          expect(['nothing_to_read', 'answer_in_reply'], `${door}`).toContain(why)
        })
      }
      for (const [what, result] of Object.entries(RESULTS)) {
        it(`${door}, ${kind}, answered with ${what}: the result is what he reads`, () => {
          on(true)
          const f = make()
          const id = f.threads[0].id
          const { file, why } = run(f, id, 'answered', result)
          const t = file.threads.find((x) => x.id === id)!
          // The status answer's words are written nowhere: its answered line is nothing to read, or under his
          // waiting request belongs in the reply (answer_in_reply).
          if (door === STATUS) {
            expect(t.state, `${door} (${why})`).toBe('working')
            expect(descriptionOf(t) ?? '').not.toBe(result)
            return expect(['nothing_to_read', 'answer_in_reply']).toContain(why)
          }
          expect(t.state, `${door} (${why})`).toBe('answered')
          expect(descriptionOf(t)).toBe(result)
        })
      }
    }
  }

  it('a card that holds only holding words is no result: a bare answered line on it is told, and real words fill it', () => {
    on(true)
    for (const held of Object.values(HELD)) {
      const f0 = ownSubject()
      const id = f0.threads[0].id
      // Written before the rule: a working card whose only words hold the work.
      const f = updateThread(f0, id, { state: 'working', reply: held }, BY, at(2)).file
      expect(readableOn(f.threads[0])).toBe(false)
      expect(planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered' }], [], {}, true).outcomes[0]?.why).toBe('nothing_to_read')
      // Real words come in a reply's card line (a status answer's line writes none).
      const after = apply(f, planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered', progress: RESULT_ZH }], [], {}, false))
      expect(descriptionOf(after.threads[0])).toBe(RESULT_ZH)
      expect(after.threads[0].state).toBe('answered')
    }
  })

  it('a card whose description is a result that reads like holding words still holds something to read', () => {
    on(true)
    // Review r1, B1: read as holding, an unread answered "It's working now." went working on the next line, out of his sight.
    for (const result of Object.values(RESULTS)) {
      const f0 = ownSubject()
      const id = f0.threads[0].id
      const f = updateThread(f0, id, { state: 'answered', reply: result }, BY, at(2)).file
      expect(readableOn(f.threads[0]), result).toBe(true)
      expect(answeredEmpty(f.threads[0]), result).toBe(false)
    }
  })

  it('an answered line under holding words over a card that holds a result keeps that result and goes answered', () => {
    on(true)
    for (const held of Object.values(HELD)) {
      const f0 = ownSubject()
      const id = f0.threads[0].id
      const f = updateThread(f0, id, { reply: WORDS }, BY, at(2)).file
      const t = apply(f, planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered', progress: held, part: true }], [], {}, false)).threads[0]
      expect(t.state).toBe('answered')
      expect(descriptionOf(t)).toBe(WORDS)
    }
  })
})

const ROOT = path.resolve(__dirname, '../../..')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
// A file that handles threads (review r1 of 2026-12-11, B m2: the scan counted only literal 'answered'),
// the store's plain facts (threads-model-facts.ts: its states) included.
const THREADISH = /\bOrgThread\b|threads-model(?:-facts)?\.js|threads-store\.js|\bThreadPatch\b/
// A write of a state: `state: <value>` in an object, or `.state = <value>`. Every value counts (a
// literal 'answered', TARGET[...], o.state, a state read from a request body) but a literal of another
// state, which writes no answered, and a type.
const WRITES = /(?<![\w.?])state\??:\s*([^,}\n;)]+)|\.state\s*=(?!=)\s*([^;\n]+)/g
// A literal of another state (or of another kind of state: a delivery, a ledger), alone or as a ternary of two.
const OTHER = /^\s*(['"])(?!answered\1)[a-z]*\1(\s+as\s+\w+)?\s*$|^[^'"]*\?\s*'(?!answered')[a-z]*'\s*:\s*'(?!answered')[a-z]*'\s*$/
const TYPE = /^\s*([A-Z]\w*(\s*=|$)|\(|string|OrgThread|Thread[A-Z]\w*|ThreadState|Exclude<|Extract<|typeof|boolean|number|undefined|z\.|readonly|Record<|NonNullable<|LedgerState|DeliveryState|S\b|\w+\[['"]state['"]\]|'[a-z]+'\s*\|)/
// A file that writes the literal anywhere counts, threads or not: a new door need not import the types.
const LITERAL = /\bstate:\s*'answered'|\.state\s*=\s*'answered'/
// The shorthand write `{ state }`, `{ state, ... }`, `{ ..., state }` (review r2, minor 4: linePatch writes so): a
// bare `state` in an object literal, found by its enclosing bracket (a call's arguments, an array, a
// template's `${state}`, a destructuring or an import are no write). Quoted words are left out first
// (an op's description lists "state" among its arguments).
function shorthandWrites(src: string): string[] {
  const c = src.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")
  const out: string[] = []
  for (const m of c.matchAll(/(?<=[{,]\s*)state(?=\s*[,}])/g)) {
    let i = m.index - 1
    for (let depth = 0; i >= 0; i--) {
      if (')]}'.includes(c[i])) depth++
      else if ('([{'.includes(c[i])) { if (!depth) break; depth-- }
    }
    if (c[i] !== '{' || c[i - 1] === '$') continue
    let j = m.index
    for (let depth = 0; j < c.length; j++) {
      if ('([{'.includes(c[j])) depth++
      else if (')]}'.includes(c[j])) { if (!depth) break; depth-- }
    }
    if (/\b(const|let|var|import|export)\s*$/.test(c.slice(Math.max(0, i - 12), i))) continue
    if (/^\s*(=(?![=>])|\)\s*=>|\)\s*[:{]|:\s*[A-Z{]|from\b)/.test(c.slice(j + 1, j + 16))) continue
    out.push('state')
  }
  return out
}
const writesOf = (f: string) => [...[...code(f).matchAll(WRITES)].map((m) => (m[1] ?? m[2]).trim()), ...shorthandWrites(code(f))].filter((v) => !OTHER.test(v) && !TYPE.test(v))

/** Every file under src/ that handles threads and writes a state that can be answered, with its count, and how it meets the rule. */
const LISTED: Record<string, [number, string]> = {
  'src/core/cloud-chat-outbox.ts': [1, 'a cloud chat entry\'s state, not a thread'],
  'src/core/human-inbox/letter-to-thread.ts': [2, 'opened with its summary in the same write (openNodeThreadChecks\' rule); and the receipt\'s copy of the thread\'s state'],
  'src/core/org/card-line-below.ts': [2, 'a line for a thread another node holds: its state (or none, an unread answer kept) handed to patchThread, so updateThread\'s rule'],
  'src/core/org/held-thread-model.ts': [1, 'written with its reply'],
  'src/core/org/held-threads.ts': [1, 'a held ledger entry\'s state (LedgerState), not a thread'],
  'src/core/org/line-threads.ts': [1, 'a line as the status answer gives it, written through the line plan (readablePlan)'],
  'src/core/org/recent-work.ts': [2, 'a recent work line\'s copy of the state, never stored'],
  'src/core/org/reply-card-decision.ts': [1, 'patchThread: updateThread\'s rule; a nothing_to_read there leaves the old card and the decision opens'],
  'src/core/org/reply-card.ts': [1, 'a card line, written through the line plan (readablePlan)'],
  'src/core/org/thread-ack-outcome.ts': [1, 'the user\'s state read from a stored row, never written to a thread'],
  'src/core/org/thread-ack.ts': [1, 'an acknowledged card shown again: it holds the result he acknowledged'],
  'src/core/org/organize/merge.action.ts': [1, 'the state a thread held before his Apply of an Organize merge, remembered to be put back with the words it had (thread-audit-merge.ts keepState)'],
  'src/core/org/thread-audit-merge.ts': [1, 'the state a thread held before a merge, put back with the words it had (keepState)'],
  'src/core/org/thread-audit-rules.ts': [1, 'a finding\'s copy of the thread, never stored'],
  'src/core/org/thread-capture.ts': [5, 'a capture of the threads for a report, never stored'],
  'src/core/org/thread-closed-by.ts': [2, 'a reopen\'s state from the state it had (its words kept), and a patch with its state left out'],
  'src/core/org/thread-decision-fold.ts': [2, 'a folded card back in his sight: it holds the words it had when it was folded'],
  'src/core/org/thread-merged-record.ts': [2, 'a merged thread\'s record, with no messages, never shown as a card'],
  'src/core/org/thread-one-matter-check.ts': [3, 'the same-matter read\'s input and verdict, never stored'],
  'src/core/org/thread-one-object-join.ts': [1, 'a join patch: always its words (reply), through updateThread'],
  'src/core/org/thread-question.ts': [2, 'a merge\'s state: only with an answer the merging reply gives his message'],
  'src/core/org/thread-recheck.ts': [1, 'prose in a string, no write'],
  'src/core/org/thread-reply-rows.ts': [1, 'a reply row\'s view, never stored'],
  'src/core/org/threads-held.ts': [1, 'a held row, never stored'],
  'src/core/org/threads-model.ts': [14, 'updateThread itself (the rule runs before its return: patch.state, a reopen, a hidden card with new words), the normalizer, openThread (whose callers check: openNodeThreadChecks), mergeThreads, which raises a card only with the joined words carried in, and boxActOn, whose state is ackOwedState\'s (working or pending, never answered); and answeredWith, a decision set aside whose line\'s words are filed under his message at that turn\'s end; and a merged card\'s needs left off one he asked about, read by the merge alone'],
  'src/core/org/threads-store.ts': [5, 'openNodeThreadChecks (the rule\'s open half) and its model read; a status answer\'s new subject, opened answered and moved to its own state in the same write, answered only with something to read (writeOwnThreads checks answeredEmpty, else working), and the refused record of that answered write (nothing_to_read, never written)'],
  'src/core/org/act-reply-read.ts': [1, 'the line shape the Done check reads a whole reply under his act as (threads_settle_seen_own), never a write of a card'],
  'src/core/sessions/status-thread-line.ts': [7, 'a line\'s patch (TARGET, the done path, linePatch\'s shorthand `{ state }`), checked by readablePlan, where it fills or refuses; readablePlan\'s own read of the state the patch leaves; and a done line\'s close of a card his reaction is on (threads_settle_seen_own, reactedOnItsCard), answered with its answers read, through updateThread'],
  'src/core/sessions/status-thread-split.ts': [2, 'a status answer line as parsed, written through the line plan'],
  'src/core/sessions/status-threads.ts': [4, 'the status question\'s rows and words, never stored; the status answer\'s parsed lines, written through the line plan (their state alone); and a task\'s report state'],
  'src/core/user-status-sync.ts': [2, 'a task\'s user state and a sign-in state, not a thread'],
  'src/ops/org-answer-shapes.ts': [1, 'an op answer\'s row, never stored'],
  'src/ops/org-threads.ts': [1, 'prose in an op description, no write'],
  'src/web/routes/org-threads-v1.ts': [2, 'the open and PATCH bodies\' state, checked by openNodeThreadChecks and updateThread; and a task\'s report state in an answer'],
}

describe('(b) every writer of state answered is listed', () => {
  it('each file under src/ that handles threads and writes a state that may be answered, with its count, is listed with how it meets the rule', () => {
    const found: Record<string, number> = {}
    for (const f of walk('src')) {
      if (!THREADISH.test(code(f)) && !LITERAL.test(code(f))) continue
      const n = writesOf(f).length
      if (n) found[f] = n
    }
    const listed = Object.fromEntries(Object.entries(LISTED).map(([f, [n]]) => [f, n]))
    expect(found, 'a new writer of a thread state: make it meet src/core/org/thread-answered-readable.ts (updateThread and the open checks do), then list it here').toEqual(listed)
  })

  it('the scan counts a shorthand `{ state }` write, and no argument, destructuring, template or quoted word', () => {
    expect(shorthandWrites('const p: ThreadPatch = { state, ...(w ? { reply: w } : {}) }')).toHaveLength(1)
    expect(shorthandWrites('out.push({ id, title, state })')).toHaveLength(1)
    expect(shorthandWrites('write({ title,\n  state,\n  at })')).toHaveLength(1)
    expect(shorthandWrites('const { state } = t; const { id, state: s } = u')).toHaveLength(0)
    expect(shorthandWrites('keeps(t, state, x); [a, state]; `${state}`; \'ids, state, offset\'')).toHaveLength(0)
    expect(shorthandWrites('function f({ state }: Line) { return 1 }; const g = ({ state }) => state')).toHaveLength(0)
  })

  it('the doors call the rule: updateThread before it returns, every open by a node before it opens, the line plan before it plans', () => {
    expect(code('src/core/org/threads-model.ts')).toMatch(/'refuse' in answeredReadable\(cur, next, undefined\)\) throw new ThreadError\('nothing_to_read'[\s\S]{0,80}\n  return \{ file: replace\(file, next, at\), thread: next \};\n\}/)
    expect(code('src/core/org/threads-store.ts')).toMatch(/export async function openNodeThreadChecks\([^\n]*\n[\s\S]{0,400}'refuse' in answeredReadable\(undefined, \{ state: input\.state \?\? 'needs'/)
    expect(code('src/core/org/threads-store.ts')).toMatch(/export async function openNodeThread\([^\n]*\n  const \{[^}]*\} = await openNodeThreadChecks\(/)
    // A status line's new subject stays answered only with something to read, checked at run time by the store (writeOwnThreads), never by type alone.
    expect(code('src/core/org/threads-store.ts')).toMatch(/export interface OwnThreadOpen \{ title: string; text: string; state: ThreadState; reply\?: string \}/)
    expect(code('src/core/org/threads-store.ts')).toMatch(/const empty = o\.state === 'answered' && answeredEmpty\(r\.thread\);\n        if \(empty\) refused\.push\(\{ id: r\.thread\.id, patch: \{ state: 'answered' \}, code: 'nothing_to_read'/)
    expect(code('src/core/sessions/status-thread-line.ts')).toMatch(/const plan = readablePlan\(t, line, [^\n]*\n    if \(plan === 'nothing_to_read'\) \{ outcomes\.push\(\{ id: t\.id, why: 'nothing_to_read', news: true \}\)/)
  })
})

// (c) Every open through a door that runs openNodeThreadChecks (openNodeThread, POST threads/open,
// thread_create, and a test's own helper around one), in src/ and tests/: one that passes state answered
// passes its reply (2026-12-12: the refusal at open broke the opens that gave text alone, found only by a
// full run; a new one is caught here). An open whose state is not a literal is the refusal's own to judge.
// A path built by a helper (`${threadsPath()}/open`) is the same door (2026-12-12: thread-layers.test.ts slipped past).
const OPEN_DOOR = /\bopenNodeThread(?:Checks)?\s*\(|\/threads\/open\b|\}\/open\b|(['"])thread_create\1\s*,/g
const OPENS_ANSWERED = /(["']?)\bstate\1\s*:\s*(['"])answered\2/
const GIVES_REPLY = /(["']?)\breply\1\s*[:,}]/
/** The call that holds the door at `at`: its own parentheses, or the call a URL or an op's name is an argument of. */
function callAt(c: string, at: number): { at: number; text: string } {
  const own = /^[\w.]+\s*\(/.exec(c.slice(at))
  let i = own ? at + own[0].length - 1 : -1
  for (let d = 0, k = at - 1; !own && k >= 0; k--) {
    if (')]}'.includes(c[k])) d++
    else if ('([{'.includes(c[k])) { if (!d && c[k] === '(') { i = k; break } if (d) d-- }
  }
  if (i < 0) return { at, text: '' }
  let j = i + 1
  for (let d = 0; j < c.length; j++) {
    if ('([{'.includes(c[j])) d++
    else if (')]}'.includes(c[j])) { if (!d) break; d-- }
  }
  return { at: i, text: c.slice(i, j + 1) }
}
/** A test's own helpers around a door (`function name(`, `const name = (...) =>`), by name, with the file they are in. */
function openHelpers(files: Array<[string, string]>): Map<string, string> {
  const out = new Map<string, string>()
  for (const [f, c] of files) {
    const lines = c.split('\n')
    lines.forEach((line, i) => {
      const m = /^(\s*)(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)\s*[(<]|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:\(|\w+\s*=>))/.exec(line)
      if (!m) return
      const indent = m[1].length
      let end = i + 1
      while (end < lines.length && (!lines[end].trim() || lines[end].search(/\S/) > indent)) end++
      if (end < lines.length && lines[end].search(/\S/) === indent && /^\s*[})]/.test(lines[end])) end++
      const body = lines.slice(i, end).join('\n')
      if ([...body.matchAll(OPEN_DOOR)].length) out.set((m[2] ?? m[3])!, f)
    })
  }
  return out
}
/** A door in raw text, comments and all: a file without one opens nothing through a door. */
const RAW_DOOR = /openNodeThread|\/open\b|(['"])thread_create\1/
/** Comments out, their lines kept, so a hit names its line. */
const uncommented = (c: string) => c.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, '')).replace(/^\s*\/\/.*$/gm, '')
/**
 * The files that can hold such an open, comments out: those with a door, and those naming a test's
 * helper around one (a helper is only ever in a file with a door). The rest are never read as code:
 * the scan read all of src/ and tests/ (15,000 files, 146 MB) that way and compiled a pattern for each
 * helper in each, 10 s of the test's 15 s timeout at load 78 (2026-12-20, failed once in a land).
 */
function mayOpen(raw: Array<[string, string]>): Array<[string, string]> {
  const doors = raw.filter(([, c]) => RAW_DOOR.test(c)).map(([f, c]): [string, string] => [f, uncommented(c)])
  // A helper reaches a file only through an import from its file: one pattern of those files, one
  // pass over each text (a search per helper per file cost 5 s of its own).
  const helpers = [...openHelpers(doors.filter(([f]) => f.startsWith('tests/')))]
  if (!helpers.length) return doors
  const from = new RegExp(`from\\s*['"][^'"]*/(?:${[...new Set(helpers.map(([, at]) => path.basename(at).replace(/\.tsx?$/, '')))].join('|')})(?:\\.js|\\.ts)?['"]`)
  const imports = (c: string) => from.test(c) && helpers.some(([name]) => c.includes(name))
  return [...doors, ...raw.filter(([, c]) => !RAW_DOOR.test(c) && imports(c)).map(([f, c]): [string, string] => [f, uncommented(c)])]
}
/** `file:line` of every open through a door that passes state answered and no reply. */
function answeredOpensWithoutReply(files: Array<[string, string]>): string[] {
  const helpers = openHelpers(files.filter(([f]) => f.startsWith('tests/')))
  const out: string[] = []
  for (const [f, c] of files) {
    const mine = [...helpers].filter(([name, at]) => at === f || c.includes(name) && new RegExp(`import\\s*(?:type\\s*)?\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"][^'"]*/${path.basename(at).replace(/\.tsx?$/, '')}(?:\\.js|\\.ts)?['"]`).test(c)).map(([name]) => name)
    const doors = mine.length ? new RegExp(`${OPEN_DOOR.source}|\\b(?:${mine.join('|')})\\s*\\(`, 'g') : OPEN_DOOR
    const seen = new Set<number>()
    for (const m of c.matchAll(doors)) {
      // A helper's own declaration is no call of it.
      if (/\bfunction\s+$/.test(c.slice(Math.max(0, m.index - 12), m.index))) continue
      const call = callAt(c, m.index)
      if (seen.has(call.at) || !OPENS_ANSWERED.test(call.text) || GIVES_REPLY.test(call.text)) continue
      seen.add(call.at)
      out.push(`${f}:${c.slice(0, call.at).split('\n').length}`)
    }
  }
  return out
}

describe('(c) every open of state answered passes its reply', () => {
  it('no open in src/ or tests/ through a door of openNodeThreadChecks passes state answered without reply', () => {
    // This file's own examples are strings for the scan, not opens.
    const self = path.relative(ROOT, __filename)
    const raw = [...walk('src'), ...walk('tests')].filter((f) => f !== self).map((f): [string, string] => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')])
    const files = mayOpen(raw)
    // The scan's cost is the files it reads as code: a few in a hundred of the tree, never all of it.
    expect(files.length, 'files read as code').toBeLessThan(raw.length / 10)
    expect(answeredOpensWithoutReply(files), 'an open of state answered with no reply is refused at every door (openNodeThreadChecks): give it its reply, readable on its own').toEqual([])
  })

  it('the scan finds such an open however it is made, and lets one with its reply through', () => {
    const scan = (src: string, more: Array<[string, string]> = []) => answeredOpensWithoutReply([['tests/x.test.ts', src], ...more])
    expect(scan("await openNodeThread(id, { title: 'Hose', text: 'Fixed.', from: 'node', state: 'answered' }, by)")).toEqual(['tests/x.test.ts:1'])
    expect(scan("await api('POST', `/tasks/${id}/threads/open`, {\n  title: 'Hose',\n  state: 'answered',\n})")).toEqual(['tests/x.test.ts:1'])
    expect(scan("await run('thread_create', { title: 'Hose', \"state\": \"answered\" })")).toEqual(['tests/x.test.ts:1'])
    expect(scan("await api('POST', `${threadsPath()}/open`, { title: 'Hose', from: 'node', state: 'answered' }, sid)")).toEqual(['tests/x.test.ts:1'])
    expect(scan("const open = (s: string) => openNodeThread(id, { title: 'Hose', state: s })\nopen('x')\nawait open2()\nawait open({ state: 'answered' })")).toEqual(['tests/x.test.ts:4'])
    expect(scan("import { nodeThread } from './helpers.js'\nawait nodeThread({ state: 'answered' })", [['tests/helpers.ts', "export async function nodeThread(o: X) {\n  return post(`/api/v1/tasks/1/threads/open`, o)\n}"]])).toEqual(['tests/x.test.ts:2'])
    expect(scan("await openNodeThread(id, { title: 'Hose', state: 'answered', reply: 'The hose is fixed.' }, by)\nawait openNodeThread(id, { title: 'Hose', state: 'answered', reply }, by)")).toEqual([])
    expect(scan("await openNodeThread(id, { title: 'Hose', state: 'needs' }, by)\nupdateThread(f, id, { state: 'answered' }, by, at)")).toEqual([])
    expect(scan("async function lead(r: R, state: 'answered' | 'working') {\n  return post(r, `/x/threads/open`, { state: 'answered', reply: 'Handed on.' })\n}")).toEqual([])
  })

  it('the files left out could hold no such open: no door, and no helper around one named', () => {
    const helper: [string, string] = ['tests/helpers.ts', "export async function nodeThread(o: X) {\n  return post(`/api/v1/tasks/1/threads/open`, o)\n}"]
    const raw: Array<[string, string]> = [
      helper,
      ['tests/a.test.ts', "import { nodeThread } from './helpers.js'\nawait nodeThread({ state: 'answered' })"],
      ['tests/b.test.ts', "await openNodeThread(id, { title: 'Hose', state: 'answered' }, by)"],
      ['tests/c.test.ts', "await run('thread_create', { title: 'Hose', state: 'answered' })"],
      ['src/d.ts', "export const a = 1 // a word about threads that opens nothing"],
    ]
    expect(mayOpen(raw).map(([f]) => f).sort()).toEqual(['tests/a.test.ts', 'tests/b.test.ts', 'tests/c.test.ts', 'tests/helpers.ts'])
    // The same answer from the files kept as from the whole list.
    expect(answeredOpensWithoutReply(mayOpen(raw)).sort()).toEqual(answeredOpensWithoutReply(raw.map(([f, c]) => [f, uncommented(c)])).sort())
    expect(answeredOpensWithoutReply(mayOpen(raw)).sort()).toEqual(['tests/a.test.ts:2', 'tests/b.test.ts:1', 'tests/c.test.ts:1'])
  })
})
