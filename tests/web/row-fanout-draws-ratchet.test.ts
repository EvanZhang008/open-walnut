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
 * that ran, by component, and by row for a row's own component and every component under it, so
 * nothing needs a counter of its own in the app. Where the app does count a component
 * (window.__walnutRenderCounts, web/src/utils/render-count.ts) the two counts are held equal.
 *
 * The rule, for each step:
 *  - a row the step is not about draws nothing: not itself, and no component under it (a row that
 *    is passed over while the avatar inside every row draws again is the same fan-out);
 *  - each row the step is about draws its own component and each component under it exactly as
 *    often as the step's line of tests/web/row-fanout-draws.counts.json says under "row";
 *  - outside the rows, each component is drawn exactly as often as the line says under "page";
 *  - a component that ran and that the line does not name fails the step, wherever it is: the
 *    line is the whole of what the step may draw (a part of the page that takes over what its
 *    parent heard is drawn in the parent's place, and is as much of a draw);
 *  - more than the line says is the regression; fewer means the file is behind: lower it.
 *
 * The counts file only goes down, against the file where this change started
 * (tests/helpers/key-draws-scan.ts atBase), so a change cannot raise the number it trips on:
 *  - a number that is higher, or a component named in a step where the main line has the step
 *    and does not name it, needs an entry under "raised" that says from what, to what and why;
 *  - a component, a step or a list the main line has and this file has not needs an entry under
 *    "retired" that says why, or, when it goes on under another name, one under "renamed" that
 *    says from what to what: the new name is then held to the old name's numbers;
 *  - a step that comes while another step of its list leaves in the same change, or a list while
 *    another list leaves, is taken for that one renamed and needs the "renamed" entry: a new name
 *    is no way to new numbers. A step that is really new lands in a change of its own;
 *  - otherwise a new step and a new list are free.
 * The entries are printed by the run that uses them, and may be dropped once they have landed.
 * The counts file is found where the main line has it, also when this change moved it (git shows
 * the path it was moved from): a moved file is compared like any other (countsAtBase).
 *
 * Each step has one test, made by stepIt, which runs it and holds what it drew to its line. So a
 * step cannot lose its test while STEPS and the counts file keep its line: the steps that have
 * a test are noted as the file is collected, and held to STEPS whichever tests then run.
 *
 * The counts file, so that another list can join (its steps are named in STEPS below):
 *   { "lists": { "<list>": { "<step>": { "row": { "<component>": n }, "page": { "<component>": n } } } },
 *     "raised": [{ "at": "<list> > <step> > row|page > <component>", "from": n, "to": n, "why": "..." }],
 *     "retired": [{ "at": "<list>[ > <step>[ > row|page > <component>]]", "why": "..." }],
 *     "renamed": [{ "from": "<a list, a step or a component, as under at>", "to": "<the same kind>", "why": "..." }] }
 *
 * Not here (no layout on this DOM): what a draw costs in style, layout and paint. Not here either:
 * a body React ran and then gave up on, because the state it was handed is the state it holds.
 * React leaves no "performed work" flag on such a fiber and the count does not see it
 * (helpers/commit-read.ts; helpers/draw-cause.ts notes those from the hooks, and this file does
 * not read them), so rows that all run on a push and all give up pass here. Not yet here: Home's
 * task rows (TaskRowBody lives inside TodoPanel, which no test mounts) and the Threads Tree (its
 * rows are elements of one component, not components).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))

import { click, installPanelDom } from './helpers/panel-dom'
import { fakeFetch } from './helpers/panel-net'
import { countBodyRuns, hearCommits, type BodyRuns } from './helpers/commit-read'
import { atBase, baseLine, type BaseRead } from '../helpers/key-draws-scan'
import { landReach } from '../helpers/land-reach'

const REPO = path.resolve(import.meta.dirname, '../..')
const COUNTS_FILE = 'tests/web/row-fanout-draws.counts.json'
/** This file, from the repo root. */
const THIS_FILE = path.relative(REPO, import.meta.filename).split(path.sep).join('/')
/**
 * The tree whose every change this file is run for at a land: any file of the app can make a list
 * draw more. The land reaches a ratchet by the paths its source names in quotes
 * (tests/helpers/land-reach.ts), so this stays a quoted word.
 */
const WATCHED = 'web/src'

/** A step's line: what each row the step is about draws (its own component and those under it), and what is drawn outside the rows. */
interface Line { row?: Record<string, number>; page?: Record<string, number> }
type Lists = Record<string, Record<string, Line>>
interface Raised { at: string; from: number; to: number; why: string }
interface Retired { at: string; why: string }
interface Renamed { from: string; to: string; why: string }
interface CountsFile { lists: Lists; raised?: Raised[]; retired?: Retired[]; renamed?: Renamed[] }
const COUNTS = JSON.parse(fs.readFileSync(path.join(REPO, COUNTS_FILE), 'utf8')) as CountsFile

/** Between the parts of a place: `<list> > <step> > row|page > <component>`. */
const SEP = ' > '
/**
 * Every step this file runs, by list. The counts file holds a line for each of them and for
 * nothing else, and each of them has a test (stepIt), whatever order the tests run in and
 * whichever of them run.
 */
const STEPS = {
  'org channel list': ['click a row', 'one task:updated', 'a minute passes', 'full screen in and out'],
  'sortable list': ['a new array of the same ids'],
  'side bars': ['full screen in and out'],
} as const
type ListName = keyof typeof STEPS
/** A step's line of the counts file. */
const lineOf = <L extends ListName>(list: L, stepName: (typeof STEPS)[L][number]): Line | undefined => COUNTS.lists[list]?.[stepName]
/** The steps that have a test, by place (`<list> > <step>`): noted by stepIt while the file is collected. */
const tested: string[] = []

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
/** A row's instance: the key of its channel, or its id in a sortable list. Every component under a row is counted in it. */
const bodies = countBodyRuns((name, props) => {
  if (name === 'Row') return (props.row as { key?: string } | undefined)?.key
  if (name === 'SortableRow') return props.id as string | undefined
  return undefined
})

