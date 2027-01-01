/**
 * What a session writes itself with task_report_set is its turn's report, as written: the status
 * answer of that same turn never replaces its state or its words (src/core/sessions/own-ask-write.ts
 * ownWriteOfTurn). A question in the turn's chat text (no buttons) can read as a needs ask, and must not
 * be stored over a waiting the session set itself with task_report_set. The same class on an ask's detail
 * is covered by own-ask-survives-turn-end.test.ts.
 *
 * The class: every report a turn end stores goes through saveStatusAnswer (status-question.ts), which
 * checks for the turn's own write before it derives anything from the answer; the ratchet below fails
 * when another file stores a status_report, or when the turn-end writer derives before that check.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-write-of-turn'))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { keepAskOnThread } from '../../src/core/org/thread-report-ask.js'
import { fileThreadMessage, readThreads } from '../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { reportOfChange, setTaskReport } from '../../src/core/sessions/report-set.js'
import { OWN_WRITE_STANDS_MS, ownWriteOfTurn } from '../../src/core/sessions/own-ask-write.js'
import { noteTurnEnd, resetTurnEnds } from '../../src/core/sessions/turn-ends.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import type { StatusReport } from '../../src/core/user-status.js'

const ROOT = path.resolve(__dirname, '../..')
const iso = (ms: number) => new Date(ms).toISOString()
const SID = '3b4c5d6e-7f80-4912-a3b4-c5d6e7f8091a'
const WAIT = { state: 'waiting', waiting_kind: 'outside', waiting_on: 'The glue on the lighthouse model has to dry before the lamp goes on' }
// "Fit the lamp once the glue is dry, ok?": a chat question that reads as a needs ask.
const CHAT_ASK = '\u80f6\u6c34\u5e72\u540e\u88c5\u4e0a\u706f\uff0c\u53ef\u4ee5\u5417\uff1f'

describe('the status answer of the turn that wrote its own report keeps that report as written', () => {
  let id = ''
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    id = (await addTask({ title: 'Build the lighthouse model', project: 'Workshop' })).task.id
    await createSessionRecord(SID, id, 'Workshop', WALNUT_HOME)
  })
  afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

  /** A turn that began 60 s before `end` and wrote `change` itself 20 s before it ended. `end` a moment
   *  ahead, so the phase set here is no later move the report must leave alone (report-phase.ts). */
  const ownWrite = async (change: Record<string, unknown>, end: number, o: { prevEnd?: boolean } = {}) => {
    resetTurnEnds()
    if (o.prevEnd !== false) noteTurnEnd(SID, end - 60_000)
    await updateTaskRaw(id, { phase: 'IN_PROGRESS', status_report: undefined }, { source: 'test' })
    await updateSessionRecord(SID, { process_status: 'running' })
    await setTaskReport(id, change, { taskId: id, sessionId: SID, title: 'Build the lighthouse model' } as never, end - 20_000)
    await updateSessionRecord(SID, { process_status: 'idle' })
    noteTurnEnd(SID, end)
  }
  const needsAnswer = (end: number): StatusReport => ({ state: 'needs', ask: CHAT_ASK, now: 'The lamp is ready to be fitted', at: iso(end + 3_000) })
  const stored = async () => (await getTask(id)).status_report!

  it('a waiting it wrote stays waiting, in its words, when the answer reads a needs ask from the chat', async () => {
    const end = Date.now() + 1_000
    await ownWrite(WAIT, end)
    expect(await applyStatusAnswer(id, SID, needsAnswer(end), end)).toBe(true)
    const r = await stored()
    expect(r).toMatchObject({ state: 'waiting', waiting_kind: 'outside', waiting_on: WAIT.waiting_on, session_id: SID, turn_ended_at: iso(end) })
    expect(r.ask).toBeUndefined()
    expect(r.own_write_at).toBe(iso(end - 20_000))
    // Only what the write never gives comes from the answer: where it stands now, and the turn-end stamps.
    expect(r.now).toBe('The lamp is ready to be fitted')
    expect(r.rule).toBeDefined()
    // The phase follows the write, not the answer: a wait outside parks it.
    expect((await getTask(id)).phase).toBe('WAITING')
  })

  it('a working it wrote stays working with its next, over a waiting answer', async () => {
    const end = Date.now() + 1_000
    await ownWrite({ state: 'working', next: 'I compare the three paint samples' }, end)
    expect(await applyStatusAnswer(id, SID, { state: 'waiting', waiting_kind: 'other', waiting_on: 'samples', next: 'Something else', at: iso(end + 3_000) }, end)).toBe(true)
    expect(await stored()).toMatchObject({ state: 'working', next: 'I compare the three paint samples' })
    expect((await stored()).waiting_on).toBeUndefined()
  })

  it('the same turn asked again (the reconcile loop) still keeps it', async () => {
    const end = Date.now() + 1_000
    await ownWrite(WAIT, end)
    await applyStatusAnswer(id, SID, needsAnswer(end), end)
    expect(await applyStatusAnswer(id, SID, needsAnswer(end + 30_000), end)).toBe(true)
    expect(await stored()).toMatchObject({ state: 'waiting', waiting_on: WAIT.waiting_on })
  })

  it('a watch asked mid-turn after the write keeps it too', async () => {
    const end = Date.now() + 1_000
    resetTurnEnds()
    noteTurnEnd(SID, end - 60_000)
    await updateTaskRaw(id, { phase: 'IN_PROGRESS', status_report: undefined }, { source: 'test' })
    await setTaskReport(id, WAIT, { taskId: id, sessionId: SID, title: 'Build the lighthouse model' } as never, end - 20_000)
    expect(await applyStatusAnswer(id, SID, needsAnswer(end - 10_000), end, { midTurn: true, askedAtMs: end - 10_000 })).toBe(true)
    expect(await stored()).toMatchObject({ state: 'waiting', waiting_on: WAIT.waiting_on })
  })

  it('the next turn\'s answer replaces it', async () => {
    const end = Date.now() + 1_000
    await ownWrite(WAIT, end)
    await applyStatusAnswer(id, SID, needsAnswer(end), end)
    const later = end + 30_000
    noteTurnEnd(SID, later)
    expect(await applyStatusAnswer(id, SID, { state: 'working', now: 'The glue is dry; I fit the lamp', at: iso(later + 3_000) }, later)).toBe(true)
    const r = await stored()
    expect(r.state).toBe('working')
    expect(r.waiting_on).toBeUndefined()
    expect(r.own_write_at).toBeUndefined()
  })

  it('the next turn\'s answer replaces it even when that turn\'s bound is read too wide', async () => {
    const end = Date.now() + 1_000
    await ownWrite(WAIT, end)
    await applyStatusAnswer(id, SID, needsAnswer(end), end)
    // A restart lost the turn ends: the next turn's answer knows no bound at all.
    resetTurnEnds()
    const later = end + 30_000
    expect(await applyStatusAnswer(id, SID, { state: 'working', now: 'The glue is dry; I fit the lamp', at: iso(later + 3_000) }, later)).toBe(true)
    expect((await stored()).state).toBe('working')
  })

  it('with no turn end known (the session\'s first turn) the write stands', async () => {
    const end = Date.now() + 1_000
    await ownWrite(WAIT, end, { prevEnd: false })
    expect(await applyStatusAnswer(id, SID, needsAnswer(end), end)).toBe(true)
    expect((await stored()).state).toBe('waiting')
  })

  it('a report another task set is no own write: the turn\'s answer replaces it as before', async () => {
    const end = Date.now() + 1_000
    resetTurnEnds()
    noteTurnEnd(SID, end - 60_000)
    await updateTaskRaw(id, { phase: 'IN_PROGRESS', status_report: undefined }, { source: 'test' })
    const lead = (await addTask({ title: 'Lead', project: 'Workshop' })).task.id
    await setTaskReport(id, WAIT, { taskId: lead, sessionId: 'lead-session', title: 'Lead' } as never, end - 20_000)
    noteTurnEnd(SID, end)
    expect(await applyStatusAnswer(id, SID, { state: 'working', now: 'Fitting the lamp', at: iso(end + 3_000) }, end)).toBe(true)
    expect((await stored()).state).toBe('working')
  })
})

