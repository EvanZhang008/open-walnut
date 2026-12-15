/**
 * The class guard of a taken ask lost by a newer report (src/core/org/ask-taken-report.ts
 * withTakenCarried; 2026-12-15 review: after a card of the task's own session took the question, the
 * session's next status answer said what it worked on and asked nothing; that report held no
 * `ask_taken`, so when the card then left needs without his answer nothing asked the decision).
 *
 * The rule: every write of a task's report either carries the taken ask over (withTakenCarried, read
 * against the report as stored inside the write), keeps the stored report whole (a spread of it), or
 * is the take or the ask-again itself. A newer report that says itself what it asks drops it; his
 * own carries it; his word since the ask was asked still answers it, whichever report carries it.
 * Each writer passes the report it read too, so an ask asked again meanwhile is not lost.
 *
 *  - The writers: every `status_report` write under src/ (the shape the eight ratchets over report
 *    writers find, e.g. tests/core/own-write-of-turn.test.ts), counted per file, is listed in WRITES
 *    with its case, and each case's text is found in that file. A new writer, or a new write in a
 *    listed file, fails until it names its case.
 *  - The rule itself, pure.
 *
 * Invented garden data.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-taken-writers-guard'))

import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { takenAskHeld } from '../../../src/core/org/ask-taken.js'
import { askTakenOf, takenAskedAt, takenOff, withTakenAskBack, withTakenCarried, withoutOwnAsk } from '../../../src/core/org/ask-taken-report.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { StatusReport } from '../../../src/core/user-status.js'

const ROOT = path.resolve(__dirname, '../../..')
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
/**
 * A write of a task's report, as the ratchets over report writers find one; a type annotation
 * (`status_report: StatusReport | null`, `status_report: Task['status_report']`) is no write.
 */
const WRITE = /(?<![.\w])status_report\s*:(?!\s*[A-Z][\w.]*(?:[<[]|\s*[|;,}\n]))|[{,]\s*status_report\s*[,}]/g