const { act, createElement: h, memo, useMemo, useState, useSyncExternalStore } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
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

interface Drawn extends BodyRuns { app: Record<string, number> }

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
/** What a failed step is read with: what it drew, written as its line would be, and its commits. */
const said = (drawn: Drawn, about: readonly string[] = []): string => `the step drew, in the rows it is about: ${JSON.stringify(Object.fromEntries(about.map((key) => [key, drawn.within[key] ?? {}])))}; outside the rows: ${JSON.stringify(drawn.apart)}; its commits: ${listed(drawn.commits)}`
const counted = (parts: Record<string, number>): string => Object.entries(parts).map(([name, n]) => `${name} ${n}`).join(', ')

/** The shortest reason an entry under "raised", "retired" or "renamed" may give. */
const MIN_WHY = 20
/**
 * The end of a fault for a component a step drew and its line does not name: what to do about
 * it, whole, so that one run is enough. `place` is the step's, `<list> > <step>`.
 */
function unnamed(place: string, group: 'row' | 'page', name: string, got: number): string {
  const at = [place, group, name].join(SEP)
  return `the step's line does not name it. Find what draws it. If the step should draw it: in ${COUNTS_FILE}, name it in the line at "${at}" with its count, and add {"at": "${at}", "from": 0, "to": ${got}, "why": "<${MIN_WHY} letters or more>"} under "raised" (asked for when the main line has this step)`
}

/**
 * What a step drew against what it may: `about` are the rows the step is about, `place` the step
 * (`<list> > <step>`) and `line` its line of the counts file. Every component that ran is judged:
 * in a row the step is not about, in a row it is about, or outside the rows.
 */
function judge({ within, apart }: Pick<BodyRuns, 'within' | 'apart'>, about: readonly string[], place: string, line: Line | undefined): string[] {
  if (!line) return [`no counts for "${place}" in ${COUNTS_FILE}`]
  const out: string[] = []
  const inRow = line.row ?? {}
  const onPage = line.page ?? {}
  const own = new Set(about)
  for (const [key, parts] of Object.entries(within)) {
    if (!own.has(key)) out.push(`row ${key}: ${counted(parts)} drawn in a step that is not about it`)
  }
  // Each row the step is about on its own: one that is not drawn as its line says is not hidden by another that is.
  for (const key of about) {
    const parts = within[key] ?? {}
    for (const [name, n] of Object.entries(inRow)) {
      const got = parts[name] ?? 0
      if (got > n) out.push(`row ${key}: ${name} was drawn ${got} time(s), ${n} allowed`)
      else if (got < n) out.push(`row ${key}: ${name} was drawn ${got} time(s) and its line says ${n}: the row was not drawn as the step should draw it (when every row the step is about says so, lower it in ${COUNTS_FILE})`)
    }
    for (const [name, got] of Object.entries(parts)) {
      if (!(name in inRow)) out.push(`row ${key}: ${name} was drawn ${got} time(s) and ${unnamed(place, 'row', name, got)}`)
    }
  }
  for (const [name, n] of Object.entries(onPage)) {
    const got = apart[name] ?? 0
    if (got > n) out.push(`${name} was drawn ${got} time(s), ${n} allowed`)
    else if (got < n) out.push(`${name} was drawn ${got} time(s) and ${n} are allowed: lower it in ${COUNTS_FILE}`)
  }
  for (const [name, got] of Object.entries(apart)) {
    if (!(name in onPage)) out.push(`${name} was drawn ${got} time(s) and ${unnamed(place, 'page', name, got)}`)
  }
  return out
}

/** Where the app counts a component itself, its count and the commit read's are the same. */
function countsApart({ all, app }: Pick<Drawn, 'all' | 'app'>): string[] {
  return Object.entries(APP_COUNTED).filter(([counted, body]) => (app[counted] ?? 0) !== (all[body] ?? 0))
    .map(([counted, body]) => `${counted}: the app counted ${app[counted] ?? 0} draw(s), the commits show ${all[body] ?? 0} of ${body}`)
}

/** Every number of a counts file by its place: `<list> > <step> > row|page > <component>`. */
function numbersOf(lists: Lists): Map<string, number> {
  const out = new Map<string, number>()
  for (const [list, steps] of Object.entries(lists)) {
    for (const [stepName, line] of Object.entries(steps)) {
      for (const group of ['row', 'page'] as const) {
        for (const [name, n] of Object.entries(line[group] ?? {})) out.set([list, stepName, group, name].join(SEP), n)
      }
    }
  }
  return out
}
/** Every step of a counts file by its place, `<list> > <step>`: one that draws nothing holds no number, and is a line all the same. */
const stepsOf = (lists: Lists): string[] => Object.entries(lists).flatMap(([list, steps]) => Object.keys(steps).map((stepName) => `${list}${SEP}${stepName}`))
const reasoned = (why: unknown): boolean => typeof why === 'string' && why.trim().length >= MIN_WHY
/** An entry's place covers `at`: the place itself, or the step or the list it is in. */
const covers = (entry: string, at: string): boolean => at === entry || at.startsWith(`${entry}${SEP}`)
/** A place is a list (1 part), a step (2) or a component (4). */
const partsOf = (place: string): number => place.split(SEP).length
/** The file holds the place: the list, the step, or the component's number. */
function holds(lists: Lists, place: string): boolean {
  const [list, stepName, group, name] = place.split(SEP) as [string, string | undefined, 'row' | 'page' | undefined, string | undefined]
  if (stepName === undefined) return list in lists
  const line = lists[list]?.[stepName]
  return group === undefined || name === undefined ? line !== undefined : line?.[group]?.[name] !== undefined
}
const quoted = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(', ')
const GONE = 'A line is not dropped or renamed in silence: put it back, name it under "retired" with why, or, when it goes on under another name, under "renamed" (from, to, why)'