describe('a question it wrote itself, answered on its card before that turn ended', () => {
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs()
  })
  afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await refreshPromptInputs() })

  // Pressed or in words, a question back too: an act on the question. Words in the chat are none, and with no words it waits as before.
  it.each([
    ['an option', 'follow-up', 'Larch', 'working'], ['a question back', 'follow-up', 'Which of them is cheaper?', 'working'],
    ['words in the chat', 'chat', 'Which of them is cheaper?', 'needs'], ['nothing', null, '', 'needs'],
  ] as const)('%s: the turn is then where its own words say (%#)', async (what, via, text, state) => {
    const sid = `3b4c5d6e-7f80-4912-a3b4-${what.length.toString().padStart(12, '0')}`, end = Date.now() + 1_000, at = (s: number) => iso(end - s * 1_000)
    const id = (await addTask({ title: `Build the gate, ${what}`, project: 'Garden' })).task.id
    await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
    resetTurnEnds(); noteTurnEnd(sid, end - 60_000)
    await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true }, { source: 'test' })
    const card = (await fileThreadMessage(id, { text: 'How is the gate?', via: 'chat', at: at(50), sid } as never)).thread.id
    await setTaskReport(id, { state: 'needs', ask: 'Larch or oak for the gate?', ask_kind: 'single', ask_options: ['Larch', 'Oak'], next: 'I build it.', user_kind: 'user_own', user_kind_why: 'The gate is theirs' }, { taskId: id, sessionId: sid, title: 'Build the gate' } as never, end - 20_000)
    const asked = (await getTask(id))!
    await updateTaskRaw(id, { user_status: { state: 'needs', source: 'session', at: at(20), ask: asked.status_report!.ask, actions: [{ id: asked.status_report!.ask_id, kind: 'ask', summary: asked.status_report!.ask, options: [{ id: 'o1', label: 'Larch' }, { id: 'o2', label: 'Oak' }] }] } } as never, { source: 'test' })
    await keepAskOnThread((await getTask(id))! as never)
    const on = (await readThreads(id)).threads.find((t) => t.reportAsk?.id === asked.status_report!.ask_id)
    expect(on?.id).toBe(card)
    if (via) await fileThreadMessage(id, { text, via, at: at(10), key: 'k-1', ...(via === 'follow-up' ? { threadId: card, answers: { ask_id: asked.status_report!.ask_id } } : { sid }) } as never)
    noteTurnEnd(sid, end)
    expect(await applyStatusAnswer(id, sid, { state: 'working', now: 'Sawing the posts', at: iso(end + 3_000) }, end)).toBe(true)
    expect((await getTask(id)).status_report!.state).toBe(state)
  })
})

