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
 *  - Several taken at once (2026-12-16 review: a newer report asking another decision dropped the
 *    first, a second take overwrote it): every case is run on a report holding two taken decisions
 *    and must keep both (KEEPS: a new case fails until it says how), and nothing under src/ but
 *    ask-taken-report.ts writes `ask_taken` by hand.
 *  - The rule itself, pure.
 *
 * Invented garden data.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-taken-writers-guard'))

import { takenAskHeld } from '../../../src/core/org/ask-taken.js'
import { askTakenOf, takenAskedAt, takenAskedBack, takenAsksOf, takenOff, withTakenAskBack, withTakenCarried, withoutOwnAsk } from '../../../src/core/org/ask-taken-report.js'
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
    { what: 'the turn-end status answer (saveStatusAnswer)', case: 'carries', re: /updateTaskRaw\(taskId, \(cur\) => \(\{ status_report: withoutAnswered\(withoutTaken\(withTakenCarried\(stored, cur\.status_report, prev\), over\?\.q\.id, over\?\.over\), answersOf\(cur\)\), \.\.\.askSnoozeCarried\(cur, report\), \.\.\.held\(cur, stored\) \}\)/ },
  ],
  'src/core/sessions/report-set.ts': [
    { what: 'task_report_set and PUT /tasks/:id/report (saveTaskReport), his own too', case: 'carries', re: /updateTaskRaw\(task\.id, \(cur\) => \(\{ status_report: withoutAnswered\(withoutTaken\(withTakenCarried\(stored, cur\.status_report, task\.status_report\), over\?\.q\.id, over\?\.over\), answersOf\(cur\)\), \.\.\.askSnoozeCarried\(cur, report\), \.\.\.held\(cur, stored\) \}\)/ },
    { what: 'the mark that he answered the card the report points at, set or taken off again (markCardAnswerTold): only on the stored pointer', case: 'keeps the stored report', re: /status_report: \{ \.\.\.r, decision_owner: \{ \.\.\.pointer, [^\n]*told_at: / },
    { what: 'the pointer to a task whose ask changed (movePointer): only while the stored pointer is the one read', case: 'keeps the stored report', re: /JSON\.stringify\(r\.decision_owner\) !== was\) return null;[^{}]*\{ status_report: \{ \.\.\.r, same_as: to\.taskId, decision_owner: to \}/ },
    { what: 'changeReportAsk: his answer on another card ends the question, or it is asked again as it was once he takes that back', case: 'carries', re: /const r = cur\.status_report, report = [^\n]*next\(r\) : null;\s*return report \? \{ status_report: withTakenCarried\(report, r\), \.\.\.heldAfterReport\(cur\.result_report, r, report, false\) \} : null;/ },
  ],
  'src/core/org/ask-named-again.ts': [
    { what: 'an older question its task says is one he answered is over by that answer: off the stored report by its id, the others stay (answeredByIts)', case: 'keeps the stored report', re: /status_report: withoutTaken\(cur\.status_report, one\.id, \{ why, at, asked: askFieldsOf\(one\.asked\) \}\)/ },
    { what: 'the report asks one of the taken questions again, by its id: that one comes back, the others stay, and the one it asked goes beside (reportNow)', case: 'asks it again', re: /withTakenAskBack\(rest as StatusReport, back, at\)[^\n]*\n\s*return \{ status_report: own \? takenOff\(asks, withoutTaken\(r, one\.id\), '', at\) : asks,/ },
    { what: 'the task says its question is that older one: the stored report, under that id, with the others it keeps (reportNow)', case: 'keeps the stored report', re: /status_report: \{ \.\.\.stampSaidDecision\(\{ \.\.\.withoutTaken\(r, one\.id\), ask_id: one\.id,/ },
  ],
  'src/core/sessions/ask-answer.ts': [
    { what: 'an answer given for him takes the one question it is to off the stored report, by its id, and keeps its record on the answer (prepareAskAnswer)', case: 'keeps the stored report', re: /waited \? \{ \.\.\.answer, waited \} : answer;[\s\S]*?\(waited \? \{ status_report: withoutTaken\(cur\.status_report!, answer\.askId\) \} : \{\}\)/ },
  ],
  'src/core/sessions/owed-to-user.ts': [
    { what: 'a refused close: each question the report asked beside its own on no card is the hold\'s to ask, off the stored report by its id once the hold has it (leftToHold)', case: 'keeps the stored report', re: /next\.result_report \? \{ result_report: next\.result_report, status_report: withoutTaken\(out\.status_report \?\? r!, q\.ask_id\) \} : out;/ },
  ],
  'src/core/sessions/ask-withdraw.ts': [
    { what: 'that answer taken back: the stored report keeps the question again (withdrawAskAnswer)', case: 'keeps the stored report', re: /waited && cur\.phase !== 'COMPLETE' && cur\.status_report \? \{ status_report: takenAgain\(cur\.status_report, waited\) \}/ },
  ],
  'src/core/org/thread-report-ask.ts': [
    { what: 'askTakenBack: one taken ask asked again on the report it was taken from, the ones his word settled taken off, the others kept', case: 'asks it again', re: /status_report: takenAskedBack\(now, back, settled, / },
    { what: 'askNowOnThread: a card takes the ask off the stored report, under the id the card holds when its words alone found it', case: 'takes', re: /const asked = asCard\(cur\.status_report\);\s*return \{ status_report: takenOff\(stampSaidDecision\(withoutOwnAsk\(asked\), asked\), asked, held\.id, / },
    { what: 'tellApart: the stored report with one more card\'s question that is not its own (ask_apart)', case: 'keeps the stored report', re: /read = newOnCard\(cur\.status_report, q, since\), next = read && 'apart' in read \? read\.apart : undefined;[^{}]*return next && next !== cur\.status_report \? \{ status_report: next \} : null/ },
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

  it('an answer he took back while the write was made is not remembered again as his answer', () => {
    const asked = { id: 'ask-hose01', ask: 'Which hose reaches the far trough?' }, over = { why: 'You answered this on "The trough".', at: AT }
    const seen = { state: 'working', at: AT, last_ask: { ...asked, over } } as never, next = { ...(seen as object), next: 'Roll out the hoses' } as never
    const back = { state: 'working', at: AT, last_ask: asked } as never
    expect(withTakenCarried(next, back, seen).last_ask).toEqual(asked)
    expect(withTakenCarried(next, seen, seen).last_ask?.over).toEqual(over)
    expect(withTakenCarried({ ...(next as object), last_ask: { ...asked, over: { ...over, at: '2027-01-01T09:00:00.000Z' } } } as never, back, seen).last_ask?.over).toBeDefined()
  })

  it('a report that spread the stored one (an own write kept, the report before kept) keeps it, stamped', () => {
    const spread = { ...stored, at: NEWER }
    expect(takenAskedAt(withTakenCarried(spread, stored))).toBe(AT)
  })

  it('a report that asks the same decision itself drops it: its own door takes it again', () => {
    const says: Record<string, StatusReport> = {
      'the same ask again': { ...asked, at: NEWER },
      'the same ask pointed at another task (its words)': { state: 'needs', at: NEWER, ask: ASK, same_as: 'task-other' } as StatusReport,
      'the same ask handed a node above it': { state: 'waiting', at: NEWER, handed_ask: { request: 'rq-0a0a0a0a', taskId: 'task-lead', ask: ASK } } as StatusReport,
    }
    for (const [what, r] of Object.entries(says)) {
      expect(askTakenOf(withTakenCarried(r, stored)), what).toBeNull()
      expect(askTakenOf(withTakenCarried({ ...r, ask_taken: askTakenOf(stored) } as StatusReport, stored)), `${what}, spread`).toBeNull()
    }
  })

  it('a report that says it asks another decision keeps it, marked with when that one was asked (2026-12-16 review)', () => {
    const says: Record<string, StatusReport> = {
      'its own ask': { state: 'needs', at: NEWER, ask: 'Shall I order more compost: yes or no?' } as StatusReport,
      'a kindless ask': { state: 'needs', at: NEWER, kindless_ask: true } as StatusReport,
      "another task's ask": { state: 'waiting', at: NEWER, same_as: 'task-other' } as StatusReport,
      'an ask handed a node above it': { state: 'waiting', at: NEWER, same_as_request: 'rq-0a0a0a0a' } as StatusReport,
    }
    for (const [what, r] of Object.entries(says)) {
      for (const next of [r, { ...r, ask_taken: askTakenOf(stored) } as StatusReport]) {
        const kept = withTakenCarried(next, stored)
        expect(askTakenOf(kept), what).toMatchObject({ thread: 'th-c0ffee01', asked_at: AT, next_at: NEWER })
        // While it says what it asks, the taken one waits: one ask at a time.
        expect(takenAskHeld(taskOf(kept), [card({ state: 'pending' })]), what).toBe('asks')
      }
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
    // A report made before the ask came back that asks a question of its own keeps it waiting (2026-12-16 review);
    // one that asks that same question again drops it: it asks it itself.
    const own = { state: 'needs', at: NEWER, ask: 'Shall I order more compost: yes or no?' } as StatusReport
    expect(askTakenOf(withTakenCarried(own, back, stored))).toMatchObject({ thread: 'th-c0ffee01', next_at: NEWER })
    expect(askTakenOf(withTakenCarried({ ...asked, at: NEWER }, back, stored))).toBeNull()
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

/** A report with two taken decisions: the leeks (taken first), then the compost (taken after it was asked). */
const COMPOST = 'Shall I order two bags of compost now, or none until spring?'
const askedB = { state: 'needs', at: '2026-12-15T10:30:00.000Z', ask: COMPOST, ask_id: 'ask-c0mp0st', ask_options: [{ label: 'Two bags now' }, { label: 'None until spring' }] } as StatusReport
const two = takenOff(withoutOwnAsk({ ...askedB, ask_taken: askTakenOf(stored) } as StatusReport), { ...askedB, ask_taken: askTakenOf(stored) } as StatusReport, 'th-c0ffee02', '2026-12-15T10:35:00.000Z')
const threadsOf = (r: StatusReport) => takenAsksOf(r).map((e) => e.thread)
const LATER = '2026-12-15T10:50:00.000Z'
const hedge = { state: 'needs', at: LATER, ask: 'Shall the hedge be cut back to one metre this week?' } as StatusReport

/** Each case, run on `two`: the reports it may write, and the taken decisions each must still hold. */
const KEEPS: Record<Case, () => Array<{ what: string; out: StatusReport; holds: string[] }>> = {
  carries: () => [
    { what: 'a report asking nothing', out: withTakenCarried(working, two), holds: ['th-c0ffee01', 'th-c0ffee02'] },
    { what: 'his own report', out: withTakenCarried({ ...working, by: 'human' } as StatusReport, two), holds: ['th-c0ffee01', 'th-c0ffee02'] },
    { what: 'a report asking a third decision', out: withTakenCarried({ state: 'needs', at: NEWER, ask: 'Shall the hedge be cut back to one metre this week?' } as StatusReport, two), holds: ['th-c0ffee01', 'th-c0ffee02'] },
    { what: 'a report asking the leeks again (that one is its own again)', out: withTakenCarried({ ...asked, at: NEWER }, two), holds: ['th-c0ffee02'] },
    { what: 'a take of its own beside them', out: withTakenCarried(takenOff(withoutOwnAsk(hedge), hedge, 'th-c0ffee03', LATER), two), holds: ['th-c0ffee01', 'th-c0ffee02', 'th-c0ffee03'] },
    { what: 'a report made before one came back meanwhile', out: withTakenCarried(working, withTakenAskBack(two), two), holds: ['th-c0ffee01', 'th-c0ffee02'] },
  ],
  'keeps the stored report': () => [{ what: 'a spread with a mark', out: { ...two, next: 'Water the beds' } as StatusReport, holds: ['th-c0ffee01', 'th-c0ffee02'] }],
  takes: () => {
    const third = { ...withoutOwnAsk(two), state: 'needs', ask: hedge.ask, at: LATER } as StatusReport
    return [{ what: 'a third take', out: takenOff(withoutOwnAsk(third), third, 'th-c0ffee03', LATER), holds: ['th-c0ffee01', 'th-c0ffee02', 'th-c0ffee03'] }]
  },
  'asks it again': () => {
    const [a, b] = takenAsksOf(two)
    return [
      { what: 'the oldest asked again', out: takenAskedBack(two, a!, [], NEWER), holds: ['th-c0ffee02'] },
      { what: 'the newest asked again', out: takenAskedBack(two, b!, [], NEWER), holds: ['th-c0ffee01'] },
      { what: 'the oldest settled by his word', out: takenAskedBack(two, null, [a!], NEWER), holds: ['th-c0ffee02'] },
    ]
  },
}

describe('several taken decisions: every writer keeps each one', () => {
  it('the report holds both, the newest where an older build reads it', () => {
    expect(threadsOf(two)).toEqual(['th-c0ffee01', 'th-c0ffee02'])
    expect(askTakenOf(two)).toMatchObject({ thread: 'th-c0ffee02', ask: { ask: COMPOST, ask_taken: { thread: 'th-c0ffee01', ask: { ask: ASK } } } })
    // The leeks were asked before the compost: his input after that answers the compost, not the leeks.
    expect(takenAsksOf(two)[0]).toMatchObject({ asked_at: AT, next_at: askedB.at })
  })

  it('each listed case keeps every taken decision it does not ask or settle', () => {
    const cases = new Set(Object.values(WRITES).flat().map((w) => w.case))
    for (const c of cases) {
      expect(KEEPS[c], `case "${c}": say how it keeps several taken decisions`).toBeTypeOf('function')
      for (const k of KEEPS[c]()) expect(threadsOf(k.out), `${c}: ${k.what}`).toEqual(k.holds)
    }
  })

  /** Every hand write of `ask_taken` under src/ (a key, an assignment, a delete), outside the one module that owns it. */
  function handWrites(extra: Record<string, string> = {}): string[] {
    const files = Object.fromEntries(srcFiles(path.join(ROOT, 'src')).map((f) => [path.relative(ROOT, f).split(path.sep).join('/'), readFileSync(f, 'utf8')]))
    return Object.entries({ ...files, ...extra })
      .filter(([rel, text]) => rel !== 'src/core/org/ask-taken-report.ts' && /\bask_taken\s*(?::|=(?!=))|delete\s+[\w.?]*\bask_taken\b/.test(code(text)))
      .map(([rel]) => rel)
  }

  it('nothing but ask-taken-report.ts writes ask_taken by hand', () => {
    expect(handWrites()).toEqual([])
    expect(handWrites({ 'src/core/garden-drop.ts': 'export const drop = (r) => ({ ...r, ask_taken: undefined })' })).toEqual(['src/core/garden-drop.ts'])
    expect(handWrites({ 'src/core/garden-drop.ts': 'export function drop(r) { delete r.ask_taken; return r }' })).toEqual(['src/core/garden-drop.ts'])
    // A read is no write.
    expect(handWrites({ 'src/core/garden-read.ts': 'export const has = (r) => !!(r as { ask_taken?: unknown }).ask_taken' })).toEqual([])
  })
})
