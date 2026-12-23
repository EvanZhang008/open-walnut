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
 *
 * And the service has one name. The To Do plugin calls itself "Microsoft To-Do" (its manifest, the
 * Apps page, the CLI); the web said "Microsoft To Do" where no plugin list was at hand (the built-in
 * name, the project badge's tooltip, the plugin's own description) and "MS To-Do" in the delete
 * confirm, and the sync's refusals said "MS Todo". The last block fails when a string of web/src or
 * src spells it another way than the plugin's name.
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
const BUILT_IN = ['Local', 'Microsoft To-Do', 'acme-sync']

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
    expect(claimedProjectDeleteMessage('ms-todo')).toMatch(/^This project is synced with Microsoft To-Do\. /)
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

/** Other spellings of the To Do plugin's name ("Microsoft To-Do", src/integrations/ms-todo/manifest.json). */
const OTHER_SPELLING = /Microsoft To Do|Microsoft Todo|\bMS To[ -]?Do\b|\bMS Todo\b/

/** In a browser spec, whose own task titles may shorten it: only the full name misspelt. */
const OTHER_SPELLING_READ = /Microsoft To Do|Microsoft Todo/

/** Source text without its comments: prose may shorten the name, what is shown or sent may not. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}

describe('the To Do integration reads by one name', () => {
  const SRC = path.join(WEB_SRC, '../../src')
  // They read the name off the page: four stood red on main after it changed (2026-12-23).
  const SPECS = path.join(WEB_SRC, '../../tests/e2e/browser')
  const files = [...walk(WEB_SRC, ['.tsx', '.ts']), ...walk(SRC, ['.ts', '.json']), ...walk(SPECS, ['.ts'])]
    .filter((file) => !/\.test\.tsx?$/.test(file))

  it('scans the plugin and the web (the walk still finds them)', () => {
    const rels = files.map((file) => path.relative(path.join(WEB_SRC, '../..'), file).split(path.sep).join('/'))
    expect(rels).toContain('src/integrations/ms-todo/manifest.json')
    expect(rels).toContain('src/integrations/microsoft-todo.ts')
    expect(rels).toContain('web/src/components/tasks/task-move-project.ts')
    expect(rels).toContain('tests/e2e/browser/filter-bar.spec.ts')
  })

  it('no string spells it another way than the plugin\'s own name', () => {
    const hits: string[] = []
    for (const file of files) {
      const text = file.endsWith('.json') ? fs.readFileSync(file, 'utf8') : code(fs.readFileSync(file, 'utf8'))
      const other = file.startsWith(SPECS) ? OTHER_SPELLING_READ : OTHER_SPELLING
      text.split('\n').forEach((line, i) => {
        if (other.test(line)) hits.push(`${path.relative(path.join(WEB_SRC, '../..'), file)}:${i + 1} ${line.trim().slice(0, 120)}`)
      })
    }
    expect(hits, 'write "Microsoft To-Do", or name the source through sourceDisplayName').toEqual([])
  })

  it('the built-in name and the plugin\'s own name are the same words', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'integrations/ms-todo/manifest.json'), 'utf8')) as { name: string }
    expect(sourceDisplayName('ms-todo')).toBe(manifest.name)
  })
})
