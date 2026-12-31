/**
 * A question that waits for him stays asked while a turn of its task runs that is no answer of his (src/core/asks-through-turn.ts):
 * another task's message, a trigger or a schedule started it. The status of a running turn is Working, and it used to list no
 * question at all, so the card that holds the question read as at work, left the page, and came back when the turn ended.
 * Each case is the order of the events: the task at rest, then the same task with its turn running, its status stored in between.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { childrenByParent, completeStatusFacts, statusOf, type StatusFacts } from '../../src/core/user-status-sync.js'
import { exactWords } from '../../src/core/same-ask.js'
import { setAskThreads } from '../../src/core/org/keeps-threads.js'
import { setOneCard } from '../../src/core/org/one-card.js'
import { withHeldAsk } from '../../src/core/org/thread-report-ask.js'
import { threadCounts } from '../../src/core/org/thread-groups.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { heldAskThreadOf } from '../../src/core/user-status.js'
import type { Task } from '../../src/core/types.js'

const at = (time: string): string => `2026-11-04T${time}:00.000Z`
const NOW = Date.parse(at('12:00'))
const ASK = 'Which lamp goes over the seed bench?', ID = 'ask-lamp01'
const OPTIONS = [{ id: 'tin', label: 'The tin one', recommended: true }, { id: 'glass', label: 'The glass one' }]
const asking = (over: object = {}) => ({ state: 'needs', ask: ASK, ask_id: ID, ask_kind: 'single', ask_options: OPTIONS, ask_own: { kind: 'user_own', why: 'He picks the lamp' }, at: at('10:00'), turn_ended_at: at('10:00'), rule: 2, ...over })
const task = (over: object = {}): Task => ({ id: 'bench', title: 'The seed bench', phase: 'NEED_ACTION', project: 'Garden', status: 'todo', created_at: at('00:00'), phase_changed_at: at('10:00'), session_id: 'sid-bench', status_report: asking(), ...over }) as unknown as Task

interface Now { running?: boolean; person?: string; choice?: boolean; prompt?: boolean; aside?: string; tasks?: Task[] }
/** `t` with the status its facts give it now, as it is stored. */
function derived(t: Task, { running = false, person, choice, prompt, aside, tasks = [] }: Now = {}): Task {
  const all = [t, ...tasks]
  const facts = {
    sessions: new Map([['sid-bench', { processStatus: running ? 'running' : 'idle', taskId: t.id, startedAt: at('08:00'), ...(person ? { humanInputAt: person } : {}), ...(prompt ? { prompt: { kind: 'permission', id: 'p-1', summary: 'Run the test' }, pendingTool: 'Bash' } : {}) }]]), sessionsOf: new Map([[t.id, ['sid-bench']]]),
    letters: new Map(), choices: new Map(choice ? [[t.id, [{ board: t.id, id: 'c-1', title: 'Paint the bench?', at: at('10:00') }]]] : []), ...(aside ? { askAside: new Map([[t.id, [{ id: ID, until: aside, at: at('10:30') }]]]) } : {}), requestsFrom: new Map(), triggers: new Map(), schedules: new Map(), titles: new Map(),
  } as unknown as StatusFacts
  completeStatusFacts(facts, all)
  facts.personInputAt = new Map(person ? [[t.id, person]] : [])
  return { ...t, user_status: statusOf(t, facts, childrenByParent(all), NOW).status } as Task
}
/** Its turn starts: the phase leaves Needs action with it. */
const started = (t: Task, over: object = {}): Task => ({ ...t, phase: 'IN_PROGRESS', phase_changed_at: at('11:00'), ...over }) as Task
const items = (t: Task) => (t.user_status?.actions ?? []).map((i) => i.id)
const card = (over: object = {}): OrgThread => ({ id: 'th-1', title: 'The lamp', state: 'working', messages: [], created_at: at('09:00'), updated_at: at('10:00'), reportAsk: { id: ID, at: at('10:00') }, ...over }) as unknown as OrgThread

beforeEach(() => { setOneCard(true); setAskThreads(true) })
afterEach(() => { setOneCard(false); setAskThreads(false) })