/**
 * `now` against `base` (the file where this change started; null when it is new there). `faults`:
 *  - a number over the main line's, or a component newly named in a step the main line has;
 *  - a component, step or list of the main line that is gone;
 *  - a step that came while another of its list left, or a list while another left;
 * each with no entry that says why. A place under a "renamed" entry is held to the numbers the
 * main line has under its old name. `excused`: what an entry covers, with its reason.
 */
function movedUp(base: CountsFile | null, now: CountsFile): { faults: string[]; excused: string[] } {
  const faults: string[] = []
  const excused: string[] = []
  for (const entry of [...(now.raised ?? []), ...(now.retired ?? [])]) {
    if (typeof entry.at !== 'string' || !reasoned(entry.why)) faults.push(`an entry under "raised" or "retired" names its place ("at") and gives a reason of ${MIN_WHY} letters or more ("why"): ${JSON.stringify(entry)}`)
  }
  const renames = (now.renamed ?? []).filter((entry) => {
    const ok = typeof entry.from === 'string' && typeof entry.to === 'string' && entry.from !== entry.to
      && partsOf(entry.from) === partsOf(entry.to) && [1, 2, 4].includes(partsOf(entry.from)) && reasoned(entry.why)
    if (!ok) faults.push(`an entry under "renamed" names the old place ("from") and the new one ("to"), both a list, both a step or both a component, and gives a reason of ${MIN_WHY} letters or more ("why"): ${JSON.stringify(entry)}`)
    return ok
  })
  if (!base) return { faults, excused }
  const was = numbersOf(base.lists)
  const is = numbersOf(now.lists)
  // A rename in force: the main line has the old place and not the new one, this file the new one and
  // not the old. Any other (one that has landed, a name the main line already has) moves nothing.
  const inForce = renames.filter((e) => holds(base.lists, e.from) && !holds(now.lists, e.from) && holds(now.lists, e.to) && !holds(base.lists, e.to))
  for (const e of inForce) excused.push(`renamed: ${e.from} is ${e.to} here, held to the numbers of its old name: ${e.why}`)
  /** A place of the main line as this file names it: under the closest rename that covers it. */
  const here = (at: string): string => {
    const by = inForce.filter((e) => covers(e.from, at)).sort((a, b) => b.from.length - a.from.length)[0]
    return by ? `${by.to}${at.slice(by.from.length)}` : at
  }
  const retiredBy = (at: string): Retired | undefined => (now.retired ?? []).find((e) => typeof e.at === 'string' && covers(e.at, at) && reasoned(e.why))

  /** The main line's numbers by their place in this file, each with the place it has there. */
  const before = new Map<string, { n: number; at: string }>()
  for (const [at, n] of was) {
    const to = here(at)
    if (is.has(to)) { before.set(to, { n, at }); continue }
    const entry = retiredBy(at)
    if (entry) excused.push(`retired: ${at} (${n} on the main line): ${entry.why}`)
    else faults.push(`${at}: ${n} on the main line, and not in this file. ${GONE}`)
  }
  const stepsWas = stepsOf(base.lists)
  const stepsIs = new Set(stepsOf(now.lists))
  for (const at of stepsWas) {
    // A step with numbers was held above, number by number; this is the step that draws nothing.
    if (stepsIs.has(here(at)) || [...was.keys()].some((number) => covers(at, number))) continue
    const entry = retiredBy(at)
    if (entry) excused.push(`retired: ${at} (a step that draws nothing on the main line): ${entry.why}`)
    else faults.push(`${at}: a step of the main line, and not in this file. ${GONE}`)
  }

  const stepsBefore = new Set(stepsWas.map(here))
  for (const [at, n] of is) {
    const [list, stepName] = at.split(SEP)
    const from = before.get(at)
    // A component the main line does not name in a step it has stood at 0 there: naming it now is a raise.
    const had = from?.n ?? (stepsBefore.has(`${list}${SEP}${stepName}`) ? 0 : undefined)
    if (had === undefined || n <= had) continue
    const entry = (now.raised ?? []).find((e) => e.at === at && e.from === had && e.to === n && reasoned(e.why))
    if (entry) excused.push(`raised: ${at} from ${had} to ${n}: ${entry.why}`)
    else faults.push(`${at}: ${n}, ${from ? `${had} on the main line${from.at === at ? '' : ` (as ${from.at})`}` : 'not named in this step on the main line'}. A count only goes down: find what draws it again, or name it under "raised" (from ${had}, to ${n}) with why`)
  }

  // What leaves and what comes in one change may be one thing under two names, the new one with
  // numbers held to nothing: it is said which ("renamed"), or the two land apart.
  const listsWas = Object.keys(base.lists)
  const leftLists = listsWas.filter((list) => !(here(list) in now.lists))
  const cameLists = Object.keys(now.lists).filter((list) => !listsWas.some((old) => here(old) === list))
  if (leftLists.length > 0 && cameLists.length > 0) {
    faults.push(`the list(s) ${quoted(leftLists)} left and ${quoted(cameLists)} came in one change, so the new numbers are held to nothing. If one is the other under a new name, say so under "renamed" ({"from": "<old list>", "to": "<new list>", "why": ...}) and it is held to the old numbers; a list that is really new lands in a change of its own`)
  }
  for (const list of listsWas) {
    const to = here(list)
    if (!(to in now.lists)) continue
    const left = Object.keys(base.lists[list]!).filter((stepName) => !stepsIs.has(here(`${list}${SEP}${stepName}`)))
    const came = Object.keys(now.lists[to]!).filter((stepName) => !stepsBefore.has(`${to}${SEP}${stepName}`))
    if (left.length === 0 || came.length === 0) continue
    faults.push(`${to}: the step(s) ${quoted(left)} left and ${quoted(came)} came in one change, so the new numbers are held to nothing. If one is the other under a new name, say so under "renamed" ({"from": "${list}${SEP}<old step>", "to": "${to}${SEP}<new step>", "why": ...}) and it is held to the old numbers; a step that is really new lands in a change of its own`)
  }
  return { faults, excused }
}