describe('ownWriteOfTurn', () => {
  const own = reportOfChange(WAIT, 'self', undefined, Date.parse('2026-01-05T10:00:00Z'))
  const mine: StatusReport = { ...own, session_id: SID }
  it('stamps only the session\'s own write', () => {
    expect(own.own_write_at).toBe('2026-01-05T10:00:00.000Z')
    expect(reportOfChange(WAIT, 'task:t-lead', 'Lead', 0).own_write_at).toBeUndefined()
    expect(reportOfChange(WAIT, 'human', undefined, 0).own_write_at).toBeUndefined()
  })
  const W = Date.parse('2026-01-05T10:00:00Z')
  const END = W + 20_000
  it('is the turn\'s own write only for its own session, written after the turn before it ended', () => {
    expect(ownWriteOfTurn(mine, SID, { sid: SID, since: '2026-01-05T09:59:00.000Z' }, END)).toBe(true)
    expect(ownWriteOfTurn(mine, SID, { sid: SID }, END)).toBe(true)
    expect(ownWriteOfTurn(mine, SID, { sid: SID, since: '2026-01-05T10:00:30.000Z' }, END)).toBe(false)
    expect(ownWriteOfTurn(mine, 'another-session', { sid: 'another-session' }, END)).toBe(false)
    const { own_write_at: _w, ...answer } = mine
    expect(ownWriteOfTurn(answer, SID, { sid: SID }, END)).toBe(false)
    expect(ownWriteOfTurn(undefined, SID, { sid: SID }, END)).toBe(false)
  })

  it('is over once it is hours old: a turn whose background work never stops has no end to bound it', () => {
    const wrote = Date.parse('2026-01-06T06:00:00.000Z')
    const own = { state: 'working', at: new Date(wrote).toISOString(), turn_ended_at: new Date(wrote).toISOString(), own_write_at: new Date(wrote).toISOString(), session_id: 'garden' } as never
    expect(ownWriteOfTurn(own, 'garden', { sid: 'garden' }, wrote + OWN_WRITE_STANDS_MS - 1)).toBe(true)
    expect(ownWriteOfTurn(own, 'garden', { sid: 'garden' }, wrote + OWN_WRITE_STANDS_MS)).toBe(false)
  })

  it('once a turn end answered it, only that same turn asked again keeps it, whatever the bound says', () => {
    const kept: StatusReport = { ...mine, turn_ended_at: new Date(END).toISOString() }
    expect(ownWriteOfTurn(kept, SID, { sid: SID }, END)).toBe(true)
    expect(ownWriteOfTurn(kept, SID, { sid: SID }, END + 3_000)).toBe(true)
    // A later turn with its bound read too wide (none, or one before the write): the write is over.
    expect(ownWriteOfTurn(kept, SID, { sid: SID }, END + 60_000)).toBe(false)
    expect(ownWriteOfTurn(kept, SID, { sid: SID, since: '2026-01-05T09:59:00.000Z' }, END + 60_000)).toBe(false)
  })
})