describe('a turn that is no answer of his', () => {
  it('leaves the question on the task and on its card, the very same item, and the task reads Working', () => {
    const rest = derived(task())
    expect(items(rest)).toEqual([ID])
    const runs = derived(started(rest), { running: true })
    expect(runs.user_status?.state).toBe('working')
    expect(runs.user_status?.actions).toMatchObject([{ kind: 'ask', id: ID, summary: ASK }])
    expect(runs.user_status?.actions?.[0]?.options?.map((o) => o.label)).toEqual(OPTIONS.map((o) => o.label))
    const was = withHeldAsk(rest, [card()])[0]!, now = withHeldAsk(runs, [card()])[0]!
    expect(was.heldAsk?.id).toBe(ID)
    expect(now).toMatchObject({ state: 'needs', askId: ID, ask: ASK, options: was.options, heldAsk: { id: ID, ask: ASK } })
    expect(threadCounts([now], NOW)).toEqual(threadCounts([was], NOW))
  })

  it('and through every status made while it runs, and after it with no new report', () => {
    let t = derived(started(derived(task())), { running: true })
    for (let i = 0; i < 3; i++) t = derived(t, { running: true })
    expect(items(t)).toEqual([ID])
    const over = derived({ ...t, phase: 'NEED_ACTION', phase_changed_at: at('11:05') } as Task)
    expect(over.user_status).toMatchObject({ state: 'needs', ask: ASK })
    expect(withHeldAsk(over, [card()])[0]!.state).toBe('needs')
    // The question stands from an older report by now: its item goes by its words, and the next turn keeps it all the same.
    const again = derived(started(over, { phase_changed_at: at('11:10') }), { running: true })
    expect(items(again)).toEqual(items(over))
    expect(withHeldAsk(again, [card()])[0]!.state).toBe('needs')
  })

  it('keeps the thread that holds it named, for the card above the chat', () => {
    const s = { ...derived(started(derived(task())), { running: true }).user_status! }
    expect(heldAskThreadOf({ ...s, actions: s.actions!.map((i) => ({ ...i, threadId: 'th-1' })) })).toMatchObject({ id: 'th-1', item: ID })
  })

  it('leaves it beside a prompt that turn waits at', () => {
    const runs = derived(started(derived(task())), { running: true, prompt: true })
    expect(runs.user_status).toMatchObject({ state: 'needs', source: 'prompt' })
    expect(items(runs)).toEqual(['p-1', ID])
    expect(withHeldAsk(runs, [card()])[0]!.state).toBe('needs')
  })

  it('leaves a Board choice that waits too', () => {
    const rest = derived(task({ status_report: undefined }), { choice: true })
    expect(items(rest)).toEqual(['c-1'])
    expect(items(derived(started(rest), { running: true, choice: true }))).toEqual(['c-1'])
    expect(items(derived(started(rest), { running: true })), 'answered on its Board').toEqual([])
  })

  it('leaves a question he put aside put aside', () => {
    const rest = derived(task({ action_snoozes: [{ id: ID, until: at('20:00'), at: at('10:30') }] }))
    const runs = derived(started(rest), { running: true })
    expect(runs.user_status?.actions).toMatchObject([{ id: ID, snoozedUntil: at('20:00') }])
    expect(withHeldAsk(runs, [card()])[0]!.state).toBe('working')
  })
})

describe('its card put aside until a time', () => {
  it.each([['of its latest report', {}], ['that stands from an older report', { phase_changed_at: at('10:20') }]])('a question %s stays put aside through the turn, and is back when he takes that off', (_how, over) => {
    const rest = derived(task(over), { aside: at('20:00') })
    expect(rest.user_status?.actions).toMatchObject([{ snoozedUntil: at('20:00') }])
    const runs = derived(started(rest), { running: true, aside: at('20:00') })
    expect(runs.user_status?.actions).toMatchObject([{ id: items(rest)[0], snoozedUntil: at('20:00') }])
    expect(derived(runs, { running: true }).user_status?.actions?.map((i) => i.snoozedUntil ?? 'asks him')).toEqual(['asks him'])
  })
})

describe('what ends the question ends it while the turn runs too', () => {
  const rest = () => derived(task())
  const gone = (t: Task, now: Now = {}) => {
    const runs = derived(t, { running: true, ...now })
    expect(items(runs)).toEqual([])
    expect(withHeldAsk(runs, [card()])[0]!.state).toBe('working')
  }
  it('he wrote to the task since', () => gone(started(rest()), { person: at('10:59') }))
  it('it was answered for him', () => gone(started(rest(), { asks_answered: [{ key: exactWords(ASK), ask: ASK, text: 'The tin one', by: 'lead', byTitle: 'The garden', at: at('10:50') }] })))
  it('its report asks nothing now', () => gone(started(rest(), { status_report: { state: 'working', now: 'Hanging the lamp', at: at('11:30'), rule: 2 } })))
  it('the task is finished', () => { expect(items(derived(started(rest(), { phase: 'COMPLETE' }), { running: true }))).toEqual([]) })
  it('his answer stands on its card, before the task\'s status is made again', () => {
    const runs = derived(started(rest()), { running: true })
    expect(withHeldAsk(runs, [card({ messages: [{ id: 'm-1', text: 'The tin one', at: at('10:58') }] })])[0]!.state).toBe('working')
  })
  it('another question takes its place only when that turn is over', () => {
    const runs = derived(started(rest(), { status_report: asking({ ask: 'Which shelf holds the pots?', ask_id: 'ask-shelf01', at: at('11:30') }) }), { running: true })
    expect(items(runs)).toEqual([])
    expect(items(derived({ ...runs, phase: 'NEED_ACTION' } as Task))).toEqual(['ask-shelf01'])
  })
})
