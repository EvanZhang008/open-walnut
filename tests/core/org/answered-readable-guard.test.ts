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
 *     with nothing readable. The real server paths are tests/e2e/thread-answered-readable.test.ts.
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
import { planThreadWrites, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'
import { answeredEmpty, answeredReadable, readableOn } from '../../../src/core/org/thread-answered-readable.js'
import { descriptionOf } from '../../../src/core/org/thread-reply-view.js'
import { emptyThreads, fileMessage, openThread, updateThread, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 11, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const WORDS = 'Two 300 l compost bins ordered for the north bed'
const on = (v: boolean) => { setReplyIsCard(v); setReplyTag(v); setOneMatter(v) }
afterEach(() => on(false))

/** The node's own subject, working (opened as the status answer opens one: answered, then its state). */
function ownSubject(): ThreadsFile {
  const r = openThread(emptyThreads('lead-1'), { title: 'Compost bins', text: 'Comparing two bin sizes', from: 'node', state: 'answered' }, BY, at(0))
  return updateThread(r.file, r.thread.id, { state: 'working' }, BY, at(1), undefined, { line: true }).file
}
/** His request, being worked on, nothing answered yet. */
function hisRequest(): ThreadsFile {
  const f = fileMessage(emptyThreads('lead-1'), { text: 'which compost bins should we get?', via: 'chat', at: at(0) }).file
  return updateThread(f, f.threads[0].id, { title: 'Compost bins', state: 'working' }, BY, at(1)).file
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

type Door = (f: ThreadsFile, id: string, words: string | undefined) => { file: ThreadsFile; why?: string }
const DOORS: Record<string, Door> = {
  'the status answer\'s line': (f, id, words) => {
    const plan = planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered', ...(words ? { progress: words } : {}) }], [], {}, true)
    return { file: apply(f, plan), why: plan.outcomes[0]?.why }
  },
  'a reply\'s card line (latest only, no part)': (f, id, words) => {
    const line: StatusThreadLine = { id, title: 'Compost bins', state: 'answered', ...(words ? { latest: words } : {}) }
    const plan = planThreadWrites(f, [line], [], {}, false)
    return { file: apply(f, plan), why: plan.outcomes[0]?.why }
  },
  'thread_update': (f, id, words) => {
    try { return { file: updateThread(f, id, { state: 'answered', ...(words ? { latest: words } : {}) }, BY, at(5)).file, why: 'written' } } catch (err) {
      if (!(err instanceof ThreadError)) throw err
      return { file: f, why: err.code }
    }
  },
}

describe('(a) no door leaves a thread answered with nothing to read', () => {
  for (const [door, run] of Object.entries(DOORS)) {
    for (const [kind, make] of [['no request of his', ownSubject], ['his request', hisRequest]] as const) {
      for (const words of [WORDS, undefined]) {
        it(`${door}, ${kind}, ${words ? 'with words' : 'no words'}`, () => {
          on(true)
          const f = make()
          const id = f.threads[0].id
          const { file, why } = run(f, id, words)
          const t = file.threads.find((x) => x.id === id)!
          expect(answeredEmpty(t), `${door} left it answered and empty (${why})`).toBe(false)
          if (!words) {
            // No words: it keeps its state, and the writer hears why.
            expect(t.state).toBe('working')
            expect(['nothing_to_read', 'answer_in_reply']).toContain(why)
          } else if (kind === 'no request of his') {
            // Its words are what he reads.
            expect(t.state).toBe('answered')
            expect(descriptionOf(t)).toBe(WORDS)
          }
        })
      }
    }
  }

  it('a card answered and empty from before the rule stays as it is, and the next words fill it', () => {
    on(true)
    const f0 = ownSubject()
    const id = f0.threads[0].id
    // As an older version wrote it: answered, no description, no answer.
    const f = { ...f0, threads: f0.threads.map((t): OrgThread => ({ ...t, state: 'answered', lineState: undefined })) }
    expect(answeredEmpty(f.threads[0])).toBe(true)
    // A write that moves nothing about it is let through (no migration)...
    expect(updateThread(f, id, { title: 'Compost bins for the north bed' }, BY, at(6)).thread.state).toBe('answered')
    // ...a bare line asks nothing of it...
    expect(planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered' }], [], {}, true).outcomes[0]?.why).not.toBe('nothing_to_read')
    // ...and a line with words gives it its description.
    const after = apply(f, planThreadWrites(f, [{ id, title: 'Compost bins', state: 'answered', progress: WORDS }], [], {}, true))
    expect(descriptionOf(after.threads[0])).toBe(WORDS)
  })

  it('the open route\'s rule: answered needs its reply, needs does not', () => {
    expect('refuse' in answeredReadable(undefined, { state: 'answered', messages: [] }, undefined)).toBe(true)
    expect(answeredReadable(undefined, { state: 'answered', messages: [], reply: 'Vents fitted.' }, undefined)).toEqual({ ok: true })
    expect(answeredReadable(undefined, { state: 'needs', messages: [] }, undefined)).toEqual({ ok: true })
    expect(readableOn({ messages: [{ answer: { text: 'Fitted both vents.' } }] })).toBe(true)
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
const WRITES = /\bstate:\s*'answered'|\.state\s*=\s*'answered'/g

/** Every place under src/ that writes state answered, with its count, and how it meets the rule. */
const LISTED: Record<string, [number, string]> = {
  'src/core/sessions/status-thread-line.ts': [4, 'a line\'s patch: planned past nothingToRead and written by updateThread, which fills or refuses; and nothingToRead\'s own read of the card as the line would leave it'],
  'src/core/org/threads-model.ts': [2, 'updateThread itself (the rule runs before its return) and mergeThreads, which raises a card only with the joined thread\'s words carried in'],
  'src/core/org/threads-store.ts': [1, 'a status answer\'s new subject: opened answered and moved to its own state (working or pending) in the same write, never left answered'],
  'src/core/human-inbox/letter-to-thread.ts': [1, 'opened with its summary (reply) in the same write'],
  'src/core/org/reply-card-decision.ts': [1, 'patchThread: updateThread\'s rule'],
  'src/core/org/thread-answered-check.ts': [1, 'updateThread right after the answers it files under his messages'],
  'src/core/org/held-thread-model.ts': [1, 'written with its reply'],
  'src/core/org/thread-decision-fold.ts': [2, 'a folded card back in his sight: it holds the words it had when it was folded'],
  'src/core/org/thread-ack.ts': [1, 'an acknowledged card shown again: it holds the result he acknowledged'],
  'src/core/org/thread-question.ts': [2, 'a merge\'s state: only with an answer the merging reply gives his message'],
  'src/core/org/thread-one-matter-check.ts': [1, 'the same-matter read\'s input, never stored'],
  'src/core/cloud-chat-outbox.ts': [1, 'a cloud chat entry, not a thread'],
  'src/core/peers/envelope-kit.ts': [1, 'a peer envelope\'s state type, not a thread'],
}

describe('(b) every writer of state answered is listed', () => {
  it('each file under src/ that writes state answered, with its count, is listed with how it meets the rule', () => {
    const found: Record<string, number> = {}
    for (const f of walk('src')) {
      const n = [...code(f).matchAll(WRITES)].length
      if (n) found[f] = n
    }
    const listed = Object.fromEntries(Object.entries(LISTED).map(([f, [n]]) => [f, n]))
    expect(found, 'a new writer of state answered: make it meet src/core/org/thread-answered-readable.ts (updateThread does), then list it here').toEqual(listed)
  })

  it('the doors call the rule: updateThread before it returns, the open route before it opens, the line plan before it plans', () => {
    expect(code('src/core/org/threads-model.ts')).toMatch(/answeredReadable\(cur, next, patch\.latest\)[\s\S]{0,600}return \{ file: replace\(file, next, at\), thread: next \};\n\}/)
    expect(code('src/web/routes/org-threads-v1.ts')).toMatch(/answeredReadable\(undefined, \{ state: input\.state \?\? 'needs'[\s\S]{0,400}joinOnObject/)
    expect(code('src/core/sessions/status-thread-line.ts')).toMatch(/nothingToRead\(t, line\)\) \{ outcomes\.push\(\{ id: t\.id, why: 'nothing_to_read', news: true \}\)/)
  })
})
