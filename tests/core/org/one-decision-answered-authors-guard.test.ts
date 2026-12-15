/**
 * The class guard of src/core/org/one-decision-answered.ts: only his own answer settles the other
 * cards of a decision (2026-12-15 review: a reply a session sent on a card through the reply route
 * reached threads-store.ts fileThreadMessage with no `writer`, its author kept only as
 * `delivery.by`, and settled the other card of that decision: a decision he never answered was shown
 * nowhere; his stale press settled the other cards of the card's new id the same way).
 *
 *  - Every call of fileThreadMessage under src/ is read from the source and listed here, by file,
 *    with who its author can be. A caller that can carry an author who is not he names its cases in
 *    the settle's tests (the e2e tests/e2e/thread-settle-his-answer-only.test.ts, or a kind of
 *    author below). A new caller, or a new call in a listed file, fails until it is listed.
 *  - The rule (hisAnswerSettles) over every kind of author a filing can carry: only a message he
 *    wrote himself (thread-answer-facts.ts hisOwnMessage) and not a stale press settles; and not one
 *    filed while the request is a browser under automation's or a test run's (the request scope the
 *    send path reads: core/sessions/automated-client.ts, core/test-run.ts), which the reply route
 *    files as his (second review, 2026-12-15).
 *  - A throw inside the settle never refuses the write of his message: his message is kept and the
 *    failure is logged.
 *
 * Invented garden data.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileAfterHisMessage, hisAnswerSettles } from '../../../src/core/org/one-decision-answered.js'
import type { FileMessageInput, FileMessageResult, OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { log } from '../../../src/logging/index.js'
import { withAutomatedClient, type AutomatedClientKind } from '../../../src/core/sessions/automated-client.js'
import { withTestRun } from '../../../src/core/test-run.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const E2E = 'tests/e2e/thread-settle-his-answer-only.test.ts'

/** The kinds of author a filing can carry, each a case of the rule below. */
const AUTHORS = {
  his_chat: { input: {}, message: { via: 'chat' }, settles: true },
  his_follow_up: { input: {}, message: { via: 'follow-up' }, settles: true },
  his_reply_from_a_card_above: { input: {}, message: { via: 'follow-up', delivery: { state: 'pending', at: '2026-12-15T10:00:00.000Z', via: 'lead' } }, settles: true },
  his_reply_marked_human: { input: {}, message: { via: 'follow-up', delivery: { state: 'pending', at: '2026-12-15T10:00:00.000Z', by: 'human' } }, settles: true },
  his_writer_human: { input: { writer: 'human' }, message: { via: 'chat' }, settles: true },
  a_session_reply_from_a_card_above: { input: {}, message: { via: 'follow-up', delivery: { state: 'pending', at: '2026-12-15T10:00:00.000Z', by: 'task:lead' } }, settles: false },
  an_agent_reply_from_a_card_above: { input: {}, message: { via: 'follow-up', delivery: { state: 'pending', at: '2026-12-15T10:00:00.000Z', by: 'agent' } }, settles: false },
  a_task_writer: { input: { writer: 'task:lead' }, message: { via: 'import' }, settles: false },
  an_agent_writer: { input: { writer: 'agent' }, message: { via: 'import' }, settles: false },
  a_session_import_as_his: { input: { writer: 'human' }, message: { via: 'import' }, settles: false },
  a_reply_that_never_went: { input: {}, message: { via: 'follow-up', delivery: { state: 'dropped', at: '2026-12-15T10:00:00.000Z' } }, settles: false },
  his_stale_press: { input: {}, message: { via: 'follow-up', answers: { ask_id: 'ask-old', stale: true } }, settles: false },
  his_press_on_the_current_ask: { input: {}, message: { via: 'follow-up', answers: { ask_id: 'ask-now' } }, settles: true },
  the_same_send_again: { input: {}, message: { via: 'chat' }, duplicate: true, settles: false },
  // Filed as his by the reply route, from a request the server marks as no person.
  a_press_from_a_webdriver_browser: { input: {}, message: { via: 'follow-up', answers: { ask_id: 'ask-now' } }, scope: { automated: 'webdriver' }, settles: false },
  a_press_from_a_headless_browser: { input: {}, message: { via: 'follow-up', answers: { ask_id: 'ask-now' } }, scope: { automated: 'headless' }, settles: false },
  a_press_of_a_test_run: { input: {}, message: { via: 'follow-up', answers: { ask_id: 'ask-now' } }, scope: { testRun: 'garden-check' }, settles: false },
} as const satisfies Record<string, { input: Partial<FileMessageInput>; message: Partial<ThreadMessage>; duplicate?: boolean; scope?: { automated?: AutomatedClientKind; testRun?: string }; settles: boolean }>
type Author = keyof typeof AUTHORS