type Git = (args: string[]) => string
const realGit: Git = (args) => {
  try { return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' }
}

/**
 * The counts where this change started, also when they were at another path there. With no file
 * at COUNTS_FILE on the main line nothing would be compared, so moving the file (and this test
 * with it) would free every number. `before` is what atBase found for COUNTS_FILE:
 *  - the main line holds it, or nothing was named to compare with: as atBase says;
 *  - it does not, and git shows the path COUNTS_FILE was moved from: the counts are read there;
 *  - it does not, and it holds this test (here, or where git shows it was moved from): the
 *    ratchet stood there with counts this run cannot find. A fault;
 *  - it holds neither: the ratchet is new there (the land that brings it), nothing to compare.
 */
function countsAtBase(before: BaseRead, git: Git = realGit, self = THIS_FILE): { text: string | null; line: string; fault: string | null } {
  const line = baseLine(COUNTS_FILE, before)
  if (!before.commit || before.text !== null || before.unreadable) return { text: before.text, line, fault: null }
  const at = before.commit.slice(0, 12)
  // One line a file git takes for moved since that commit: "R<how alike>", the old path, the new one.
  const movedFrom = new Map(git(['diff', '--name-status', '-M', '--diff-filter=R', before.commit]).split('\n')
    .map((status) => status.split('\t')).filter((parts) => parts.length === 3).map(([, from, to]) => [to!, from!] as const))
  const countsWas = movedFrom.get(COUNTS_FILE)
  if (countsWas) {
    const text = git(['show', `${before.commit}:${countsWas}`])
    return text
      ? { text, line: `compared with ${countsWas} at ${at} (${before.from}): ${COUNTS_FILE} was moved from it`, fault: null }
      : { text: null, line, fault: `${at} holds ${countsWas}, which ${COUNTS_FILE} was moved from, and git gave no text for it` }
  }
  const selfWas = git(['ls-tree', '--name-only', before.commit, '--', self]) ? self : movedFrom.get(self)
  if (!selfWas) return { text: null, line, fault: null }
  return { text: null, line, fault: `${at} holds this ratchet (${selfWas}) and no ${COUNTS_FILE}: its counts were at another path there, and git does not show this file as moved from it, so no number would be compared. Keep the counts file at its path, or move it in a change that edits nothing in it` }
}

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
  const seen = bodies.take()
  const late: string[] = []
  for (let seconds = 1; seconds <= REST_WITHIN_S; seconds++) {
    await act(async () => { await settle(STEP_MS) })
    const { commits } = bodies.take()
    if (commits.length === 0) break
    late.push(`second ${seconds}: ${listed(commits)}`)
  }
  expect(late.length, `the list came to rest within ${REST_WITHIN_S} s of its mount (a second with nothing drawn). Drawn after it: ${late.join('; ')}`).toBeLessThan(REST_WITHIN_S)
  if ('row' in sees) expect(Object.values(seen.within).filter((parts) => (parts[sees.row] ?? 0) > 0).length, `the commit read saw every ${sees.row} mount, by instance`).toBe(sees.rows)
  else for (const part of sees.parts) expect(seen.all[part] ?? 0, `the commit read saw ${part} mount`).toBeGreaterThan(0)
  return host
}
afterEach(async () => {
  await act(async () => { mounted?.unmount(); await settle(STEP_MS) })
  mounted = null
  while (document.body.firstChild) document.body.firstChild.remove()
  vi.setSystemTime(AT)
})
afterAll(() => { bodies.stop(); vi.useRealTimers() })

/** A full screen sheet comes and goes, as a chat going full screen and back (fullscreen-area.ts). */
const enterAndExit = async (): Promise<void> => {
  const release = fullscreenArea.retain()
  try { await vi.advanceTimersByTimeAsync(STEP_MS) } finally { release() }
}

/**
 * The test of one step, and the only way a step is judged: `run` mounts the list and takes the
 * step, and what it drew is held to the step's line (`about`: the rows the step is about, none
 * when left out). The step is noted as having a test here, while the file is collected.
 */
