/**
 * What one step draws in a list of many rows: the rows the step is about, and no other.
 *
 * The app got slower by fan-out more than once: one change drew every row of a list, or a part of
 * the page that shows none of it. 2026-11-23: a task update drew every row of the Org page's list.
 * 2026-12-18: a full screen switch drew the rail and both side bar columns (53067e3a64). 2026-12-19:
 * a task push drew every row of every sortable list (5f959ac806). Each was found after its land,
 * by a browser spec or in real use, because no browser spec runs before a land. A count of draws
 * does not move with the machine's load, so this one does.
 *
 * Mounted with real React on a DOM (linkedom): the app's own list components with 60 rows, under a
 * small owner that stands for the page (it builds the rows with the app's own model and keeps
 * them as the page does). Counted from the tree React commits (helpers/commit-read.ts): every body
 * that ran, by component and by row, so a row needs no counter of its own in the app. Where the
 * app does count a component (window.__walnutRenderCounts, web/src/utils/render-count.ts) the two
 * counts are held equal.
 *
 * The rule, for each step:
 *  - a row the step is not about is not drawn;
 *  - a row it is about, and each part named for the step, is drawn exactly as often as
 *    tests/web/row-fanout-draws.counts.json says (more is the regression; fewer means the file is
 *    behind: lower it);
 *  - a number in that file only goes down: it is compared with the file where this change started
 *    (tests/helpers/key-draws-scan.ts atBase), so a change cannot raise the number it trips on.
 *
 * The counts file, so that another list can join: `{ "<list>": { "<step>": { "<component>": n } } }`.
 * `n` is the most one instance of that component may be drawn in the step. A list's row component
 * is counted by instance; its rows the step is not about are held to 0 whatever the file says.
 *
 * Not here (no layout on this DOM): what a draw costs in style, layout and paint. Not yet here:
 * Home's task rows (TaskRowBody lives inside TodoPanel, which no test mounts) and the Threads Tree
 * (its rows are elements of one component, not components).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))

import { click, installPanelDom } from './helpers/panel-dom'
import { fakeFetch } from './helpers/panel-net'
import { countBodyRuns } from './helpers/commit-read'
import { atBase, baseLine } from '../helpers/key-draws-scan'
import { landReach } from '../helpers/land-reach'

const REPO = path.resolve(import.meta.dirname, '../..')
const COUNTS_FILE = 'tests/web/row-fanout-draws.counts.json'
/**
 * The tree whose every change this file is run for at a land: any file of the app can make a list
 * draw more. The land reaches a ratchet by the paths its source names in quotes
 * (tests/helpers/land-reach.ts), so this stays a quoted word.
 */
const WATCHED = 'web/src'

type Counts = Record<string, Record<string, Record<string, number>>>
const COUNTS = JSON.parse(fs.readFileSync(path.join(REPO, COUNTS_FILE), 'utf8')) as Counts

/** A fixed moment, 5 s into a minute: a mount's and a step's seconds of app time never cross a minute by themselves. */
const AT = Date.parse('2026-11-06T09:30:05.000Z')
const STEP_MS = 1_000
/** The seconds a mounted list has to come to rest in, before any step. */
const REST_WITHIN_S = 5
const ROWS = 60