/**
 * Every file under src/ that calls fileThreadMessage, with its number of calls, who the author can
 * be, and (when that can be other than he) the cases that hold it: e2e titles, or kinds of author above.
 */
const CALLERS: Record<string, { calls: number; author: string; cases?: { e2e?: string[]; authors?: Author[] } }> = {
  'src/core/org/thread-capture.ts': { calls: 3, author: 'he: his own chat words (userWordsOf, only for a person\'s send), on the node, on a task\'s ask thread, or on the node below a card of his' },
  'src/core/org/thread-follow.ts': { calls: 1, author: 'he: his Follow up on a thread that moved, filed where it lives now' },
  'src/core/org/thread-reply.ts': {
    calls: 1, author: 'he, or a session or an agent (the reply route: delivery.by)',
    cases: {
      e2e: ['a session\'s reply on one leaves the other in needs with its buttons', 'a session\'s reply on the needs card leaves the question where it was', 'his stale press (a button the card had since replaced) settles nothing on the other card', 'his own press through the same route settles both',
        'a press with ${mark} on one of two needs cards leaves the other in needs with its buttons', 'a press with ${mark} on the needs card leaves the question where it was'],
      authors: ['his_reply_from_a_card_above', 'a_session_reply_from_a_card_above', 'an_agent_reply_from_a_card_above', 'his_stale_press', 'a_reply_that_never_went', 'a_press_from_a_webdriver_browser', 'a_press_from_a_headless_browser', 'a_press_of_a_test_run'],
    },
  },
  'src/web/routes/org-threads-v1.ts': { calls: 1, author: 'the caller of the route on its own node: he, a session or an agent (writer), filed via import', cases: { authors: ['a_task_writer', 'an_agent_writer', 'a_session_import_as_his'] } },
  'src/core/org/threads-store.ts': { calls: 1, author: 'the same input forwarded to the node a thread moved to: whoever wrote it first', cases: { authors: ['a_session_reply_from_a_card_above', 'a_task_writer'] } },
}

function srcFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? srcFiles(p) : /\.ts$/.test(e.name) ? [p] : []
  })
}
/** The calls of fileThreadMessage in `source` (comments and its own declaration left out). */
function callsIn(source: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  return [...code.matchAll(/(?<![\w$])fileThreadMessage\s*\(/g)].filter((m) => !/function\s*$/.test(code.slice(Math.max(0, m.index - 20), m.index))).length
}
function callers(extra: Record<string, string> = {}): Record<string, number> {
  const out: Record<string, number> = {}
  const files = Object.fromEntries(srcFiles(path.join(ROOT, 'src')).map((f) => [path.relative(ROOT, f), readFileSync(f, 'utf8')]))
  for (const [file, source] of Object.entries({ ...files, ...extra })) {
    const n = callsIn(source)
    if (n) out[file] = n
  }
  return out
}
/** What the guard says about the callers it reads: every one listed with its number of calls, and its cases there. */
function unlisted(found: Record<string, number>): string[] {
  const e2e = readFileSync(path.join(ROOT, E2E), 'utf8')
  const out: string[] = []
  for (const [file, n] of Object.entries(found)) {
    const listed = CALLERS[file]
    if (!listed || listed.calls !== n) { out.push(`${file}: ${n} call(s) of fileThreadMessage not listed: say who the author can be, and give an author who is not he a case in ${E2E} or AUTHORS`); continue }
    for (const title of listed.cases?.e2e ?? []) if (!e2e.includes(title)) out.push(`${file}: no case "${title}" in ${E2E}`)
  }
  for (const file of Object.keys(CALLERS)) if (!found[file]) out.push(`${file}: listed, but calls fileThreadMessage no more`)
  return out
}

describe('every caller of fileThreadMessage is listed with its author and its cases', () => {
  it('the callers read from the source are the ones listed', () => {
    expect(unlisted(callers())).toEqual([])
  })

  it('a caller that can carry an author who is not he names its cases', () => {
    for (const [file, c] of Object.entries(CALLERS)) {
      if (/^he:/.test(c.author)) continue
      expect((c.cases?.e2e?.length ?? 0) + (c.cases?.authors?.length ?? 0), file).toBeGreaterThan(0)
      for (const a of c.cases?.authors ?? []) expect(AUTHORS[a], `${file}: ${a}`).toBeDefined()
    }
  })

  it('a planted new caller fails the guard, naming it', () => {
    const planted = { 'src/core/org/planted-caller.ts': "export const plant = (s: any) => s.fileThreadMessage('lead', { text: 'Water the beans', via: 'import', writer: 'agent', at: '' })" }
    expect(unlisted(callers(planted))).toEqual([expect.stringContaining('src/core/org/planted-caller.ts: 1 call(s) of fileThreadMessage not listed')])
  })
})

const AT = '2026-12-15T10:00:00.000Z'
const needs = (id: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: 'Which bed do the beans go in?', titled: true, ask: 'Which bed do the beans go in?', state: 'needs', askId: 'ask-beans',
  options: [{ id: 'o1', label: 'South bed' }, { id: 'o2', label: 'East bed' }], needsAt: AT, createdAt: AT, updatedAt: AT, by: 'task:lead', messages: [], ...extra,
} as OrgThread)

