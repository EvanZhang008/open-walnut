/**
 * Static render tests for the Filter bar UI (the toolbar's DisplayButton,
 * FilterHome, FilterValuesPage, FilterBar, FilterSearchResults) against a fake
 * FilterBarController. The portalled menu itself (two pages, focus, Escape)
 * is covered by tests/e2e/browser/filter-bar*.spec.ts; here every page-level
 * and row-level contract is pinned without a browser.
 */
import { describe, expect, it, vi } from 'vitest'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { parseHTML } from 'linkedom'
import type { TaskPhase } from '../../src/core/types'
import type {
  DisplayMenuProps,
  FilterBarController,
  FilterDim,
  FilterLists,
  FilterState,
} from '../../web/src/components/tasks/filter-bar-types'
import { buildFilterChips, clearedState, dimValues } from '../../web/src/components/tasks/filter-bar-model'
import { searchFilterDims } from '../../web/src/components/tasks/filter-bar-search'
import { filterCountText, searchPlaceholder } from '../../web/src/components/tasks/FilterMenu'
import { DisplayButton, displayButtonTitle } from '../../web/src/components/tasks/DisplayMenu'
import { badgeText } from '../../web/src/components/tasks/filter-home-model'
import { FilterHome, takeHomeSnapshot } from '../../web/src/components/tasks/FilterHome'
import { FilterValuesPage } from '../../web/src/components/tasks/FilterValuesPage'
import { clickMode, filterOptions, type FilterWriter } from '../../web/src/components/tasks/FilterValueList'
import { FilterBar } from '../../web/src/components/tasks/FilterBar'
import { RouteShownContext } from '../../web/src/contexts/RouteShownContext'
import { FilterSearchResults, addFromSearch, type SearchItem } from '../../web/src/components/tasks/FilterSearchResults'
import { STATUS_OPTIONS } from '../../web/src/components/tasks/TaskStatusControl'

// The menu's display rows reach the toast context (useNavigationPreference), whose
// provider pulls in the markdown renderer and DOMPurify, which need a real DOM.
vi.mock('@/contexts/notifications', () => ({ useNotifications: () => ({ notify: () => {} }), useNotificationActions: () => ({ notify: () => {} }) }))

const CHECK_POINTS = 'points="3 8.5 6.5 12 13 4.5"'
const TWO_SOURCES = [{ id: 'local', label: 'Local' }, { id: 'ms-todo', label: 'Microsoft To Do' }]

function lists(over: Partial<FilterLists> = {}): FilterLists {
  return {
    loading: false, projects: ['Home', 'Garden'], sources: [{ id: 'local', label: 'Local' }], tags: [], sprints: [],
    showPriority: false, tagLabel: (t: string) => t.replace(/^label:/, ''), ...over,
  }
}

function controller(over: Partial<FilterBarController> & { state?: FilterState; lists?: FilterLists } = {}): FilterBarController {
  const l = over.lists ?? lists()
  const state = over.state ?? clearedState()
  return {
    state, lists: l, chips: buildFilterChips(state, l), facets: { project: { Home: 3, Garden: 2 } },
    count: 5, archiveLoading: false, search: { active: false, includeComplete: null }, viewItem: null, recent: [],
    apply: vi.fn(), clearAll: vi.fn(), openDisplay: vi.fn(), menuOpen: false, setMenuOpen: vi.fn(),
    buttonRef: { current: null }, rowRef: { current: null }, listScrollRef: { current: null },
    ...over,
  }
}

/** A static render never writes; the stub only has to satisfy the prop. */
function writer(c: FilterBarController): FilterWriter {
  return { state: () => c.state, write: vi.fn() }
}

function dom(html: string): Document {
  return parseHTML(`<!doctype html><html><body>${html}</body></html>`).document as unknown as Document
}

/** Page one of the menu. */
function home(c: FilterBarController, moreOpen = false): Document {
  return dom(renderToStaticMarkup(createElement(FilterHome, {
    controller: c,
    snap: takeHomeSnapshot(c),
    moreOpen,
    onMoreOpenChange: () => {},
    onOpenDim: () => {},
    onClear: () => {},
  })))
}

/** Page two of the menu for `dim`, rows in the order the menu freezes at open. */
function page(c: FilterBarController, dim: FilterDim, query = ''): Document {
  return dom(renderToStaticMarkup(createElement(FilterValuesPage, {
    controller: c,
    writer: writer(c),
    dim,
    options: dimValues(dim, c.state, c.lists),
    query,
    onBack: () => {},
  })))
}

function bar(c: FilterBarController): Document {
  return dom(renderToStaticMarkup(createElement(FilterBar, { controller: c })))
}

const shownDims = (doc: Document) =>
  Array.from(doc.querySelectorAll('.fb-home[data-section="filters"] > .fb-prop')).map((el) => el.getAttribute('data-filter-dim'))
const foldedDims = (doc: Document) =>
  Array.from(doc.querySelectorAll('#fb-more-body .fb-prop')).map((el) => el.getAttribute('data-filter-dim'))