function stepIt<L extends ListName>(list: L, stepName: (typeof STEPS)[L][number], title: string, run: () => Promise<{ drawn: Drawn; about?: readonly string[] }>): void {
  const place = `${list}${SEP}${stepName}`
  tested.push(place)
  it(title, async () => {
    const { drawn, about = [] } = await run()
    expect(judge(drawn, about, place, lineOf(list, stepName)), said(drawn, about)).toEqual([])
    expect(countsApart(drawn)).toEqual([])
  })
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

  stepIt(LIST, 'click a row', 'a click on a row draws the row left and the row picked', async () => {
    const host = await open()
    const drawn = await step(() => click(host.querySelector(`[data-key="${keyOf(23)}"]`)!))
    expect(host.querySelector(`[data-key="${keyOf(23)}"]`)!.getAttribute('aria-selected'), 'the click picked the row').toBe('true')
    return { drawn, about: ['main', keyOf(23)] }
  })

  stepIt(LIST, 'one task:updated', 'a task:updated for one row draws that row', async () => {
    await open()
    const drawn = await step(() => page.setTasks!((tasks) => tasks.map((t) => (t.id === 'lead-9' ? { ...t, title: 'Rose bed lead' } : t))))
    return { drawn, about: [keyOf(9)] }
  })

  stepIt(LIST, 'a minute passes', 'a minute passing draws the rows whose words moved with it', async () => {
    await open()
    return { drawn: await step(noop, MIN), about: Object.keys(RECENT).map((i) => keyOf(Number(i))) }
  })

  stepIt(LIST, 'full screen in and out', 'a full screen sheet coming and going draws no row', async () => {
    await open()
    return { drawn: await step(enterAndExit) }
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

  stepIt(LIST, 'a new array of the same ids', 'given a new array of the same ids in the same order draws no row', async () => {
    const host = await mount(h(Owner), { row: 'SortableRow', rows: ROWS })
    expect(host.querySelectorAll('[data-id]').length).toBe(ROWS)
    return { drawn: await step(() => page.draw!([...IDS])) }
  })
})

describe('the rail and the side bar column beside Home', () => {
  const LIST = 'side bars'
  const PARTS = ['Sidebar', 'HomeCompanionPanel', 'CompanionColumn'] as const
  const noop = () => {}

  // No row here: every component that runs is outside the rows, and the line names the three parts at 0.
  stepIt(LIST, 'full screen in and out', 'a full screen sheet coming and going draws neither, nor anything in them, with no side bar open', async () => {
    await mount(h(MemoryRouter, null, h(NotificationProvider, null,
      h(Sidebar, { asideRef: { current: null }, open: true, collapsed: false, isMobile: false, onNavigate: noop, onToggleCollapse: noop }),
      h(HomeCompanionPanel, { calendarOpen: false, scratchpadOpen: false, onCloseCalendar: noop, onCloseScratchpad: noop, tasks: [] }),
    )), { parts: PARTS })
    return { drawn: await step(enterAndExit) }
  })
})

describe('the commit read', () => {
  /** A list as the app's are: a memo'd row, and a part inside each row that hears a store of its own. */
  const store = { n: 0, heard: new Set<() => void>() }
  const hear = (on: () => void) => { store.heard.add(on); return () => { store.heard.delete(on) } }
  function Badge() { return h('i', null, useSyncExternalStore(hear, () => store.n)) }
  const Row = memo(function Row({ row }: { row: { key: string } }) { return h('li', { 'data-key': row.key }, h(Badge)) })
  const ROWS_HERE = [{ key: 'a' }, { key: 'b' }, { key: 'c' }]
  function Small() { return h('ul', null, ROWS_HERE.map((row) => h(Row, { key: row.key, row }))) }

  it('counts a part under a row in that row, also when the row itself is passed over, and the step is red for it', async () => {
    await mount(h(Small), { row: 'Row', rows: ROWS_HERE.length })
    const drawn = await step(() => { store.n++; for (const on of [...store.heard]) on() })
    expect(drawn.within, 'no Row ran: only the part inside each').toEqual({ a: { Badge: 1 }, b: { Badge: 1 }, c: { Badge: 1 } })
    expect(drawn.apart).toEqual({})
    expect(judge(drawn, [], 'a small list > a store moves', { row: { Row: 1 }, page: {} })).toEqual([
      'row a: Badge 1 drawn in a step that is not about it',
      'row b: Badge 1 drawn in a step that is not about it',
      'row c: Badge 1 drawn in a step that is not about it',
    ])
  })

  it('a second listener hears the commits beside the count and takes nothing from it, until it is stopped', async () => {
    let heard = 0
    const stop = hearCommits(() => { heard++ })
    try {
      await mount(h(Small), { row: 'Row', rows: ROWS_HERE.length })
      expect(heard, 'the second listener heard the mount').toBeGreaterThan(0)
    } finally { stop() }
    const before = heard
    const drawn = await step(() => { store.n++; for (const on of [...store.heard]) on() })
    expect(heard, 'stopped, it hears no more').toBe(before)
    expect(drawn.all, 'the count goes on').toEqual({ Badge: 3 })
  })
})

describe('the counts', () => {
  it('hold a line for every step of this file and for nothing else, whichever tests ran', () => {
    const inFile = Object.fromEntries(Object.entries(COUNTS.lists).map(([list, steps]) => [list, Object.keys(steps).sort()]))
    const here = Object.fromEntries(Object.entries(STEPS).map(([list, steps]) => [list, [...steps].sort()]))
    expect(inFile, 'a line no step of this file reads holds nothing (retire it), and a step with no line is judged against nothing').toEqual(here)
    for (const steps of Object.values(COUNTS.lists)) {
      for (const line of Object.values(steps)) expect(Object.keys(line).filter((k) => k !== 'row' && k !== 'page'), 'a line holds "row" and "page" only').toEqual([])
    }
    for (const [at, n] of numbersOf(COUNTS.lists)) expect(Number.isInteger(n) && n >= 0, at).toBe(true)
  })

  it('are each read by a test of its step: every step of this file has one, whichever tests ran', () => {
    // Noted while the file was collected, so neither a filter nor the order of the tests changes it.
    const named = Object.entries(STEPS).flatMap(([list, steps]) => steps.map((stepName) => `${list}${SEP}${stepName}`))
    expect([...tested].sort(), 'a step of STEPS with no test (stepIt) has a line nothing is held to; a step with two, or a test of a step STEPS does not name, is as wrong').toEqual(named.sort())
  })

  it('only go down, against the main line: a higher number or a line that is gone has an entry that says why', () => {
    const at = atBase(COUNTS_FILE)
    const before = countsAtBase(at)
    console.info(`[row-fanout-draws] ${before.line}`)
    expect(at.unreadable, 'the ratchet would compare nothing: this run was named a base (WALNUT_DIFF_BASE) and no commit of that name is here, or the base holds the counts and git gave no text for them').toBeNull()
    expect(before.fault, 'the ratchet would compare nothing: the counts of the main line are not where this file looks').toBeNull()
    const base = before.text ? JSON.parse(before.text) as CountsFile : null
    if (base) expect(typeof base.lists, 'the counts file on the main line is in another shape (it has no "lists"), so nothing here was compared with it').toBe('object')
    const { faults, excused } = movedUp(base, COUNTS)
    for (const line of excused) console.info(`[row-fanout-draws] ${line}`)
    expect(faults).toEqual([])
  })
})

describe('the guard catches', () => {
  const PLACE = 'list > step'
  const line: Line = { row: { Row: 1, Avatar: 1 }, page: { List: 1 } }
  const one = { Row: 1, Avatar: 1 }

  it('a row drawn in a step that is not about it, and a row drawn once too often', () => {
    expect(judge({ within: { a: one }, apart: { List: 1 } }, ['a'], PLACE, line)).toEqual([])
    expect(judge({ within: { a: one, b: one, c: { Row: 2, Avatar: 2 } }, apart: { List: 1 } }, ['a'], PLACE, line)).toEqual([
      'row b: Row 1, Avatar 1 drawn in a step that is not about it',
      'row c: Row 2, Avatar 2 drawn in a step that is not about it',
    ])
    expect(judge({ within: { a: { Row: 2, Avatar: 1 } }, apart: { List: 1 } }, ['a'], PLACE, line)).toEqual(['row a: Row was drawn 2 time(s), 1 allowed'])
    expect(judge({ within: { a: one }, apart: { List: 3 } }, ['a'], PLACE, line)).toEqual(['List was drawn 3 time(s), 1 allowed'])
  })

  it('a part inside every row drawn while the rows themselves are passed over', () => {
    expect(judge({ within: { a: one, b: { Avatar: 1 }, c: { Avatar: 1 } }, apart: { List: 1 } }, ['a'], PLACE, line)).toEqual([
      'row b: Avatar 1 drawn in a step that is not about it',
      'row c: Avatar 1 drawn in a step that is not about it',
    ])
  })

  it('a component the step\'s line does not name, in a row the step is about and outside the rows, and says in one go what to add and where', () => {
    expect(judge({ within: { a: { ...one, Badge: 1 } }, apart: { List: 1 } }, ['a'], PLACE, line)).toEqual([
      `row a: Badge was drawn 1 time(s) and the step's line does not name it. Find what draws it. If the step should draw it: in ${COUNTS_FILE}, name it in the line at "list > step > row > Badge" with its count, and add {"at": "list > step > row > Badge", "from": 0, "to": 1, "why": "<20 letters or more>"} under "raised" (asked for when the main line has this step)`,
    ])
    // A part of the page that takes over what its parent heard: the parent stays at its number, the part is new.
    expect(judge({ within: {}, apart: { FullScreenWatch: 2 } }, [], 'side bars > full screen in and out', { page: { Sidebar: 0 } })).toEqual([
      `FullScreenWatch was drawn 2 time(s) and the step's line does not name it. Find what draws it. If the step should draw it: in ${COUNTS_FILE}, name it in the line at "side bars > full screen in and out > page > FullScreenWatch" with its count, and add {"at": "side bars > full screen in and out > page > FullScreenWatch", "from": 0, "to": 2, "why": "<20 letters or more>"} under "raised" (asked for when the main line has this step)`,
    ])
  })

  it('one of the rows a step is about not drawn as its line says, while another is', () => {
    expect(judge({ within: { a: one }, apart: { List: 1 } }, ['a', 'b'], PLACE, line)).toEqual([
      `row b: Row was drawn 0 time(s) and its line says 1: the row was not drawn as the step should draw it (when every row the step is about says so, lower it in ${COUNTS_FILE})`,
      `row b: Avatar was drawn 0 time(s) and its line says 1: the row was not drawn as the step should draw it (when every row the step is about says so, lower it in ${COUNTS_FILE})`,
    ])
  })

  it('a count that is behind what the app does now, and a step with no counts', () => {
    expect(judge({ within: { a: one }, apart: {} }, ['a'], PLACE, line)).toEqual([`List was drawn 0 time(s) and 1 are allowed: lower it in ${COUNTS_FILE}`])
    expect(judge({ within: {}, apart: {} }, [], PLACE, undefined)).toEqual([`no counts for "list > step" in ${COUNTS_FILE}`])
  })

  const WHY = 'the head was split out of the list: the same work under two names'
  const base: CountsFile = { lists: { list: { step: { row: { Row: 1 }, page: { List: 2, Head: 1 } }, 'another step': { page: { List: 1 } } } } }
  const raise = (at: string, n: number, had: string, from: number): string => `${at}: ${n}, ${had}. A count only goes down: find what draws it again, or name it under "raised" (from ${from}, to ${n}) with why`

  it('a count raised over the main line\'s, and not a lowered one, a new step or a new list', () => {
    const now: CountsFile = { lists: { list: { step: { row: { Row: 2 }, page: { List: 1, Head: 1 } }, 'another step': { page: { List: 1 } }, 'a new step': { row: { Row: 5 } } }, 'a new list': { step: { row: { Row: 3 } } } } }
    expect(movedUp(base, now)).toEqual({ excused: [], faults: [raise('list > step > row > Row', 2, '1 on the main line', 1)] })
    expect(movedUp(null, now), 'nothing to compare with').toEqual({ faults: [], excused: [] })
  })

  it('a component newly named in a step the main line has: it stood at 0 there, and the entry a step\'s fault spells out lets it through', () => {
    const now: CountsFile = { lists: { list: { step: { row: { Row: 1, Badge: 1 }, page: { List: 2, Head: 1 } }, 'another step': { page: { List: 1, Foot: 0 } } } } }
    expect(movedUp(base, now).faults).toEqual([raise('list > step > row > Badge', 1, 'not named in this step on the main line', 0)])
    expect(movedUp(base, { ...now, raised: [{ at: 'list > step > row > Badge', from: 0, to: 1, why: WHY }] }).faults).toEqual([])
  })

  it('a component dropped from a step, a step dropped, a list dropped, and a step that draws nothing dropped', () => {
    expect(movedUp(base, { lists: { list: { step: { row: { Row: 1 }, page: { List: 2 } }, 'another step': { page: { List: 1 } } } } }).faults)
      .toEqual([`list > step > page > Head: 1 on the main line, and not in this file. ${GONE}`])
    expect(movedUp(base, { lists: { list: { step: { row: { Row: 1 }, page: { List: 2, Head: 1 } } } } }).faults)
      .toEqual([`list > another step > page > List: 1 on the main line, and not in this file. ${GONE}`])
    expect(movedUp(base, { lists: {} }).faults).toEqual([
      `list > step > row > Row: 1 on the main line, and not in this file. ${GONE}`,
      `list > step > page > List: 2 on the main line, and not in this file. ${GONE}`,
      `list > step > page > Head: 1 on the main line, and not in this file. ${GONE}`,
      `list > another step > page > List: 1 on the main line, and not in this file. ${GONE}`,
    ])
    // No number to miss, and a line all the same: the step whose line says that nothing is drawn.
    const still: CountsFile = { lists: { list: { step: { row: { Row: 1 } }, 'a still step': { row: {}, page: {} } } } }
    const without: Lists = { list: { step: { row: { Row: 1 } } } }
    expect(movedUp(still, { lists: without }).faults).toEqual([`list > a still step: a step of the main line, and not in this file. ${GONE}`])
    expect(movedUp(still, { lists: without, retired: [{ at: 'list > a still step', why: WHY }] })).toEqual({ faults: [], excused: [`retired: list > a still step (a step that draws nothing on the main line): ${WHY}`] })
  })

  it('a step renamed to carry higher numbers: a step that comes while another leaves is held to the old one\'s numbers, retired or not', () => {
    const lists: Lists = { list: { step: { row: { Row: 1 }, page: { List: 2, Head: 1 } }, 'the step renamed': { page: { List: 9 } } } }
    const pair = 'list: the step(s) "another step" left and "the step renamed" came in one change, so the new numbers are held to nothing. If one is the other under a new name, say so under "renamed" ({"from": "list > <old step>", "to": "list > <new step>", "why": ...}) and it is held to the old numbers; a step that is really new lands in a change of its own'
    expect(movedUp(base, { lists }).faults).toEqual([`list > another step > page > List: 1 on the main line, and not in this file. ${GONE}`, pair])
    // The old name retired with a reason: its line is excused, and the new name is still not free.
    expect(movedUp(base, { lists, retired: [{ at: 'list > another step', why: WHY }] }).faults).toEqual([pair])
    // Said to be the old step renamed: 9 where the old name has 1 is a raise like any other.
    const renamed: Renamed[] = [{ from: 'list > another step', to: 'list > the step renamed', why: WHY }]
    expect(movedUp(base, { lists, renamed }).faults).toEqual([raise('list > the step renamed > page > List', 9, '1 on the main line (as list > another step > page > List)', 1)])
    expect(movedUp(base, { lists: { list: { ...lists.list!, 'the step renamed': { page: { List: 1 } } } }, renamed }))
      .toEqual({ faults: [], excused: [`renamed: list > another step is list > the step renamed here, held to the numbers of its old name: ${WHY}`] })
  })

  it('a list renamed and a component renamed: each is held to the numbers of its old name by one entry', () => {
    const pair = 'the list(s) "list" left and "the list renamed" came in one change, so the new numbers are held to nothing. If one is the other under a new name, say so under "renamed" ({"from": "<old list>", "to": "<new list>", "why": ...}) and it is held to the old numbers; a list that is really new lands in a change of its own'
    const moved: Lists = { 'the list renamed': base.lists.list! }
    expect(movedUp(base, { lists: moved }).faults).toEqual([
      `list > step > row > Row: 1 on the main line, and not in this file. ${GONE}`,
      `list > step > page > List: 2 on the main line, and not in this file. ${GONE}`,
      `list > step > page > Head: 1 on the main line, and not in this file. ${GONE}`,
      `list > another step > page > List: 1 on the main line, and not in this file. ${GONE}`,
      pair,
    ])
    expect(movedUp(base, { lists: moved, renamed: [{ from: 'list', to: 'the list renamed', why: WHY }] }).faults).toEqual([])
    const head: Renamed = { from: 'list > step > page > Head', to: 'list > step > page > Top', why: WHY }
    const top = (n: number): Lists => ({ list: { step: { row: { Row: 1 }, page: { List: 2, Top: n } }, 'another step': { page: { List: 1 } } } })
    expect(movedUp(base, { lists: top(1), renamed: [head] }).faults).toEqual([])
    expect(movedUp(base, { lists: top(2), renamed: [head] }).faults).toEqual([raise('list > step > page > Top', 2, '1 on the main line (as list > step > page > Head)', 1)])
  })

  it('a "renamed" entry that names nothing the main line has (one that has landed) moves nothing and excuses nothing', () => {
    const landed: Renamed[] = [{ from: 'list > the step of before', to: 'list > step', why: WHY }]
    expect(movedUp(base, { lists: base.lists, renamed: landed })).toEqual({ faults: [], excused: [] })
    expect(movedUp(base, { lists: { list: { step: base.lists.list!.step! } }, renamed: landed }).faults)
      .toEqual([`list > another step > page > List: 1 on the main line, and not in this file. ${GONE}`])
  })

  it('and lets each through with an entry that says why, which it hands back to be printed', () => {
    expect(movedUp(base, {
      lists: { list: { step: { row: { Row: 1 }, page: { List: 3 } } } },
      raised: [{ at: 'list > step > page > List', from: 2, to: 3, why: WHY }],
      retired: [{ at: 'list > step > page > Head', why: WHY }, { at: 'list > another step', why: WHY }],
    })).toEqual({ faults: [], excused: [
      `retired: list > step > page > Head (1 on the main line): ${WHY}`,
      `retired: list > another step > page > List (1 on the main line): ${WHY}`,
      `raised: list > step > page > List from 2 to 3: ${WHY}`,
    ] })
  })

  it('an entry with no reason, one that names other numbers than the raise it is for, and a "renamed" entry of two kinds of place', () => {
    const now: CountsFile = { lists: { list: { step: { row: { Row: 1 }, page: { List: 4, Head: 1 } }, 'another step': { page: { List: 1 } } } } }
    expect(movedUp(base, { ...now, raised: [{ at: 'list > step > page > List', from: 2, to: 3, why: WHY }] }).faults).toEqual([raise('list > step > page > List', 4, '2 on the main line', 2)])
    expect(movedUp(base, { ...now, raised: [{ at: 'list > step > page > List', from: 2, to: 4, why: 'needed' }] }).faults).toEqual([
      'an entry under "raised" or "retired" names its place ("at") and gives a reason of 20 letters or more ("why"): {"at":"list > step > page > List","from":2,"to":4,"why":"needed"}',
      raise('list > step > page > List', 4, '2 on the main line', 2),
    ])
    const form = 'an entry under "renamed" names the old place ("from") and the new one ("to"), both a list, both a step or both a component, and gives a reason of 20 letters or more ("why")'
    const wrong: Renamed[] = [{ from: 'list > step', to: 'list', why: WHY }, { from: 'list', to: 'the list renamed', why: 'shorter' }, { from: 'list > step > row', to: 'list > step > page', why: WHY }]
    expect(movedUp(null, { lists: {}, renamed: wrong }).faults).toEqual(wrong.map((entry) => `${form}: ${JSON.stringify(entry)}`))
  })

  it('counts moved to another path: read where the main line has them, and a fault when they are not found there', () => {
    const none: BaseRead = { commit: 'c0ffee0c0ffee0c0ffee', from: 'WALNUT_DIFF_BASE=main', text: null, unreadable: null }
    const fake = (answers: Record<string, string>): Git => (args) => answers[args.join(' ')] ?? ''
    const renames = `diff --name-status -M --diff-filter=R ${none.commit}`
    const oldCounts = COUNTS_FILE.replace('row-fanout-draws', 'an-old-name')
    const oldSelf = THIS_FILE.replace('row-fanout-draws', 'an-old-name')
    // On the main line at this path: as atBase read it, and git is asked nothing.
    expect(countsAtBase({ ...none, text: '{"lists":{}}' }, fake({}))).toEqual({ text: '{"lists":{}}', line: `compared with ${COUNTS_FILE} at c0ffee0c0ffe (WALNUT_DIFF_BASE=main)`, fault: null })
    // Neither the counts nor this test there: the land that brings the ratchet.
    expect(countsAtBase(none, fake({}))).toEqual({ text: null, line: `c0ffee0c0ffe (WALNUT_DIFF_BASE=main) holds no ${COUNTS_FILE}: it is new there, nothing to compare`, fault: null })
    // Moved, this test with them: git shows where from, and the counts are read there.
    const moved = fake({ [renames]: `R100\t${oldSelf}\t${THIS_FILE}\nR087\t${oldCounts}\t${COUNTS_FILE}`, [`show ${none.commit}:${oldCounts}`]: '{"lists":{"list":{}}}' })
    expect(countsAtBase(none, moved)).toEqual({ text: '{"lists":{"list":{}}}', line: `compared with ${oldCounts} at c0ffee0c0ffe (WALNUT_DIFF_BASE=main): ${COUNTS_FILE} was moved from it`, fault: null })
    // The ratchet stood there and git shows no path its counts were moved from: nothing would be compared.
    const fault = (was: string): string => `c0ffee0c0ffe holds this ratchet (${was}) and no ${COUNTS_FILE}: its counts were at another path there, and git does not show this file as moved from it, so no number would be compared. Keep the counts file at its path, or move it in a change that edits nothing in it`
    expect(countsAtBase(none, fake({ [`ls-tree --name-only ${none.commit} -- ${THIS_FILE}`]: THIS_FILE })).fault).toBe(fault(THIS_FILE))
    expect(countsAtBase(none, fake({ [renames]: `R100\t${oldSelf}\t${THIS_FILE}` })).fault).toBe(fault(oldSelf))
  })

  it('the app\'s count and the commit read apart', () => {
    expect(countsApart({ all: { Row: 2, OrgChannelList: 1 }, app: { OrgChannelRow: 2, OrgChannelList: 1 } })).toEqual([])
    expect(countsApart({ all: { Row: 2 }, app: { OrgChannelRow: 3 } })).toEqual(['OrgChannelRow: the app counted 3 draw(s), the commits show 2 of Row'])
  })
})

describe('a land that changes the app runs this file', () => {
  it('for any file under the watched tree', () => {
    for (const changed of [`${WATCHED}/components/a-list-added-tomorrow.tsx`, `${WATCHED}/styles/deep/inside/another.css`, `${WATCHED}/App.tsx`]) {
      expect(landReach(import.meta.filename, changed), changed).not.toBeNull()
    }
  })
})
