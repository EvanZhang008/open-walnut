/**
 * A Threads or Board view kept for a panel never leaves the column beside the chat empty
 * (web/src/components/sessions/task-view-state.ts). 2026-12-18, on a copy of the user's data: a
 * panel reopened on its Threads view stood blank for over 16 s, because the view drew only once
 * the session's task was in hand and nothing said what it waited for; a task read that failed
 * was never tried again. The browser half is tests/e2e/browser/task-view-waits.spec.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TASK_READ_RETRY_MS, TASK_VIEWS, readTaskRecord, taskViewState, type TaskViewFacts } from '@/components/sessions/task-view-state'
import { PANEL_VIEWS } from '@/components/sessions/panel-view'

const facts = (over: Partial<TaskViewFacts>): TaskViewFacts => ({
  view: 'threads', record: 'read', namesTask: true, task: 'read', threadsKept: true, threadsKnown: true, ...over,
})

describe('what a view that draws from the task does', () => {
  it('draws once the task is in hand and keeps threads', () => {
    expect(taskViewState(facts({}))).toBe('draws')
    // A kept copy of the record names the task: the view need not wait for the fresh read.
    expect(taskViewState(facts({ record: 'reading' }))).toBe('draws')
  })

  it('waits, and says so, while the record or the task is on its way', () => {
    expect(taskViewState(facts({ record: 'reading', namesTask: false }))).toBe('waits')
    expect(taskViewState(facts({ task: 'reading' }))).toBe('waits')
    // The page does not know yet whether Threads are on at all.
    expect(taskViewState(facts({ threadsKept: false, threadsKnown: false }))).toBe('waits')
  })

  it('says a read failed instead of loading for good', () => {
    expect(taskViewState(facts({ record: 'failed', namesTask: false }))).toBe('failed')
    expect(taskViewState(facts({ task: 'failed' }))).toBe('failed')
  })

  it('closes where it can never draw: a session with no task, a task with threads off', () => {
    expect(taskViewState(facts({ namesTask: false }))).toBe('closes')
    expect(taskViewState(facts({ view: 'board', namesTask: false }))).toBe('closes')
    expect(taskViewState(facts({ threadsKept: false }))).toBe('closes')
    // The task the record names was deleted: no Retry could bring it.
    expect(taskViewState(facts({ task: 'gone' }))).toBe('closes')
    // A kept copy with no task may be a step behind: it closes nothing before the fresh read.
    expect(taskViewState(facts({ record: 'reading', namesTask: false }))).not.toBe('closes')
  })

  it('Board reads its page by the task id alone', () => {
    expect(taskViewState(facts({ view: 'board', task: 'reading', threadsKept: false }))).toBe('draws')
    expect(taskViewState(facts({ view: 'board', task: 'failed' }))).toBe('draws')
    expect(taskViewState(facts({ view: 'board', record: 'reading', namesTask: false }))).toBe('waits')
  })

  it('has an answer for every state of a task view, and none for a view that draws from the session alone', () => {
    for (const view of PANEL_VIEWS) {
      for (const record of ['reading', 'read', 'failed'] as const) for (const namesTask of [true, false])
        for (const task of ['read', 'reading', 'failed', 'gone'] as const) for (const threadsKept of [true, false]) for (const threadsKnown of [true, false]) {
          const state = taskViewState({ view, record, namesTask, task, threadsKept, threadsKnown })
          if (!TASK_VIEWS.includes(view)) { expect(state, view).toBeNull(); continue }
          // Never nothing: a state with no pane and no words would be the empty column again.
          expect(state, view).not.toBeNull()
          // A read still on its way never closes the view, and never reads as a failure.
          if (!namesTask && record === 'reading') expect(state, view).toBe('waits')
          if (namesTask && view === 'threads' && task === 'reading') expect(state, view).toBe('waits')
          // Only a read that gave up offers Retry.
          if (state === 'failed') expect(namesTask ? task === 'failed' : record === 'failed', view).toBe(true)
        }
    }
    expect(taskViewState(facts({ view: null }))).toBeNull()
  })
})

describe('the task read is tried again', () => {
  /** Timers the test runs by hand. */
  function clock() {
    const due: Array<{ fn: () => void; ms: number }> = []
    return { due, wait: (fn: () => void, ms: number) => { due.push({ fn, ms }); return due.length }, unwait: (t: unknown) => { due[(t as number) - 1] = { fn: () => {}, ms: -1 } } }
  }
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }

  it('hears the record of a later try, after the stated waits', async () => {
    const c = clock()
    let calls = 0
    const heard: string[] = []
    readTaskRecord(() => (++calls < 3 ? Promise.reject(new Error('timeout')) : Promise.resolve('task')), (t) => heard.push(t), () => heard.push('failed'), c.wait, c.unwait)
    await settle()
    expect(c.due.map((d) => d.ms)).toEqual([TASK_READ_RETRY_MS[0]])
    c.due[0].fn(); await settle()
    expect(c.due.map((d) => d.ms)).toEqual([TASK_READ_RETRY_MS[0], TASK_READ_RETRY_MS[1]])
    c.due[1].fn(); await settle()
    expect(heard).toEqual(['task'])
    expect(calls).toBe(3)
  })

  it('says it failed once every try did, and not before', async () => {
    const c = clock()
    let calls = 0
    const heard: string[] = []
    readTaskRecord(() => { calls++; return Promise.reject(new Error('down')) }, () => heard.push('task'), (_e, gone) => heard.push(gone ? 'gone' : 'failed'), c.wait, c.unwait)
    for (let i = 0; i < TASK_READ_RETRY_MS.length; i++) { await settle(); expect(heard).toEqual([]); c.due[i].fn() }
    await settle()
    expect(heard).toEqual(['failed'])
    expect(calls).toBe(TASK_READ_RETRY_MS.length + 1)
  })

  it('a task that is no more is said at once, with no further try', async () => {
    const c = clock()
    let calls = 0
    const heard: string[] = []
    readTaskRecord(() => { calls++; return Promise.reject(Object.assign(new Error('Not found'), { status: 404 })) }, () => heard.push('task'), (_e, gone) => heard.push(gone ? 'gone' : 'failed'), c.wait, c.unwait)
    await settle()
    expect(heard).toEqual(['gone'])
    expect(calls).toBe(1)
    expect(c.due).toHaveLength(0)
  })

  it('hears nothing after its stop', async () => {
    const c = clock()
    const heard: string[] = []
    const stop = readTaskRecord(() => Promise.reject(new Error('down')), () => heard.push('task'), () => heard.push('failed'), c.wait, c.unwait)
    await settle()
    stop()
    c.due[0].fn(); await settle()
    expect(c.due).toHaveLength(1)
    expect(heard).toEqual([])
    let resolve!: (t: string) => void
    const late = readTaskRecord(() => new Promise<string>((r) => { resolve = r }), (t) => heard.push(t), () => heard.push('failed'), c.wait, c.unwait)
    late(); resolve('task'); await settle()
    expect(heard).toEqual([])
  })
})

