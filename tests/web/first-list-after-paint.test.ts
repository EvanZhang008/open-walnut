/**
 * Home's collapsed task panel is handed its first loaded list only after the first screen has
 * painted, in a render of its own that the page around it does not share; shown, it gets the list
 * at once (web/src/components/tasks/FirstListAfterPaint.tsx, around MainPage's TodoPanel).
 *
 * 2026-12-13, a copy of the user's data in WebKit: the collapsed panel's first render with the list
 * sat in the scheduler task that painted the first screen (492 to 1,090 ms, its subtree 199 to 510 ms).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { HeldList } from '../../web/src/contexts/TasksContext'

const { FirstListAfterPaint } = await import('../../web/src/components/tasks/FirstListAfterPaint')

/** Animation frames run only when the test runs one; timers only when the test moves the clock. */
let frames: Array<() => void> = []
/** The frame's callbacks run (the frame is being drawn). */
const frame = async () => {
  await act(async () => {
    const due = frames; frames = []
    for (const f of due) f()
  })
}
/** The task after the frame painted. */
const afterIt = async () => { await act(async () => { vi.advanceTimersByTime(0) }) }
const paint = async () => { await frame(); await afterIt() }

const TASKS = [{ id: 't-1', title: 'One' }] as unknown as HeldList['tasks']
const listOf = (loading: boolean): HeldList => ({ tasks: loading ? [] : TASKS, loading, loadError: null, taskGroups: {}, hiddenGroups: new Set(), folderMeta: {} })

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

describe('the collapsed task panel gets its first list after the first screen', () => {
  let root: ReturnType<typeof createRoot> | undefined
  /** What the panel was handed in each of its renders, and how often the page around it drew. */
  let handed: HeldList[] = []
  let pageDraws = 0
  let drawn: string[] = []
  const onDrawn = () => { drawn.push(`drawn with ${document.querySelectorAll('.row').length} rows`); return () => { drawn.push('gone') } }
  function Page({ loading, shown }: { loading: boolean; shown: boolean }) {
    pageDraws++
    return createElement(FirstListAfterPaint, { list: listOf(loading), shown, onDrawn }, (list: HeldList) => {
      handed.push(list)
      return createElement('div', { className: 'todo-panel' }, list.tasks.map((t) => createElement('div', { key: t.id, className: 'row' })))
    })
  }
  const draw = async (loading: boolean, shown: boolean) => {
    handed = []
    await act(async () => { root!.render(createElement(Page, { loading, shown })) })
  }
  const last = () => handed.at(-1)!
  const gotList = () => !last().loading && last().tasks.length === 1

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    frames = []; handed = []; pageDraws = 0; drawn = []
    Object.assign(globalThis, { requestAnimationFrame: (f: () => void) => { frames.push(f); return frames.length }, cancelAnimationFrame: () => {} })
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host as unknown as Element)
  })
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    root = undefined
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('hands a collapsed panel its loaded list only after the next frame has painted, then keeps it', async () => {
    await draw(true, false)
    await paint()
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect([last().loading, drawn], 'still loading: handed as it is').toEqual([true, []])
    await draw(false, false)
    expect([last().loading, last().tasks.length], 'not in the commit the list comes in').toEqual([true, 0])
    handed = []
    await frame()
    expect(handed, 'not in the frame that paints the first screen').toEqual([])
    const before = pageDraws
    await afterIt()
    expect(gotList(), 'after the frame painted').toBe(true)
    expect(pageDraws, 'in a render of the panel alone: the page does not draw again').toBe(before)
    expect(drawn, 'the saved scroll comes back once its rows are drawn').toEqual(['drawn with 1 rows'])
    await draw(false, true)
    await draw(false, false)
    expect([gotList(), drawn], 'opened and closed again: the list kept, nothing run again').toEqual([true, ['drawn with 1 rows']])
  })

  it('hands it over after a moment in a tab that draws no frame', async () => {
    await draw(false, false)
    await act(async () => { vi.advanceTimersByTime(249) })
    expect(gotList()).toBe(false)
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(gotList()).toBe(true)
  })

  it('hands a shown panel its list at once', async () => {
    await draw(false, true)
    expect(handed.every((l) => !l.loading && l.tasks.length === 1)).toBe(true)
    expect(drawn).toEqual(['drawn with 1 rows'])
  })

  it('hands it over in the very render that shows it, when shown before its turn', async () => {
    await draw(false, false)
    await draw(false, true)
    expect(handed.length).toBeGreaterThan(0)
    expect(handed.every((l) => !l.loading && l.tasks.length === 1), `every render that showed it: ${JSON.stringify(handed.map((l) => l.loading))}`).toBe(true)
  })

  it('lets go of what it ran when the panel leaves', async () => {
    await draw(false, true)
    await act(async () => { root!.unmount() })
    root = undefined
    expect(drawn).toEqual(['drawn with 1 rows', 'gone'])
  })

  it('hands the list over as a transition, so input goes first while it renders', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../../web/src/components/tasks/FirstListAfterPaint.tsx'), 'utf8')
    expect(src).toMatch(/afterPaintOrSoon\(\(\) => \{ if \(!gone\) startTransition\(\(\) => setThrough\(true\)\); \}\);/)
  })

  it('wires MainPage: the panel\'s saved scroll comes back once it has drawn its list, not on the page\'s own load', () => {
    const page = fs.readFileSync(path.join(import.meta.dirname, '../../web/src/pages/MainPage.tsx'), 'utf8')
    expect(page).toMatch(/<FirstListAfterPaint list=\{\{ tasks: focusTasks, loading,[^}]*\}\} shown=\{todoShown\} onDrawn=\{keepTodoScroll\}>/)
    expect(page).toMatch(/const keepTodoScroll = useLeanCallback\(\(\): \(\(\) => void\) \| undefined => \{\n\s+const el = document\.querySelector\('#home-task-navigation \.home-navigation-scroll'\)/)
    expect(page, 'no other effect restores it').not.toMatch(/if \(loading\) return;\n\s+const el = document\.querySelector\('#home-task-navigation \.home-navigation-scroll'\)/)
  })
})