describe('every turn-end report keeps the turn\'s own write (ratchet)', () => {
  const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const walk = (dir: string): string[] => fss.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : []
  })
  /** Writers of task.status_report other than the turn-end writer, and why none of them replaces an own write. */
  const OTHER_WRITERS: Record<string, string> = {
  'src/core/org/ask-named-again.ts': 'asks again, on the stored report, a question it asked before, by the id the next report names: that report is stored by its door',
    'src/core/sessions/report-set.ts': 'task_report_set itself: the explicit write, which stamps own_write_at for the session\'s own call',
    'src/core/org/thread-report-ask.ts': 'only takes an ask off the stored report once a thread of the task carries that decision, and brings back that ask on the same report once the card stops asking (askTakenBack): every other field, own_write_at too, stays as stored',
    'src/core/sessions/ask-answer.ts': 'only takes the question answered for him off the ones the stored report keeps beside its own: every other field stays as stored',
    'src/core/sessions/owed-to-user.ts': 'only takes the questions a refused close keeps off those same ones: every other field stays as stored',
    'src/core/sessions/ask-withdraw.ts': 'only puts that question back among them once the answer is taken back',
  }
  const TURN_END_WRITER = 'src/core/sessions/status-question.ts'

  it('no other file stores a status_report', () => {
    const writers = walk(path.join(ROOT, 'src'))
      .filter((f) => /(?<![.\w])status_report\s*:|[{,]\s*status_report\s*[,}]/.test(code(fss.readFileSync(f, 'utf8'))))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/')).sort()
    expect(writers).toEqual([TURN_END_WRITER, ...Object.keys(OTHER_WRITERS)].sort())
  })

  it('the turn-end writer checks for the turn\'s own write before it derives a report from the answer, and before it writes', () => {
    const text = code(fss.readFileSync(path.join(ROOT, TURN_END_WRITER), 'utf8'))
    const save = text.indexOf('async function saveStatusAnswer(')
    const body = text.slice(save)
    const check = body.indexOf('if (ownWriteOfTurn(prev, sessionId, bound, turnEndedMs)')
    const derive = body.indexOf('await turnEndReport(')
    const write = body.search(/updateTaskRaw\(\s*taskId,\s*(?:\(cur\) => \(\s*)?\{\s*status_report/)
    expect(save).toBeGreaterThan(0)
    expect(check).toBeGreaterThan(0)
    expect(derive).toBeGreaterThan(check)
    expect(write).toBeGreaterThan(derive)
    // Nothing runs on the report between the two branches' end and the write, but for the older question kept beside it (ask-beside-ask.ts).
    const joined = body.indexOf('report = derived;')
    expect(body.slice(joined, write).replace(/\s+/g, ' ').trim()).toBe("report = derived; } let newerMeanwhile = false; const { cardForBeside, keptBeside } = await import('../org/ask-beside-ask.js'); const beside = derive.beside ? keptBeside(current, report, prev!) : null, stored = beside ?? report; const { endsBeside, heldWith } = await import('./report-set.js'); const over = endsBeside(settled, derive.close ?? {}, `task:${taskId}`), held = await heldWith(current, prev, over); const wrote = await")
    // The older question's card is put up only after the report was taken: one kept out leaves no card behind.
    expect(body.indexOf('cardForBeside(current')).toBeGreaterThan(body.indexOf('if (newerMeanwhile) return false;'))
    // Every derivation of the answer (the own ask kept, a handed ask, the gate) lives in turnEndReport, never beside the check.
    const between = body.slice(0, write)
    for (const step of ['keepOwnAskWrite(', 'admitTurnEndAsk(', 'handedReport(', 'askOnNeedsThread(', 'withOpenQuestion(', 'askStamped(', 'stampSaidDecision(']) expect(between).not.toContain(step)
  })
})