describe('the panel draws by that rule', () => {
  const panel = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/SessionPanel.tsx'), 'utf8')

  it('every view the panel keeps is one that draws from the session alone, or a task view', () => {
    // A new view joins one of the two lists: one that needs the task joins TASK_VIEWS and the rule above.
    const fromSession = ['changed', 'files', 'terminal', 'code', 'inbox', 'web', 'app']
    expect([...fromSession, ...TASK_VIEWS].sort()).toEqual([...PANEL_VIEWS].sort())
  })

  it('a task view draws its pane only when the rule says so, and a state in its place otherwise', () => {
    expect(panel).toContain("{activeView === 'threads' && taskView === 'draws' && sessionTask && (")
    expect(panel).toContain("{(activeView === 'threads' || activeView === 'board') && (taskView === 'waits' || taskView === 'failed') && (")
    expect(panel).toMatch(/<TaskViewWaiting view=\{activeView\} failed=\{taskViewFailed\} onRetry=\{readTaskViewAgain\}/)
    // The view closes only by the rule: no effect closes it while the task is still on its way.
    expect(panel).toContain("if (activeView !== 'threads' || threadsOpening.current || taskView !== 'closes') return;")
    // The task read goes through the reader that tries again: the panel calls fetchTask nowhere else.
    expect(panel.match(/\bfetchTask\(/g)).toHaveLength(1)
    expect(panel).toMatch(/return readTaskRecord\(\s*\(\) => fetchTask\(linkedTaskId\),/)
  })

  it('a view whose code is still on its way says so: no lazy boundary of the panel falls back to nothing', () => {
    // 2026-12-19, on a copy of the user's data: the Threads column stood empty between the task's
    // arrival and its pane's code, because the boundary around the views fell back to null.
    const fallbacks = [...panel.matchAll(/<Suspense fallback=\{([^\n]*)\}>\s*$/gm)].map((m) => m[1])
    expect(fallbacks.length).toBeGreaterThanOrEqual(3)
    expect(panel).not.toMatch(/<Suspense(?![^>]*fallback=)/)
    // Each names what it loads: the view's own bar and a loading state, or (the Threads-only view, which has no bar) the loading state alone.
    for (const f of fallbacks) expect(f, 'a lazy boundary of the panel says what it loads').toMatch(/<TaskViewWaiting view=[^>]* waitsFor="code"|<LoadingState size="pane" title="Loading /)
    // The views beside the chat keep the bar's right half (the dock key and the chat's segment) while they load.
    expect(panel).toContain('<TaskViewWaiting view={activeView} waitsFor="code" barRightSlot={dockBarSlot} />')
    // The one boundary that may fall back to nothing: a terminal docked under a view that is drawn.
    expect(fallbacks.filter((f) => /\bnull\b/.test(f)).every((f) => /^terminalDocked \? null : |^activeView && activeView !== 'terminal' \? /.test(f))).toBe(true)
    const waiting = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/TaskViewWaiting.tsx'), 'utf8')
    for (const view of PANEL_VIEWS) expect(waiting, view).toMatch(new RegExp(`\\b${view}: '`))
  })
})