const summary = (doc: Document, dim: string) => doc.querySelector(`.fb-prop[data-filter-dim="${dim}"] .fb-prop-summary`)
const opt = (doc: Document, value: string) => doc.querySelector(`.fb-opt-body[data-filter-value="${value}"]`)
const pressed = (doc: Document, value: string) => opt(doc, value)?.getAttribute('aria-pressed') ?? null
const labels = (doc: Document) => Array.from(doc.querySelectorAll('.fb-opt-label')).map((el) => el.textContent)

function withState(patch: Partial<FilterState>): FilterState {
  return { ...clearedState(), ...patch }
}

describe('FilterHome: the first page', () => {
  it('C3: the defaults read Open, Any and Available now, drawn muted', () => {
    const doc = home(controller())
    expect(summary(doc, 'status')?.textContent).toBe('Open')
    expect(summary(doc, 'project')?.textContent).toBe('Any')
    expect(summary(doc, 'date')?.textContent).toBe('Available now')
    for (const dim of ['status', 'project', 'date']) expect(summary(doc, dim)?.className).toContain('is-default')
    expect(doc.querySelector('.fb-prop[data-filter-dim="status"]')?.getAttribute('title')).toBe('Status: Open')
  })

  it('C4: Status, Project, Date rows, then More filters with the folded names (Source among them); no Pinned; fold closed', () => {
    const doc = home(controller({ lists: lists({ sources: TWO_SOURCES }) }))
    expect(shownDims(doc)).toEqual(['status', 'project', 'date'])
    expect(doc.querySelectorAll('[data-filter-dim="pinned"]').length).toBe(0)
    const more = doc.querySelector('#fb-more-body')!
    expect(more.hasAttribute('hidden')).toBe(true)
    expect(foldedDims(doc)).toEqual(['source', 'blocked', 'time'])
    const toggle = doc.querySelector('.fb-item.fb-more-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe('fb-more-body')
    expect(toggle.querySelector('.fb-item-text')?.textContent).toBe('More filters')
    expect(toggle.querySelector('.fb-prop-summary')?.textContent).toBe('Source, Blocked, Time window')
    expect(home(controller(), true).querySelector('#fb-more-body')?.hasAttribute('hidden')).toBe(false)
  })

  it('C4 fresh user: one Filter group titled Filter, no Clear while nothing is set, nothing else', () => {
    const doc = home(controller({ lists: lists({ sources: TWO_SOURCES }) }))
    const group = doc.querySelector('.fb-home.fb-group[data-section="filters"]')!
    expect(group).not.toBeNull()
    expect(doc.querySelectorAll('.fb-group').length).toBe(1)
    expect(doc.querySelectorAll('.fb-group-title').length).toBe(1)
    expect(group.querySelector('.fb-group-title')?.textContent).toBe('Filter')
    expect(doc.querySelector('.fb-group-action')).toBeNull()
    expect(doc.body.textContent).not.toContain('Clear')
    const items = Array.from(doc.querySelectorAll('.fb-item')).filter((el) => !el.closest('#fb-more-body'))
    expect(items.map((el) => el.getAttribute('data-filter-dim') ?? 'more')).toEqual(['status', 'project', 'date', 'more'])
  })

  it('a set filter puts Clear in the Filter title; it clears every filter', () => {
    const onClear = vi.fn()
    const c = controller({ state: withState({ projects: ['Garden'] }) })
    const doc = dom(renderToStaticMarkup(createElement(FilterHome, {
      controller: c, snap: takeHomeSnapshot(c), moreOpen: false, onMoreOpenChange: () => {}, onOpenDim: () => {}, onClear,
    })))
    const clear = doc.querySelector('.fb-group-title > button.btn.btn-link.fb-group-action')!
    expect(clear.textContent).toBe('Clear')
    expect(clear.getAttribute('type')).toBe('button')
    expect(doc.querySelector('.fb-group-title > span')?.textContent).toBe('Filter')
  })

  it('C34: Source shows only with two sources; Priority only with show_priority, folded', () => {
    expect(home(controller()).querySelector('[data-filter-dim="source"]')).toBeNull()
    expect(home(controller({ lists: lists({ sources: TWO_SOURCES }) })).querySelector('.fb-prop[data-filter-dim="source"]')).not.toBeNull()
    expect(home(controller()).querySelector('[data-filter-dim="priority"]')).toBeNull()
    expect(foldedDims(home(controller({ lists: lists({ showPriority: true }) })))).toEqual(['priority', 'blocked', 'time'])
  })

  it('C29: a folded property that is set is promoted to the first rows, with its value; Loading while projects load', () => {
    const c = controller({ state: withState({ blocked: false, tagsAny: ['label:urgent'] }), lists: lists({ tags: ['label:urgent'] }) })
    const doc = home(c, true)
    expect(shownDims(doc)).toEqual(['status', 'project', 'date', 'blocked', 'tags'])
    expect(foldedDims(doc)).toEqual(['time'])
    expect(summary(doc, 'blocked')?.textContent).toBe('Not blocked')
    expect(summary(doc, 'tags')?.textContent).toBe('urgent')
    expect(summary(doc, 'tags')?.className).not.toContain('is-default')
    expect(doc.querySelector('.fb-more-toggle .fb-prop-summary')?.textContent).toBe('Time window')
    const loading = home(controller({ lists: lists({ loading: true, projects: [] }) }))
    expect(summary(loading, 'project')?.textContent).toBe('Loading')
  })

  it('summaries use the chip words: Home, Garden; Not started, Needs you', () => {
    const doc = home(controller({ state: withState({ projects: ['Home', 'Garden'], status: ['TODO', 'NEED_ACTION'] as TaskPhase[] }) }))
    expect(summary(doc, 'project')?.textContent).toBe('Home, Garden')
    expect(summary(doc, 'status')?.textContent).toBe('Not started, Needs you')
    expect(summary(doc, 'project')?.className).not.toContain('is-default')
  })

  it('C12 + C13 + C22: no native checkbox or select, no tier words, no dashes or multiplication sign', () => {
    const doc = home(controller({ lists: lists({ sources: TWO_SOURCES }), state: withState({ projects: ['Home'] }) }), true)
    expect(doc.querySelectorAll('input[type="checkbox"], select').length).toBe(0)
    const text = doc.body.textContent ?? ''
    for (const word of ['Focus', 'Satellite', 'Backlog', 'Parked', 'tier']) expect(text).not.toContain(word)
    for (const el of Array.from(doc.querySelectorAll('[title]'))) {
      expect(el.getAttribute('title') ?? '').not.toMatch(/tier|focus|satellite|backlog|parked/i)
    }
    // En dash, em dash, multiplication sign, check mark glyph.
    expect(doc.body.innerHTML).not.toMatch(/[\u2013\u2014\u00D7\u2713]/)
  })
})

describe('FilterValuesPage: the second page', () => {
  it('C3: defaults press the three open statuses; Available now on the Date page', () => {
    const doc = page(controller(), 'status')
    expect(['Not started', 'Working', 'Needs you', 'Waiting', 'Completed'].map((v) => pressed(doc, v)))
      .toEqual(['true', 'true', 'true', 'false', 'false'])
    const date = page(controller(), 'date')
    expect(date.querySelector('[data-date-value="now"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(Array.from(date.querySelectorAll('.fb-opt-body')).map((el) => el.getAttribute('data-date-value')))
      .toEqual(['now', '', 'overdue', 'this-week'])
  })

  it('Status: an Open row over Not started, Working and Needs you; a dash while part of it is on', () => {
    const doc = page(controller(), 'status')
    const open = opt(doc, 'Open')!
    expect(open.getAttribute('data-status-group')).toBe('open')
    expect(open.getAttribute('aria-pressed')).toBe('true')
    // The open block is all that is picked: the Open row cannot be turned off.
    expect(open.getAttribute('aria-disabled')).toBe('true')
    expect(doc.querySelector('[aria-label="Only Open"]')).toBeNull()
    const children = Array.from(doc.querySelectorAll('.fb-opt.is-child .fb-opt-label')).map((el) => el.textContent)
    expect(children).toEqual(['Not started', 'Working', 'Needs you'])
    const some = page(controller({ state: withState({ status: ['TODO', 'COMPLETE'] as TaskPhase[] }) }), 'status')
    expect(opt(some, 'Open')?.getAttribute('aria-pressed')).toBe('mixed')
    expect(opt(some, 'Open')?.querySelector('.fb-check-dash')).not.toBeNull()
    expect(opt(some, 'Open')?.hasAttribute('aria-disabled')).toBe(false)
    expect(some.querySelector('[aria-label="Only Open"]')).not.toBeNull()
    const none = page(controller({ state: withState({ status: ['COMPLETE'] as TaskPhase[] }) }), 'status')
    expect(opt(none, 'Open')?.getAttribute('aria-pressed')).toBe('false')
  })

  it('every page tags its default: Open, Available now, and an Any row for the rest', () => {
    const tag = (doc: Document) => Array.from(doc.querySelectorAll('.fb-opt-default')).map((el) => el.closest('.fb-opt-body')?.getAttribute('data-filter-value'))
    const c = controller({ lists: lists({ sources: TWO_SOURCES, tags: ['label:urgent'], sprints: ['S1'], showPriority: true }) })
    expect(tag(page(c, 'status'))).toEqual(['Open'])
    expect(tag(page(c, 'date'))).toEqual(['Available now'])
    const any: Record<string, string> = {
      project: 'Any project', source: 'Any source', priority: 'Any priority', blocked: 'Any', tags: 'Any tag', sprint: 'Any sprint', time: 'Any time',
    }
    for (const [dim, label] of Object.entries(any)) {
      const doc = page(c, dim as FilterDim)
      expect(tag(doc), dim).toEqual([label])
      expect(doc.querySelector('.fb-opt-body')?.getAttribute('data-filter-value'), dim).toBe(label)
      expect(pressed(doc, label), dim).toBe('true')
      expect(doc.querySelector('.fb-opt-default')?.textContent).toBe('Default')
    }
    // Set, the Any row is no longer pressed.
    expect(pressed(page(controller({ state: withState({ projects: ['Garden'] }) }), 'project'), 'Any project')).toBe('false')
  })

  it('head: Back to all filters, the property name, Reset only while the property is set', () => {
    const doc = page(controller(), 'project')
    const head = doc.querySelector('.fb-page[data-filter-dim="project"] .fb-page-head')!
    expect(head.querySelector('.fb-back')?.getAttribute('aria-label')).toBe('Back to all filters')
    expect(head.querySelector('.fb-page-title')?.textContent).toBe('Project')
    expect(head.querySelector('.fb-page-reset')).toBeNull()
    const set = page(controller({ state: withState({ projects: ['Garden'] }) }), 'project')
    expect(set.querySelector('.fb-page-head .btn.btn-link.fb-page-reset')?.textContent).toBe('Reset')
    expect(page(controller(), 'time').querySelector('.fb-page-title')?.textContent).toBe('Time window')
  })

  it('C28: 30 projects are 30 rows in board order, no "N more"; with Inbox, Inbox first with its title', () => {
    const names = Array.from({ length: 30 }, (_, i) => `Project ${String(i + 1).padStart(2, '0')}`)
    const doc = page(controller({ lists: lists({ projects: names }) }), 'project')
    expect(labels(doc)).toEqual(['Any project', ...names])
    expect(doc.body.textContent).not.toMatch(/\d+ more/)
    const inbox = page(controller({ lists: lists({ projects: ['', ...names] }) }), 'project')
    const first = inbox.querySelector('.fb-opt-body:not([data-default-row])')!
    expect(first.getAttribute('data-filter-value')).toBe('Inbox')
    expect(first.getAttribute('title')).toBe('Tasks with no project')
    expect(inbox.querySelectorAll('.fb-opt-body:not([data-default-row])').length).toBe(31)
  })

  it('G13: checklist rows draw a square, a count slot and an Only button out of the Tab order; no add square', () => {
    const doc = page(controller({ state: withState({ projects: ['Garden'] }) }), 'project')
    const garden = opt(doc, 'Garden')!
    expect(garden.getAttribute('aria-pressed')).toBe('true')
    expect(garden.querySelector('.fb-check.fb-check-box svg')).not.toBeNull()
    expect(opt(doc, 'Home')?.querySelector('.fb-check.fb-check-box svg')).toBeNull()
    expect(opt(doc, 'Home')?.querySelector('.tp-count')?.textContent).toBe('3')
    expect(garden.closest('.fb-opt')?.className).toContain('is-selected')
    const only = doc.querySelector('[aria-label="Only Home"]')!
    expect(only.className).toContain('fb-only')
    expect(only.getAttribute('tabindex')).toBe('-1')
    expect(doc.querySelectorAll('[role="checkbox"], .fb-val-add').length).toBe(0)
  })

  it('single-select rows are Picked rows (colour, no tick), no count and no Only', () => {
    const doc = page(controller(), 'date')
    expect(doc.querySelectorAll('.fb-check').length).toBe(0)
    expect(doc.querySelectorAll('.fb-opt-body.wn-pick-row').length).toBe(4)
    expect(doc.querySelectorAll('.fb-only, .tp-count').length).toBe(0)
    expect(doc.querySelector('[data-date-value="now"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(opt(doc, 'Available now')?.getAttribute('title')).toBe('Hide tasks that start later. Tasks with no start date stay.')
    const blocked = page(controller(), 'blocked')
    expect(labels(blocked)).toEqual(['Any', 'Blocked', 'Not blocked'])
    expect(blocked.querySelectorAll('.fb-check-box, .fb-only').length).toBe(0)
  })

  it('C11: the last selected status is aria-disabled with the explaining title and has no Only', () => {
    const doc = page(controller({ state: withState({ status: ['COMPLETE'] as TaskPhase[] }) }), 'status')
    const v = opt(doc, 'Completed')!
    expect(v.getAttribute('aria-disabled')).toBe('true')
    expect(v.getAttribute('title')).toBe('At least one status stays on')
    expect(doc.querySelector('[aria-label="Only Completed"]')).toBeNull()
    expect(doc.querySelector('[aria-label="Only Not started"]')).not.toBeNull()
  })

  it('C61 + C50 + F04: a tick only on selected values; the STATUS_OPTIONS words; no phase icon', () => {
    const doc = page(controller(), 'status')
    const complete = opt(doc, 'Completed')!
    expect(complete.innerHTML).not.toContain(CHECK_POINTS)
    expect(complete.querySelector('svg')).toBeNull()
    const todo = opt(doc, 'Not started')!
    expect(todo.innerHTML.split(CHECK_POINTS).length - 1).toBe(1)
    expect(todo.querySelectorAll('svg').length).toBe(1)
    for (const o of STATUS_OPTIONS) {
      const el = opt(doc, o.label)
      expect(el?.textContent).toBe(o.label)
      expect(el?.querySelector('.fb-val-icon, .fb-item-icon')).toBeNull()
    }
    expect(labels(doc)).toEqual(['Open', 'Not started', 'Working', 'Needs you', 'Waiting', 'Completed'])
  })

  it('the search text filters the rows by label, case-insensitive; a miss says so', () => {
    const names = ['Walnut', 'iOS App', 'Project 20', 'Project 21']
    const c = controller({ lists: lists({ projects: names }) })
    expect(labels(page(c, 'project', 'project 2'))).toEqual(['Project 20', 'Project 21'])
    expect(labels(page(c, 'project', 'IOS'))).toEqual(['iOS App'])
    expect(page(c, 'project', 'zzqq').querySelector('[data-testid="fb-empty"]')?.textContent).toBe('No match for \u201czzqq\u201d')
    const opts = dimValues('project', c.state, c.lists)
    expect(filterOptions(opts, '  ').map((o) => o.label)).toEqual(names)
    expect(filterOptions(opts, 'nut').map((o) => o.label)).toEqual(['Walnut'])
  })

  it('Time: basis segments above the presets; the Custom editor only while Custom is on', () => {
    const doc = page(controller(), 'time')
    const basis = Array.from(doc.querySelectorAll('.fb-page-sub [data-time-basis]'))
    expect(basis.map((b) => b.getAttribute('role'))).toEqual(['radio', 'radio', 'radio'])
    expect(labels(doc)).toEqual(['Any time', '1h', '6h', '24h', '7d', '30d', 'Custom'])
    expect(doc.querySelector('.fb-custom-time')).toBeNull()
    const custom = page(controller({ state: withState({ time: { basis: 'updated', preset: 'custom', customValue: 3, customUnit: 'days' } }) }), 'time')
    expect(custom.querySelector('.fb-custom-time input[aria-label="Custom window length"]')).not.toBeNull()
    expect(pressed(custom, 'Custom')).toBe('true')
  })

  it('C12 + C22: no native checkbox or select and no dash glyphs on any page', () => {
    const c = controller({ lists: lists({ sources: TWO_SOURCES, tags: ['label:urgent'], showPriority: true }) })
    for (const dim of ['status', 'project', 'date', 'source', 'priority', 'blocked', 'tags', 'time'] as FilterDim[]) {
      const doc = page(c, dim)
      expect(doc.querySelectorAll('input[type="checkbox"], select').length, dim).toBe(0)
      expect(doc.body.innerHTML, dim).not.toMatch(/[\u2013\u2014\u00D7\u2713]/)
    }
  })

  it('a plain click toggles a multi-select row and replaces a single-select one; placeholders name the property', () => {
    for (const dim of ['status', 'project', 'source', 'priority', 'tags', 'sprint'] as FilterDim[]) expect(clickMode(dim)).toBe('toggle')
    for (const dim of ['date', 'blocked', 'time'] as FilterDim[]) expect(clickMode(dim)).toBe('replace')
    expect(searchPlaceholder(null)).toBe('Search filters and views')
    expect(searchPlaceholder('view')).toBe('Search views')
    expect(searchPlaceholder('project')).toBe('Search projects')
    expect(searchPlaceholder('tags')).toBe('Search tags')
    expect(searchPlaceholder('source')).toBe('Search sources')
    expect(searchPlaceholder('sprint')).toBe('Search sprints')
    expect(searchPlaceholder('status')).toBe('Search status')
  })
})

describe('FilterBar: the filter row', () => {
  // Shown or hidden: the scroll box is read in an effect after the commit (2026-11-16, task
  // 9bceb9f2: read in the render, it laid the page out mid-render on every draw of the bar).
  it('the task panel never reads its list geometry while rendering, hidden or shown', () => {
    const root = dom('<div></div>').querySelector('div')! as HTMLElement
    let reads = 0
    Object.defineProperty(root, 'scrollHeight', { get: () => { reads++; return 1000 } })
    Object.defineProperty(root, 'clientHeight', { get: () => { reads++; return 300 } })
    const c = controller({ listScrollRef: { current: root } })
    renderToStaticMarkup(createElement(RouteShownContext.Provider, { value: false }, createElement(FilterBar, { controller: c })))
    expect(reads).toBe(0)
    renderToStaticMarkup(createElement(RouteShownContext.Provider, { value: true }, createElement(FilterBar, { controller: c })))
    expect(reads).toBe(0)
  })
  it('renders nothing with no chip, menu closed, no view item, no search', () => {
    expect(renderToStaticMarkup(createElement(FilterBar, { controller: controller() }))).toBe('')
  })

  it('opening the menu adds no row: no placeholder floats over the tier heading or the tab bar', () => {
    // 2026-10-04: a two-line `No filters yet` row covered the Focus heading and the tab bar.
    expect(renderToStaticMarkup(createElement(FilterBar, { controller: controller({ menuOpen: true }) }))).toBe('')
    const row = bar(controller({ menuOpen: true, state: withState({ projects: ['Garden'] }) })).querySelector('.fb-row')!
    expect(row.getAttribute('role')).toBe('toolbar')
    expect(row.getAttribute('aria-label')).toBe('Active filters')
    expect(row.className).toBe('fb-row')
    expect(row.querySelector('.fb-row-empty')).toBeNull()
  })

  it('C5 + C25: a Project chip with body, x, then the count and Clear in the tail outside the chips', () => {
    const doc = bar(controller({ state: withState({ projects: ['Garden'] }), count: 2 }))
    const chip = doc.querySelector('.fb-row [data-chip-dim="project"]')!
    const body = chip.querySelector('.fb-chip-body')!
    expect(body.getAttribute('aria-haspopup')).toBe('menu')
    expect(body.getAttribute('aria-label')).toBe('Project: Garden, change')
    expect(body.textContent).toBe('Project: Garden')
    const x = chip.querySelector('.fb-chip-x')!
    expect(x.getAttribute('aria-label')).toBe('Remove Project filter')
    expect(x.getAttribute('title')).toBe('Remove')
    expect(x.textContent).not.toContain('\u00D7')
    expect(x.querySelector('svg')).not.toBeNull()
    expect(doc.querySelector('[aria-label="Clear all filters"]')?.textContent).toBe('Clear')
    const count = doc.querySelector('[data-testid="filter-count"]')!
    expect(count.textContent).toBe('2 tasks')
    expect(count.getAttribute('aria-live')).toBe('polite')
    const tail = doc.querySelector('.fb-row > .fb-row-tail')!
    expect(Array.from(tail.children).map((el) => el.getAttribute('data-testid') ?? el.getAttribute('aria-label'))).toEqual(['filter-count', 'Clear all filters'])
    expect(doc.querySelector('.fb-row-chips [data-testid="filter-count"], .fb-row-chips .fb-clear')).toBeNull()
    expect(bar(controller({ state: withState({ projects: ['Garden'] }), count: 1 })).querySelector('[data-testid="filter-count"]')?.textContent).toBe('1 task')
  })

  it('count is empty while loading and says Loading completed tasks while the archive arrives', () => {
    const s = withState({ projects: ['Garden'] })
    expect(bar(controller({ state: s, count: null })).querySelector('[data-testid="filter-count"]')?.textContent).toBe('')
    expect(bar(controller({ state: s, archiveLoading: true })).querySelector('[data-testid="filter-count"]')?.textContent).toBe('Loading completed tasks')
  })

  it('C60: Blocked and Time window chips show only the value; tags drop the label: prefix', () => {
    const doc = bar(controller({
      state: withState({ blocked: false, time: { basis: 'updated', preset: '24h', customValue: 24, customUnit: 'hours' }, tagsAny: ['label:urgent'] }),
      lists: lists({ tags: ['label:urgent'] }),
    }))
    expect(doc.querySelector('[data-chip-dim="blocked"] .fb-chip-body')?.textContent).toBe('Not blocked')
    expect(doc.querySelector('[data-chip-dim="blocked"] .fb-chip-body')?.getAttribute('aria-label')).toBe('Blocked: Not blocked, change')
    expect(doc.querySelector('[data-chip-dim="time"] .fb-chip-body')?.textContent).toBe('Updated in 24h')
    expect(doc.querySelector('[data-chip-dim="tags"] .fb-chip-val')?.textContent).toBe('urgent')
    expect(doc.body.textContent).not.toContain('label:')
  })

  it('C40: a chip whose value no task has is muted with the explaining title', () => {
    const doc = bar(controller({ state: withState({ projects: ['Gone'] }) }))
    const val = doc.querySelector('[data-chip-dim="project"] .fb-chip-val')!
    expect(val.className).toContain('is-missing')
    expect(val.getAttribute('title')).toBe('No task has this value now')
  })

  it('C70: View item has no x and is not a chip; search mode leads with the sentence and the Include completed toggle', () => {
    const view = bar(controller({ viewItem: { label: 'Pinned' } }))
    const item = view.querySelector('.fb-view-item')!
    expect(item.getAttribute('aria-label')).toBe('View: Pinned, change in Display')
    expect(item.textContent).toBe('View: Pinned')
    expect(view.querySelector('.fb-chip-x')).toBeNull()
    expect(view.querySelector('.fb-clear')).toBeNull()
    const search = bar(controller({ search: { active: true, includeComplete: { count: 3, on: false, toggle: () => {} } } }))
    // F26: with no chip the lead says the search covers every open task (every task once
    // completed ones are included); with chips, that it uses them.
    expect(search.querySelector('.fb-row-lead')?.textContent).toBe('In all open tasks')
    const withDone = bar(controller({ search: { active: true, includeComplete: { count: 3, on: true, toggle: () => {} } } }))
    expect(withDone.querySelector('.fb-row-lead')?.textContent).toBe('In all tasks')
    const scoped = bar(controller({ state: withState({ projects: ['Garden'] }), search: { active: true, includeComplete: null } }))
    expect(scoped.querySelector('.fb-row-lead')?.textContent).toBe('Search uses these filters')
    const toggle = search.querySelector('[data-testid="fb-include-completed"]')!
    expect(toggle.textContent).toBe('Include completed (3)')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
  })

  it('Include completed and Threads are the same key of the button family, each with its own pressed state', () => {
    const both = bar(controller({ search: {
      active: true,
      includeComplete: { count: 3, on: true, toggle: () => {} },
      threads: { count: 4, on: false, toggle: () => {} },
    } }))
    const inc = both.querySelector('[data-testid="fb-include-completed"]')!
    const threads = both.querySelector('[data-testid="fb-threads-toggle"]')!
    expect(inc.className).toBe('btn btn-round')
    expect(threads.className).toBe(inc.className)
    expect(inc.getAttribute('aria-pressed')).toBe('true')
    expect(threads.getAttribute('aria-pressed')).toBe('false')
    expect(threads.textContent).toBe('Threads (4)')
    expect(both.querySelector('.fb-toggle')).toBeNull()
    // The row measures the two keys against its lead (FilterBar leadDropped): the first draw holds
    // the lead whole, the keys marked as the ones it must share a line with.
    expect(Array.from(both.querySelectorAll('.fb-row-chips > [data-row-key]')).map((el) => el.getAttribute('data-testid'))).toEqual(['fb-include-completed', 'fb-threads-toggle'])
    expect(both.querySelector('.fb-row-lead')?.className).toBe('fb-row-lead')
  })
})

describe('DisplayButton: the one toolbar button', () => {
  function display(over: Partial<DisplayMenuProps> = {}): DisplayMenuProps {
    return {
      open: false, onOpenChange: vi.fn(), buttonRef: { current: null }, section: 'all', onSectionChange: vi.fn(),
      customTiers: [], quickViews: false, onQuickViewsChange: vi.fn(), viewTitleHint: null,
      order: {
        sort: 'manual', sortChoices: ['manual', 'priority', 'date', 'updated'], onSort: vi.fn(), projectSortCount: 0,
        group: 'project', onGroup: vi.fn(), note: null,
      },
      allCollapsed: false, onCollapseExpandAll: vi.fn(), showCollapse: false, ...over,
    }
  }
  const button = (c: FilterBarController, over: Partial<DisplayMenuProps> = {}) =>
    dom(renderToStaticMarkup(createElement(DisplayButton, { ...display(over), filters: c })))

  it('C2 + C3: no badge at 0, plain title, dialog popup; badge counts chips, 9+ past nine; is-active while set', () => {
    const idle = button(controller())
    const btn = idle.querySelector('button')!
    expect(btn.getAttribute('aria-label')).toBe('Display')
    expect(btn.getAttribute('title')).toBe('Display: sort, group, layout')
    expect(btn.getAttribute('aria-haspopup')).toBe('dialog')
    expect(btn.getAttribute('aria-expanded')).toBe('false')
    expect(btn.className).toContain('btn btn-ghost btn-sm')
    expect(btn.className).toContain('dm-display-btn')
    expect(btn.className).not.toContain('is-active')
    expect(btn.textContent).toBe('Display')
    expect(idle.querySelector('[data-testid="filter-badge"]')).toBeNull()
    // Closed, the menu is not drawn at all.
    expect(idle.querySelector('.fb-menu')).toBeNull()
    expect(idle.querySelectorAll('button').length).toBe(1)
    const two = button(controller({ state: withState({ projects: ['Garden'], date: '' }) }))
    expect(two.querySelector('button')?.getAttribute('title')).toBe('Display: 2 active filters, sort, group, layout')
    expect(two.querySelector('button')?.className).toContain('is-active')
    expect(two.querySelector('.tp-badge[data-testid="filter-badge"]')?.textContent).toBe('2')
    expect(badgeText(12)).toBe('9+')
    expect(badgeText(9)).toBe('9')
    expect(filterCountText(1)).toBe('1 task')
    expect(filterCountText(37)).toBe('37 tasks')
  })

  it('the title names the active filters and, with the tab bar hidden, the view', () => {
    expect(displayButtonTitle(null, 0)).toBe('Display: sort, group, layout')
    expect(displayButtonTitle(null, 1)).toBe('Display: 1 active filter, sort, group, layout')
    expect(displayButtonTitle('Pinned', 0)).toBe('Display: view Pinned, sort, group, layout')
    expect(displayButtonTitle('Pinned', 3)).toBe('Display: 3 active filters, view Pinned, sort, group, layout')
    const pinned = button(controller({ state: withState({ projects: ['Garden'] }) }), { viewTitleHint: 'Pinned', open: false })
    expect(pinned.querySelector('button')?.getAttribute('title')).toBe('Display: 1 active filter, view Pinned, sort, group, layout')
  })
})

describe('FilterSearchResults: the first page while the search box has text', () => {
  const two = lists({ sources: TWO_SOURCES })
  function draw(c: FilterBarController, query: string, items: SearchItem[]): Document {
    return dom(renderToStaticMarkup(createElement(FilterSearchResults, {
      controller: c, query, items, activeIndex: 0, alreadyOnIndex: null,
      onActiveIndexChange: () => {}, onPickView: () => {}, writer: writer(c),
    })))
  }
  /** The filter hits alone, in search order (the menu adds the view hits after them). */
  function results(c: FilterBarController, query: string): Document {
    const hits = searchFilterDims(query, c.state, c.lists).hits
    return draw(c, query, hits.map((hit) => ({ kind: 'filter' as const, hit })))
  }

  it('C26: "gard" lists only Project Garden; "doing" finds Working; a miss says Nothing matches', () => {
    const c = controller()
    const hits = Array.from(results(c, 'gard').querySelectorAll('[role="option"]'))
    expect(hits.map((h) => h.textContent)).toEqual(['ProjectGarden'])
    expect(hits[0].getAttribute('aria-selected')).toBe('true')
    expect(hits[0].className).toContain('fb-hit')
    expect(hits[0].getAttribute('data-active')).toBe('true')
    expect(hits[0].getAttribute('data-filter-dim')).toBe('project')
    expect(hits[0].getAttribute('data-filter-value')).toBe('Garden')
    expect(hits[0].querySelector('.fb-item-icon svg')).not.toBeNull()
    expect(hits[0].querySelector('.fb-hit-dim')?.textContent).toBe('Project')
    expect(hits[0].querySelector('.fb-hit-value')?.textContent).toBe('Garden')
    const doing = results(c, 'doing').querySelector('[role="option"]')
    expect(doing?.getAttribute('data-filter-value')).toBe('Working')
    expect(results(c, 'xyz').querySelector('[data-testid="fb-empty"]')?.textContent).toBe('Nothing matches \u201cxyz\u201d')
  })

  it('a view hit reads View and its label after the filter hits; the current view carries the check; no pin hint', () => {
    const c = controller()
    const garden = searchFilterDims('gard', c.state, c.lists).hits[0]
    const doc = draw(c, 'p', [
      { kind: 'filter', hit: garden },
      { kind: 'view', view: { id: 'pinned', label: 'Pinned', selected: false } },
      { kind: 'view', view: { id: 'tasks', label: 'Projects', selected: true } },
    ])
    const options = Array.from(doc.querySelectorAll('[role="option"]'))
    expect(options.map((o) => o.getAttribute('data-view-option') ?? o.getAttribute('data-filter-dim'))).toEqual(['project', 'pinned', 'tasks'])
    const pinned = doc.querySelector('.fb-hit[data-view-option="pinned"]')!
    expect(pinned.getAttribute('role')).toBe('option')
    expect(pinned.getAttribute('id')).toBe('fb-search-hit-1')
    expect(pinned.getAttribute('aria-selected')).toBe('false')
    expect(pinned.hasAttribute('data-filter-dim')).toBe(false)
    expect(pinned.querySelector('.fb-hit-dim')?.textContent).toBe('View')
    expect(pinned.querySelector('.fb-hit-value')?.textContent).toBe('Pinned')
    expect(pinned.querySelector('.fb-item-icon svg')).not.toBeNull()
    expect(pinned.hasAttribute('aria-current')).toBe(false)
    expect(pinned.querySelector('svg.check, .fb-item-check')).toBeNull()
    const current = doc.querySelector('.fb-hit[data-view-option="tasks"]')!
    expect(current.className).toContain('wn-pick-row')
    expect(current.getAttribute('aria-current')).toBe('true')
    expect(doc.querySelector('.fb-pin-hint, [data-testid="fb-empty"]')).toBeNull()
  })

  it('a selected hit is a Picked row (aria-current, its value coloured, no check); Blocked hits name no property', () => {
    const c = controller({ state: withState({ projects: ['Garden'] }) })
    const garden = results(c, 'gard').querySelector('[role="option"]')!
    expect(garden.getAttribute('aria-current')).toBe('true')
    expect(garden.getAttribute('data-pick')).toBe('browse')
    expect(garden.querySelector('.fb-hit-value')?.className).toContain('wn-pick-name')
    expect(garden.querySelectorAll('svg').length).toBe(1) // its property icon alone
    const home = results(c, 'home').querySelector('[role="option"]')!
    expect(home.hasAttribute('aria-current')).toBe(false)
    const blocked = Array.from(results(c, 'blocked').querySelectorAll('[role="option"][data-filter-dim="blocked"]'))
    expect(blocked.map((h) => h.getAttribute('data-filter-value'))).toEqual(['Blocked', 'Not blocked'])
    for (const h of blocked) expect(h.querySelector('.fb-hit-dim')).toBeNull()
  })

  it('C26b: "todo" puts Source Microsoft To Do first; Enter adds it and leaves Status alone; Enter on a selected hit is a no-op', () => {
    const c = controller({ lists: two })
    const r = searchFilterDims('todo', c.state, c.lists)
    expect(r.hits[0]).toMatchObject({ dim: 'source', value: 'ms-todo' })
    const next = addFromSearch(c.state, r.hits[0])
    expect(next.sources).toEqual(['ms-todo'])
    expect(next.status).toEqual(c.state.status)
    const todo = r.hits.find((h) => h.dim === 'status')!
    expect(todo.selected).toBe(true)
    expect(addFromSearch(c.state, todo)).toBe(c.state)
  })
})