/** Card a (in needs) answered by a message of `author`, card b asking the same decision id. */
function filing(author: Author): { input: FileMessageInput; r: FileMessageResult; was: OrgThread } {
  const a = AUTHORS[author]
  const was = needs('th-a0a0a0a0')
  const message = { id: 'tm-a0a0a0a1', at: '2026-12-15T11:00:00.000Z', text: 'South bed', ...a.message } as ThreadMessage
  const after: OrgThread = { ...was, state: 'working', options: undefined, messages: [message], updatedAt: message.at }
  const file: ThreadsFile = { version: 1, taskId: 'lead', threads: [after, needs('th-b0b0b0b0')] } as ThreadsFile
  const input = { text: message.text, via: message.via, at: message.at, ...a.input } as FileMessageInput
  return { input, r: { file, thread: after, message, created: false, duplicate: 'duplicate' in a ? a.duplicate : false }, was }
}

/** `fn` inside the request scope the kind of author is filed in (none: a plain request). */
function inScope<T>(author: Author, fn: () => T): T {
  const scope = (AUTHORS[author] as { scope?: { automated?: AutomatedClientKind; testRun?: string } }).scope ?? {}
  return withTestRun(scope.testRun, () => withAutomatedClient(scope.automated, fn))
}

describe('only a message he wrote himself settles the other cards of its decision', () => {
  afterEach(() => vi.restoreAllMocks())
  for (const author of Object.keys(AUTHORS) as Author[]) {
    it(`${author}: ${AUTHORS[author].settles ? 'settles' : 'never settles'} the other card`, () => {
      const { input, r, was } = filing(author)
      expect(inScope(author, () => hisAnswerSettles(input, r))).toBe(AUTHORS[author].settles)
      const other = inScope(author, () => fileAfterHisMessage(input, r, was)).threads.find((t) => t.id === 'th-b0b0b0b0')!
      expect(other.state).toBe(AUTHORS[author].settles ? 'working' : 'needs')
      expect(!!other.options).toBe(!AUTHORS[author].settles)
    })
  }

  it('a throw inside the settle keeps his message stored and logs the failure', () => {
    const warn = vi.spyOn(log.task, 'warn').mockImplementation(() => {})
    const { input, r, was } = filing('his_chat')
    const broken = needs('th-c0c0c0c0')
    Object.defineProperty(broken, 'state', { get() { throw new Error('a broken card') }, enumerable: true })
    const file = { ...r.file, threads: [...r.file.threads, broken] }
    expect(fileAfterHisMessage(input, { ...r, file }, was)).toBe(file)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not settled'), expect.objectContaining({ threadId: r.thread.id, error: 'a broken card' }))
  })
})