type Case = 'carries' | 'keeps the stored report' | 'takes' | 'asks it again'
/** Every write of a task's report under src/, per file, with its case and the text that makes it. */
const WRITES: Record<string, Array<{ what: string; case: Case; re: RegExp }>> = {
  'src/core/sessions/status-question.ts': [
    { what: 'the turn-end status answer (saveStatusAnswer)', case: 'carries', re: /updateTaskRaw\(taskId, \(cur\) => \(\{ status_report: withTakenCarried\(report, cur\.status_report, prev\) \}\)/ },
  ],
  'src/core/sessions/report-set.ts': [
    { what: 'task_report_set and PUT /tasks/:id/report (saveTaskReport), his own too', case: 'carries', re: /updateTaskRaw\(task\.id, \(cur\) => \(\{ status_report: withTakenCarried\(report, cur\.status_report, task\.status_report\) \}\)/ },
    { what: 'the card read kept with the ask (keepReportRead): only on a report that asks', case: 'keeps the stored report', re: /const r = cur\.status_report;\s*return reportIsDoorCard\(r\)[^\n]*\{ status_report: \{ \.\.\.r, ask_read: mark \} \}/ },
  ],
  'src/core/org/thread-report-ask.ts': [
    { what: 'askTakenBack: the taken ask asked again on the report it was taken from', case: 'asks it again', re: /status_report: withTakenAskBack\(now\)/ },
    { what: 'askNowOnThread: a card takes the ask off the stored report', case: 'takes', re: /status_report: takenOff\(stampSaidDecision\(withoutOwnAsk\(cur\.status_report\), cur\.status_report\), cur\.status_report, held\.id, / },
  ],
}

function srcFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? srcFiles(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}
/** What the guard says about the writes it reads: each file's count and cases as listed. `extra`: files planted in memory. */
function unlisted(extra: Record<string, string> = {}): string[] {
  const files = Object.fromEntries(srcFiles(path.join(ROOT, 'src')).map((f) => [path.relative(ROOT, f).split(path.sep).join('/'), readFileSync(f, 'utf8')]))
  const out: string[] = []
  const found = new Set<string>()
  for (const [rel, text] of Object.entries({ ...files, ...extra })) {
    const c = code(text)
    const n = [...c.matchAll(WRITE)].length
    if (!n) continue
    found.add(rel)
    const listed = WRITES[rel]
    if (!listed || listed.length !== n) { out.push(`${rel}: ${n} write(s) of a task's report, ${listed?.length ?? 0} listed: say how each keeps the ask a card took (withTakenCarried inside the write, or a spread of the stored report)`); continue }
    for (const w of listed) if (!w.re.test(c)) out.push(`${rel}: ${w.what}: its case "${w.case}" is not in the source`)
  }
  for (const rel of Object.keys(WRITES)) if (!found.has(rel)) out.push(`${rel}: listed, but writes no report any more`)
  return out
}

describe('every write of a task\'s report keeps the ask a card took', () => {
  it('the writes read from the source are the ones listed, each with its case', () => {
    expect(unlisted()).toEqual([])
  })

  it('a new writer with no case fails', () => {
    const planted = { 'src/core/garden-report.ts': 'export async function x(id){ await updateTaskRaw(id, { status_report: { state: "working", at: "now" } }) }' }
    expect(unlisted(planted)).toEqual([expect.stringContaining('src/core/garden-report.ts: 1 write(s) of a task\'s report, 0 listed')])
  })

  it('a second write in a listed file fails too', () => {
    const rel = 'src/core/sessions/status-question.ts'
    const planted = { [rel]: `${readFileSync(path.join(ROOT, rel), 'utf8')}\nexport async function y(id){ await updateTaskRaw(id, { status_report: { state: 'working', at: 'now' } }) }\n` }
    expect(unlisted(planted)).toEqual([expect.stringContaining(`${rel}: 2 write(s) of a task's report, 1 listed`)])
  })

  it('a type annotation is no write; a write beside it still counts', () => {
    const types = { 'src/core/garden-types.ts': "export interface Bed { status_report: StatusReport | null; old: { status_report: Task['status_report'] }; p: { status_report: Partial<StatusReport> } }" }
    expect(unlisted(types)).toEqual([])
    const both = { 'src/core/garden-types.ts': `${types['src/core/garden-types.ts']}\nexport const clear = (id) => updateTaskRaw(id, { status_report: null })\n` }
    expect(unlisted(both)).toEqual([expect.stringContaining('src/core/garden-types.ts: 1 write(s) of a task\'s report, 0 listed')])
  })
})

const TASK = 'task-garden-1'
const AT = '2026-12-15T10:00:00.000Z'
const TOOK = '2026-12-15T10:05:00.000Z'
const NEWER = '2026-12-15T10:20:00.000Z'
const ASK = 'Which bed do the leeks go in: the south bed or the east bed?'
const asked = { state: 'needs', at: AT, ask: ASK, ask_id: 'ask-1eek5', ask_options: [{ label: 'South bed' }, { label: 'East bed' }] } as StatusReport
const stored = takenOff(withoutOwnAsk(asked), asked, 'th-c0ffee01', TOOK)
const working = { state: 'working', at: NEWER, now: 'Watering the leeks in the cold frame.' } as StatusReport
const taskOf = (r: StatusReport) => ({ id: TASK, phase: 'IN_PROGRESS', status: 'todo', status_report: r }) as never
const card = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-c0ffee01', title: 'Leek bed', titled: true, state: 'needs', askId: 'ask-1eek5', reply: `${ASK} I recommend the south bed.`,
  reply_by: `task:${TASK}`, by: `task:${TASK}`, options: [{ id: 'o1', label: 'South bed' }, { id: 'o2', label: 'East bed' }],
  createdAt: TOOK, updatedAt: TOOK, needsAt: TOOK, messages: [], ...over,
} as OrgThread)

beforeAll(() => setReplyTag(true))
afterAll(() => setReplyTag(false))

describe('the rule: a newer report carries the taken ask while it asks nothing itself', () => {
  it('a report asking nothing carries it, with when it was asked', () => {
    const next = withTakenCarried(working, stored)
    expect(askTakenOf(next)).toEqual({ ...askTakenOf(stored), asked_at: AT })
    expect(takenAskedAt(next)).toBe(AT)
    // Asked again from the newer report: its own words stay, the ask comes back as it was.
    expect(withTakenAskBack(next)).toMatchObject({ ...asked, at: NEWER, now: working.now })
  })

  it('carried again by a later report, it still names when it was asked', () => {
    const later = { ...working, at: '2026-12-15T11:00:00.000Z' }
    expect(takenAskedAt(withTakenCarried(later, withTakenCarried(working, stored)))).toBe(AT)
  })

  it('a report that spread the stored one (an own write kept, the report before kept) keeps it, stamped', () => {
    const spread = { ...stored, at: NEWER }
    expect(takenAskedAt(withTakenCarried(spread, stored))).toBe(AT)
  })

  it('a report that says itself what it asks drops it', () => {
    const says: Record<string, StatusReport> = {
      'its own ask': { state: 'needs', at: NEWER, ask: 'Shall I order more compost: yes or no?' } as StatusReport,
      'the same ask again (its own door takes it again)': { ...asked, at: NEWER },
      'a kindless ask': { state: 'needs', at: NEWER, kindless_ask: true } as StatusReport,
      "another task's ask": { state: 'waiting', at: NEWER, same_as: 'task-other' } as StatusReport,
      'an ask handed a node above it': { state: 'waiting', at: NEWER, same_as_request: 'rq-0a0a0a0a' } as StatusReport,
    }
    for (const [what, r] of Object.entries(says)) {
      expect(askTakenOf(withTakenCarried(r, stored)), what).toBeNull()
      expect(askTakenOf(withTakenCarried({ ...r, ask_taken: askTakenOf(stored) } as StatusReport, stored)), `${what}, spread`).toBeNull()
    }
  })

  it('his own report carries it: it is no answer to the decision (he answers or closes it on the card)', () => {
    const his = { ...working, by: 'human', source_host: 'local' } as StatusReport
    expect(askTakenOf(withTakenCarried(his, stored))).toEqual({ ...askTakenOf(stored), asked_at: AT })
  })

  it('a report made before a derive asked the taken ask again meanwhile carries it as the report it read held it', () => {
    // The writer read `stored`; a derive's askTakenBack then asked it again (same report time); the write meets that.
    const back = withTakenAskBack(stored)
    expect(askTakenOf(back)).toBeNull()
    const next = withTakenCarried(working, back, stored)
    expect(askTakenOf(next)).toEqual({ ...askTakenOf(stored), asked_at: AT })
    // At the next derive with the card out of needs and no word of his, it is asked again: never lost.
    expect(takenAskHeld(taskOf(next), [card({ state: 'pending' })])).toBeNull()
    // Without what the writer read (the old call), the ask was lost.
    expect(askTakenOf(withTakenCarried(working, back))).toBeNull()
  })

  it('a report made after the ask came back (it read the report asking it) carries nothing: it said itself what it asks', () => {
    const back = withTakenAskBack(stored)
    expect(askTakenOf(withTakenCarried(working, back, back))).toBeNull()
    // Another report stored meanwhile (its own time): nothing is taken from what the writer read.
    const other = { ...back, at: '2026-12-15T10:30:00.000Z' }
    expect(askTakenOf(withTakenCarried(working, other, stored))).toBeNull()
    // A report made before the ask came back that asks a question of its own still drops it.
    const own = { state: 'needs', at: NEWER, ask: 'Shall I order more compost: yes or no?' } as StatusReport
    expect(askTakenOf(withTakenCarried(own, back, stored))).toBeNull()
  })

  it('a take of its own (askOnNeedsThread) stands; nothing taken, nothing carried', () => {
    const again = takenOff(withoutOwnAsk({ ...asked, at: NEWER }), { ...asked, at: NEWER }, 'th-c0ffee02', NEWER)
    expect(withTakenCarried(again, stored)).toBe(again)
    expect(withTakenCarried(working, withoutOwnAsk(asked))).toBe(working)
  })

  it('carried, his word since the ask was asked still holds it off; one from before it does not', () => {
    const next = withTakenCarried(working, stored)
    // He answered on the card after the ask, before the newer report: the card left needs on his word.
    const his = card({ state: 'working', messages: [{ id: 'tm-c0ffee01', at: '2026-12-15T10:10:00.000Z', text: 'South bed', via: 'follow-up' } as never] })
    expect(takenAskHeld(taskOf(next), [his])).toBe('his_word')
    const before = card({ state: 'working', messages: [{ id: 'tm-c0ffee02', at: '2026-12-15T09:00:00.000Z', text: 'Plant them out.', via: 'chat' } as never] })
    expect(takenAskHeld(taskOf(next), [before])).toBeNull()
    expect(takenAskHeld(taskOf(next), [card()])).toBe('carried')
  })

  it('data the first build wrote (no asked_at) reads the report\'s own time, as before', () => {
    const { asked_at: _gone, ...old } = askTakenOf(stored)!
    const first = { ...withoutOwnAsk(asked), ask_taken: old } as StatusReport
    expect(takenAskedAt(first)).toBe(AT)
    expect(takenAskedAt(withTakenCarried(working, first))).toBe(AT)
  })
})
