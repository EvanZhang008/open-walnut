/**
 * A task source is shown by its name, never by its id.
 *
 * 2026-12-23, the UI audit: Home's filter named a task's source ("Local", "Microsoft To-Do", a
 * plugin's own name). The Tasks page showed the id in four places: the View panel's Source
 * chips, its sentence ("from [ms-todo]"), its search results and the chip under the toolbar
 * ("Source: ms-todo"). The confirm before deleting a synced project, asked in two places with
 * the same words, said "synced with ms-todo". All of them name the source now, through
 * `sourceDisplayName` (web/src/components/tasks/task-move-project.ts): the plugin's own name
 * when the surface passes the installed plugins, a built-in name otherwise.
 *
 * This fails when one of those builders words a source by its id again, and when a line of
 * web/src puts a source's id where words go in one of the ways it was found written.
 *
 * What it cannot see: a new place that prints `task.source` in a way not written here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'
import { buildTaskFilterChips } from '../../web/src/components/tasks/TaskFilterChips'
import { claimedProjectDeleteMessage, sourceDisplayName } from '../../web/src/components/tasks/task-move-project'
import {
  DEFAULT_TASK_QUERY_FILTER_STATE,
  buildFilterSentence,
  searchFilterOptions,
  type TaskQueryFilterState,
} from '../../web/src/components/tasks/view-filter-model'

const PLUGINS = [{ id: 'acme-sync', name: 'Acme Tracker' }, { id: 'ms-todo', name: 'Microsoft To-Do' }]
const named = (id: string) => sourceDisplayName(id, PLUGINS)
const SOURCES = ['local', 'ms-todo', 'acme-sync']
const state: TaskQueryFilterState = { ...DEFAULT_TASK_QUERY_FILTER_STATE, sources: SOURCES }
const NAMES = ['Local', 'Microsoft To-Do', 'Acme Tracker']
// With no plugin list: the built-in names; an id nobody knows passes through (better than a guess).
const BUILT_IN = ['Local', 'Microsoft To Do', 'acme-sync']

describe('a task source is shown by its name on the Tasks page', () => {
  it('the chip under the toolbar', () => {
    const values = (name?: (id: string) => string) => buildTaskFilterChips(state, () => {}, name).filter((c) => c.key.startsWith('source:')).map((c) => c.value)
    expect(values(named)).toEqual(NAMES)
    expect(values()).toEqual(BUILT_IN)
    // The key stays the id: it is what the query holds and what a test finds the chip by.
    expect(buildTaskFilterChips(state, () => {}, named).filter((c) => c.label === 'Source').map((c) => c.key)).toEqual(SOURCES.map((s) => `source:${s}`))
  })

  it('the View panel\'s sentence', () => {
    const labels = (name?: (id: string) => string) => buildFilterSentence(state, name).flatMap((t) => (t.kind === 'chip' ? [t.label] : []))
    expect(labels(named)).toEqual(NAMES)
    expect(labels()).toEqual(BUILT_IN)
    // Removing one still removes that id.
    const first = buildFilterSentence(state, named).find((t) => t.kind === 'chip')
    expect(first?.kind === 'chip' && first.removed.sources).toEqual(['ms-todo', 'acme-sync'])
  })

  it('the View panel\'s search', () => {
    const lists = { projectOptions: [], sourceOptions: SOURCES, sprintOptions: [] }
    const labels = (name?: (id: string) => string) => searchFilterOptions(DEFAULT_TASK_QUERY_FILTER_STATE, { ...lists, sourceName: name }, 'source')
      .flatMap((g) => g.options.map((o) => o.label))
    expect(labels(named)).toEqual(NAMES)
    expect(labels()).toEqual(BUILT_IN)
    // A search finds a source by its name.
    expect(searchFilterOptions(DEFAULT_TASK_QUERY_FILTER_STATE, { ...lists, sourceName: named }, 'acme tr')[0]?.options.map((o) => o.label)).toEqual(['Acme Tracker'])
  })

  it('the confirm before deleting a synced project', () => {
    expect(claimedProjectDeleteMessage('ms-todo')).toMatch(/^This project is synced with Microsoft To Do\. /)
    expect(claimedProjectDeleteMessage('acme-sync', PLUGINS)).toMatch(/^This project is synced with Acme Tracker\. /)
    expect(claimedProjectDeleteMessage('acme-sync', PLUGINS)).not.toContain('acme-sync')
  })
})

/** Ways a source's id was found written where words go; each names the fix. */
const RAW: [RegExp, string][] = [
  [/sourceOptions\.map\(\s*\(\s*(\w+)\s*\)\s*=>\s*\(\{[^})]*label:\s*\1\s*[,}]/, 'a Source option labelled by its id: label it with the surface\'s source name (SourceName)'],
  [/synced with \$\{source\}/, 'a sentence that names the service by its id: claimedProjectDeleteMessage or sourceDisplayName'],
  [/'sources',\s*state\.sources,\s*state\.sources\s*,/, 'the sentence\'s source chips labelled by their ids: map them through the source name'],
  [/label:\s*'Source',\s*\n\s*value,\s*\n/, 'the Source chip valued by its id: sourceName(value)'],
]

describe('no line of web/src words a task source by its id', () => {
  const files = walk(WEB_SRC, ['.tsx', '.ts']).map((file) => ({
    rel: path.relative(WEB_SRC, file).split(path.sep).join('/'),
    text: fs.readFileSync(file, 'utf8'),
  }))

  it.each(RAW.map(([re, fix]) => [fix, re] as const))('%s', (_fix, re) => {
    expect(files.filter((f) => re.test(f.text)).map((f) => f.rel)).toEqual([])
  })

  it('Home\'s filter and the Tasks page ask the same function', () => {
    const text = (rel: string) => files.find((f) => f.rel === rel)?.text ?? ''
    expect(text('components/tasks/useHomeFilters.ts')).toMatch(/label:\s*sourceDisplayName\(id,\s*integrations\)/)
    expect(text('pages/DashboardPage.tsx')).toMatch(/sourceDisplayName\(id,\s*integrations\)/)
    expect(text('pages/DashboardPage.tsx')).toMatch(/querySourceName=\{sourceName\}/)
    expect(text('pages/DashboardPage.tsx')).toMatch(/<TaskFilterChips[^>]*sourceName=\{sourceName\}/)
  })
})