// The document and the clock first, then React and the app, while the file is collected (no hook
// limit applies there: before-all-cold-import-ratchet.test.ts).
installPanelDom()
vi.useFakeTimers({ now: AT, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
const g = globalThis as unknown as Record<string, unknown>
g.fetch = fakeFetch
g.__walnutRenderCounts = {}
/** A row's instance: the key of its channel, or its id in a sortable list. */
const bodies = countBodyRuns((name, props) => {
  if (name === 'Row') return (props.row as { key?: string } | undefined)?.key
  if (name === 'SortableRow') return props.id as string | undefined
  return undefined
})

const { act, createElement: h, memo, useMemo, useState } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { DndContext } = await import('../../web/node_modules/@dnd-kit/core')
const { useSortable, verticalListSortingStrategy } = await import('../../web/node_modules/@dnd-kit/sortable')
const { CSS } = await import('../../web/node_modules/@dnd-kit/utilities')
const { SameOrderSortableContext } = await import('../../web/src/components/common/SameOrderSortableContext')
const { fullscreenArea } = await import('../../web/src/components/layout/fullscreen-area')
const { OrgChannelList } = await import('../../web/src/components/org/OrgChannelList')
const { buildChannels } = await import('../../web/src/components/org/org-channels-model')
const { buildOrgTree } = await import('../../src/core/org/org-tree')
const { useKeepEqual } = await import('../../web/src/utils/keep-equal')
const { NotificationProvider } = await import('../../web/src/contexts/notifications')
const { Sidebar } = await import('../../web/src/components/layout/Sidebar')
const { HomeCompanionPanel } = await import('../../web/src/components/layout/HomeCompanionPanel')

/** What the app's own counters and the commit read each say for one component: held equal in every step. */
const APP_COUNTED: Record<string, string> = { OrgChannelRow: 'Row', OrgChannelList: 'OrgChannelList' }

interface Drawn { runs: Record<string, number>; app: Record<string, number>; commits: string[][] }

/**
 * The page's own time moves on by `ms`, in five parts, with a turn of the real event loop after
 * each: the timers are this file's (no real time passes), a request's answer is not (a fetch
 * answered, its body read), and what it sets must be drawn in the step that asked, not the next.
 */
async function settle(ms: number): Promise<void> {
  for (let part = 0; part < 5; part++) {
    await vi.advanceTimersByTimeAsync(ms / 5)
    await new Promise<void>((done) => setImmediate(done))
  }
}

/** Run one step inside act, give the page a second of its own time (`settle`), and read what was drawn. */
async function step(what: () => void | Promise<void>, ms = STEP_MS): Promise<Drawn> {
  bodies.take()
  g.__walnutRenderCounts = {}
  await act(async () => { await what(); await settle(ms) })
  return { ...bodies.take(), app: g.__walnutRenderCounts as Record<string, number> }
}

/** Commits as a failure shows them: the bodies of each, in the order React ran them (a long commit cut short). */
const listed = (commits: string[][]): string => commits.map((c) => `[${c.slice(0, 12).join(', ')}${c.length > 12 ? `, and ${c.length - 12} more` : ''}]`).join(' ') || 'none'
/** What a failed step is read with. */
const said = ({ commits }: Drawn): string => `the step's commits: ${listed(commits)}`

/**
 * What a step drew against what it may: `row` is the list's row component (counted by instance; ''
 * for parts that are no list), `about` the rows the step is about, `allowed` the step's line of
 * the counts file.
 */
function judge(runs: Record<string, number>, row: string, about: readonly string[], allowed: Record<string, number> | undefined): string[] {
  if (!allowed) return [`no counts for this step in ${COUNTS_FILE}`]
  const out: string[] = []
  const own = new Set(about)
  for (const [key, n] of Object.entries(runs)) {
    if (row && key.startsWith(`${row}@`) && !own.has(key.slice(row.length + 1))) out.push(`${key} was drawn ${n} time(s) in a step that is not about it`)
  }
  for (const [name, most] of Object.entries(allowed)) {
    const drawn = name === row ? about.map((k) => runs[`${row}@${k}`] ?? 0) : [runs[name] ?? 0]
    const top = Math.max(0, ...drawn)
    if (top > most) out.push(`${name} was drawn ${top} time(s), ${most} allowed${name === row ? ` (${about.map((k, i) => `${k}: ${drawn[i]}`).join(', ')})` : ''}`)
    else if (top < most) out.push(`${name} was drawn ${top} time(s) and ${most} are allowed: lower it in ${COUNTS_FILE}`)
  }
  return out
}

/** Where the app counts a component itself, its count and the commit read's are the same. */
function countsApart({ runs, app }: Drawn): string[] {
  return Object.entries(APP_COUNTED).filter(([counted, body]) => (app[counted] ?? 0) !== (runs[body] ?? 0))
    .map(([counted, body]) => `${counted}: the app counted ${app[counted] ?? 0} draw(s), the commits show ${runs[body] ?? 0} of ${body}`)
}

/** The numbers of `now` that are over the same number of `base` (the file where this change started). */
function raised(base: Counts | null, now: Counts): string[] {
  const out: string[] = []
  for (const [list, steps] of Object.entries(now)) {
    for (const [stepName, parts] of Object.entries(steps)) {
      for (const [name, n] of Object.entries(parts)) {
        const was = base?.[list]?.[stepName]?.[name]
        if (was !== undefined && n > was) out.push(`${list} > ${stepName} > ${name}: ${n}, ${was} on the main line. A count only goes down: find what draws it again`)
      }
    }
  }
  return out
}

const used = new Set<string>()
/** A step's line of the counts file, noted as read. */
const allowedFor = (list: string, stepName: string): Record<string, number> | undefined => { used.add(`${list} > ${stepName}`); return COUNTS[list]?.[stepName] }

let mounted: { unmount: () => void } | null = null
/**
 * Mount a list and wait until it is at rest: a second of its own time at a go, until one passes
 * with nothing drawn. The first Org list mounted in this file draws once more in its second
 * second: the org's settings answer for the first time (the app reads them once and keeps them,
 * useOrgSettings.ts). Drawn inside a step, that draw would be counted as the step's.
 * The commit read must have seen what the steps then judge: each of the `rows` instances of the
 * row component `row`, or each part named. A count that sees nothing would pass every "drew nothing".
 */
async function mount(el: ReturnType<typeof h>, sees: { row: string; rows: number } | { parts: readonly string[] }): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = root
  bodies.take()
  await act(async () => { root.render(el); await settle(STEP_MS) })
  const { runs } = bodies.take()
  const late: string[] = []
  for (let seconds = 1; seconds <= REST_WITHIN_S; seconds++) {
    await act(async () => { await settle(STEP_MS) })
    const { commits } = bodies.take()
    if (commits.length === 0) break
    late.push(`second ${seconds}: ${listed(commits)}`)
  }
  expect(late.length, `the list came to rest within ${REST_WITHIN_S} s of its mount (a second with nothing drawn). Drawn after it: ${late.join('; ')}`).toBeLessThan(REST_WITHIN_S)
  if ('row' in sees) expect(Object.keys(runs).filter((key) => key.startsWith(`${sees.row}@`)).length, `the commit read saw every ${sees.row} mount, by instance`).toBe(sees.rows)
  else for (const part of sees.parts) expect(runs[part] ?? 0, `the commit read saw ${part} mount`).toBeGreaterThan(0)
  return host
}
afterEach(async () => {
  await act(async () => { mounted?.unmount(); await settle(STEP_MS) })
  mounted = null
  while (document.body.firstChild) document.body.firstChild.remove()
  vi.setSystemTime(AT)
})
afterAll(() => { vi.useRealTimers() })

/** A full screen sheet comes and goes, as a chat going full screen and back (fullscreen-area.ts). */
const enterAndExit = async (): Promise<void> => {
  const release = fullscreenArea.retain()
  try { await vi.advanceTimersByTimeAsync(STEP_MS) } finally { release() }
}

describe('the Org page\'s channel list, 60 rows', () => {
  const LIST = 'org channel list'
  const iso = (msAgo: number) => new Date(AT - msAgo).toISOString()
  const MIN = 60_000
  const DAY = 24 * 60 * MIN
  /**
   * Three rows moved minutes ago: their hover's "moved 2m ago" moves with the minute. Half a minute
   * off the whole minute, so the clock's next tick (on the wall minute, 55 s on) finds each a
   * minute older. The others moved days ago: a minute changes none of their words.
   */
  const RECENT: Record<number, number> = { 4: 2.5 * MIN, 17: 7.5 * MIN, 41: 12.5 * MIN }
  const task = (id: string, over: Record<string, unknown>) => ({ id, title: id, project: '', status: 'active', phase: 'IN_PROGRESS', priority: 'none', created_at: iso(30 * DAY), updated_at: iso(5 * DAY), ...over })
  const project = (i: number) => `Bed ${String(i).padStart(2, '0')}`
  const first = [
    task('main', { title: 'Main', org_role: 'main' }),
    ...Array.from({ length: ROWS }, (_, i) => task(`lead-${i}`, { title: `${project(i)} lead`, project: project(i), org_role: 'lead', updated_at: iso(RECENT[i] ?? 5 * DAY + i * MIN) })),
  ]
  type Tasks = typeof first
  const page: { setTasks?: (next: (tasks: Tasks) => Tasks) => void; keyOf: Map<string, string> } = { keyOf: new Map() }
  const noop = () => {}
  /** The page's part: rows built from the tasks by the app's model and kept as OrgPage keeps them. */
  function Owner() {
    const [tasks, setTasks] = useState(first)
    const [selected, setSelected] = useState('main')
    page.setTasks = setTasks
    const tree = useMemo(() => buildOrgTree(tasks as never), [tasks])
    const channels = useKeepEqual(useMemo(() => buildChannels(tree, tasks as never, () => null, {}, false), [tree, tasks]))
    for (const r of channels.rows) if (r.contactId) page.keyOf.set(r.contactId, r.key)
    return h(OrgChannelList, { main: channels.main, rows: channels.rows, total: tasks.length, vps: channels.rows.length, selectedKey: selected, query: '', onQuery: noop, onSelect: setSelected, onOpenChart: noop })
  }
  const open = async () => {
    // Main's row and the 60 projects'.
    const host = await mount(h(MemoryRouter, null, h(Owner)), { row: 'Row', rows: ROWS + 1 })
    expect(host.querySelectorAll('[data-testid="org-channel"]').length, 'the rows are on the page').toBe(ROWS)
    return host
  }
  const keyOf = (i: number): string => page.keyOf.get(`lead-${i}`)!

  it('a click on a row draws the row left and the row picked', async () => {
    const host = await open()
    const drawn = await step(() => click(host.querySelector(`[data-key="${keyOf(23)}"]`)!))
    expect(host.querySelector(`[data-key="${keyOf(23)}"]`)!.getAttribute('aria-selected'), 'the click picked the row').toBe('true')
    expect(judge(drawn.runs, 'Row', ['main', keyOf(23)], allowedFor(LIST, 'click a row')), said(drawn)).toEqual([])
    expect(countsApart(drawn)).toEqual([])
  })

  it('a task:updated for one row draws that row', async () => {
    await open()
    const drawn = await step(() => page.setTasks!((tasks) => tasks.map((t) => (t.id === 'lead-9' ? { ...t, title: 'Rose bed lead' } : t))))
    expect(judge(drawn.runs, 'Row', [keyOf(9)], allowedFor(LIST, 'one task:updated')), said(drawn)).toEqual([])
    expect(countsApart(drawn)).toEqual([])
  })

  it('a minute passing draws the rows whose words moved with it', async () => {
    await open()
    const drawn = await step(noop, MIN)
    expect(judge(drawn.runs, 'Row', Object.keys(RECENT).map((i) => keyOf(Number(i))), allowedFor(LIST, 'a minute passes')), said(drawn)).toEqual([])
    expect(countsApart(drawn)).toEqual([])
  })

  it('a full screen sheet coming and going draws no row', async () => {
    await open()
    const drawn = await step(enterAndExit)
    expect(judge(drawn.runs, 'Row', [], allowedFor(LIST, 'full screen in and out')), said(drawn)).toEqual([])
    expect(countsApart(drawn)).toEqual([])
  })
})

describe('a sortable list of the app, 60 rows', () => {
  const LIST = 'sortable list'
  const IDS = Array.from({ length: ROWS }, (_, i) => `task-${i}`)
  /** A row as the app's sortable rows are: memo'd, its element given dnd-kit's transform and transition. */
  const SortableRow = memo(function SortableRow({ id }: { id: string }) {
    const s = useSortable({ id })
    return h('div', { ref: s.setNodeRef, 'data-id': id, style: { transform: CSS.Transform.toString(s.transform), transition: s.transition } }, id)
  })
  const page: { draw?: (ids: string[]) => void } = {}
  /** The list's owner builds its ids anew on every draw, as the app's lists do; the app's keeper stands between it and dnd-kit. */
  function Owner() {
    const [ids, setIds] = useState(IDS)
    page.draw = setIds
    return h(DndContext, null, h(SameOrderSortableContext, { items: ids, strategy: verticalListSortingStrategy }, ids.map((id) => h(SortableRow, { key: id, id }))))
  }

  it('given a new array of the same ids in the same order draws no row', async () => {
    const host = await mount(h(Owner), { row: 'SortableRow', rows: ROWS })
    expect(host.querySelectorAll('[data-id]').length).toBe(ROWS)
    const drawn = await step(() => page.draw!([...IDS]))
    expect(judge(drawn.runs, 'SortableRow', [], allowedFor(LIST, 'a new array of the same ids')), said(drawn)).toEqual([])
  })
})

describe('the rail and the side bar column beside Home', () => {
  const LIST = 'side bars'
  const PARTS = ['Sidebar', 'HomeCompanionPanel', 'CompanionColumn'] as const
  const noop = () => {}

  it('a full screen sheet coming and going draws neither, with no side bar open', async () => {
    await mount(h(MemoryRouter, null, h(NotificationProvider, null,
      h(Sidebar, { asideRef: { current: null }, open: true, collapsed: false, isMobile: false, onNavigate: noop, onToggleCollapse: noop }),
      h(HomeCompanionPanel, { calendarOpen: false, scratchpadOpen: false, onCloseCalendar: noop, onCloseScratchpad: noop, tasks: [] }),
    )), { parts: PARTS })
    const drawn = await step(enterAndExit)
    // No row here: each part is one instance, held to its own number.
    expect(judge(drawn.runs, '', [], allowedFor(LIST, 'full screen in and out')), said(drawn)).toEqual([])
  })
})

describe('the counts', () => {
  it('are all read by a step, and hold nothing else', () => {
    const listed = Object.entries(COUNTS).flatMap(([list, steps]) => Object.keys(steps).map((s) => `${list} > ${s}`))
    expect(listed.filter((s) => !used.has(s)), 'a line no step reads holds nothing: drop it, or add its step').toEqual([])
    for (const steps of Object.values(COUNTS)) for (const parts of Object.values(steps)) for (const n of Object.values(parts)) expect(Number.isInteger(n) && n >= 0).toBe(true)
  })

  it('only go down, against the main line', () => {
    const before = atBase(COUNTS_FILE)
    console.info(`[row-fanout-draws] ${baseLine(COUNTS_FILE, before)}`)
    expect(before.unreadable, 'the ratchet would compare nothing: this run was named a base (WALNUT_DIFF_BASE) and no commit of that name is here, or the base holds the counts and git gave no text for them').toBeNull()
    expect(raised(before.text ? JSON.parse(before.text) as Counts : null, COUNTS)).toEqual([])
  })
})

describe('the guard catches', () => {
  const allowed = { Row: 1, OrgChannelList: 1 }

  it('a row drawn in a step that is not about it, and a row drawn once too often', () => {
    expect(judge({ 'Row@a': 1, Row: 1, OrgChannelList: 1 }, 'Row', ['a'], allowed)).toEqual([])
    expect(judge({ 'Row@a': 1, 'Row@b': 1, 'Row@c': 2, Row: 4, OrgChannelList: 1 }, 'Row', ['a'], allowed)).toEqual([
      'Row@b was drawn 1 time(s) in a step that is not about it',
      'Row@c was drawn 2 time(s) in a step that is not about it',
    ])
    expect(judge({ 'Row@a': 2, Row: 2, OrgChannelList: 1 }, 'Row', ['a'], allowed)).toEqual(['Row was drawn 2 time(s), 1 allowed (a: 2)'])
    expect(judge({ 'Row@a': 1, Row: 1, OrgChannelList: 3 }, 'Row', ['a'], allowed)).toEqual(['OrgChannelList was drawn 3 time(s), 1 allowed'])
  })

  it('a count that is behind what the app does now, and a step with no counts', () => {
    expect(judge({ OrgChannelList: 1 }, 'Row', ['a'], allowed)).toEqual([`Row was drawn 0 time(s) and 1 are allowed: lower it in ${COUNTS_FILE}`])
    expect(judge({}, 'Row', [], undefined)).toEqual([`no counts for this step in ${COUNTS_FILE}`])
  })

  it('a count raised over the main line\'s, and not a new one or a lowered one', () => {
    const base: Counts = { list: { step: { Row: 1, Part: 2 } } }
    expect(raised(base, { list: { step: { Row: 2, Part: 1 }, 'a new step': { Row: 5 } }, 'a new list': { step: { Row: 3 } } })).toEqual([
      'list > step > Row: 2, 1 on the main line. A count only goes down: find what draws it again',
    ])
    expect(raised(null, { list: { step: { Row: 9 } } }), 'nothing to compare with').toEqual([])
  })

  it('the app\'s count and the commit read apart', () => {
    expect(countsApart({ runs: { Row: 2, OrgChannelList: 1 }, app: { OrgChannelRow: 2, OrgChannelList: 1 }, commits: [] })).toEqual([])
    expect(countsApart({ runs: { Row: 2 }, app: { OrgChannelRow: 3 }, commits: [] })).toEqual(['OrgChannelRow: the app counted 3 draw(s), the commits show 2 of Row'])
  })
})

describe('a land that changes the app runs this file', () => {
  it('for any file under the watched tree', () => {
    for (const changed of [`${WATCHED}/components/a-list-added-tomorrow.tsx`, `${WATCHED}/styles/deep/inside/another.css`, `${WATCHED}/App.tsx`]) {
      expect(landReach(import.meta.filename, changed), changed).not.toBeNull()
    }
  })
})
