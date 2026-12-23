/**
 * An applied filter is one chip (standard.md, "Other keys").
 *
 * 2026-12-23, the UI audit: Home's filter row drew a condition as `Status: To Do`, a divider and
 * a cross, in a 24 px hairline chip. /tasks drew the same thing a second way: an uppercase
 * "FILTERED BY" label, then 28 px grey keys with an uppercase name that removed the condition on
 * any press (the look of an older home panel that /tasks had kept; its comment still said "same
 * chips component as the home panel"), a tag as a tag pill, `Blocked: No` and `Updated <= 30d`
 * where Home said `Not blocked` and `Updated in 30d`. /tasks draws the row's chip now
 * (`StaticFilterChip`) in the row's words, and the old chip's rules and its component, which no
 * page drew any more, are gone.
 *
 * This fails when the old look's classes come back, when the /tasks strip stops drawing the row's
 * chip, and when a NEW class for the remove part of a chip, pill, token or filter appears that is
 * not listed below with what it belongs to: a filter is drawn with `FilterChipView` or
 * `StaticFilterChip`. The list only shrinks.
 *
 * What it cannot see: a remove part whose class names none of those four words (the View
 * panel's sentence, `vd-sc-x`, is listed by its own name), and one drawn with no class of its own.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { parseHTML } from 'linkedom'
import { walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'
import { TaskFilterChips } from '../../web/src/components/tasks/TaskFilterChips'
import { timeChipText } from '../../web/src/components/tasks/filter-bar-dims'
import { DEFAULT_FILTER_STATE } from '../../web/src/components/tasks/filter-bar-types'
import { DEFAULT_TASK_QUERY_FILTER_STATE, timeWindowLabel, type TaskQueryFilterState } from '../../web/src/components/tasks/view-filter-model'

/** Every class that names the remove part of a chip, pill, token or filter, and what it belongs to. */
const REMOVE_PARTS: Record<string, string> = {
  'fb-chip-x': 'a filter: the home row, its overflow list and the /tasks strip',
  'fb-chip-menu-remove': 'the Remove row at the foot of a filter chip\'s menu',
  'vd-sc-x': 'a condition inside the /tasks View panel\'s sentence ("Showing ... in ..."): words of a sentence, not a row of chips',
  'kanban-project-filter-x': 'the mark on the board\'s project filter, a family Chip that is on, beside the board\'s other Chips',
  'tag-chip-remove': 'a tag',
  'mail-chip-x': 'a recipient in the mail compose form',
  'topic-chip-x': 'a member in a topic\'s member picker',
  'ext-chip-x': 'an attached page in the browser extension\'s panel',
  'pill-close': 'the task or thread a composer is tied to',
  'composer-ref-pill-close': 'a reference attached to a composer',
  'rail-item-pill-dismiss': 'a pill on the sidebar rail (the family icon key)',
  'task-filter-override-close': 'the close of a notice line under the home filter row, not a chip',
  'filter-override-close': 'the test id of that notice\'s close',
  'filter-outside-close': 'the test id of that notice\'s close',
}

const REMOVE_PART = /(?<![\w-])([a-z0-9-]*(?:chip|pill|token|filter)[a-z0-9-]*-(?:x|remove|close|dismiss)|vd-sc-x)(?![\w-])/g

/** Source text without its comments, so a class named in prose is not a class drawn. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}

function sources(): { rel: string; text: string }[] {
  return walk(WEB_SRC, ['.css', '.tsx', '.ts']).map((file) => ({
    rel: path.relative(WEB_SRC, file).split(path.sep).join('/'),
    text: fs.readFileSync(file, 'utf8'),
  }))
}

function strip(query: Partial<TaskQueryFilterState>): Document {
  const html = renderToStaticMarkup(createElement(TaskFilterChips, {
    query: { ...DEFAULT_TASK_QUERY_FILTER_STATE, ...query },
    onQueryChange: () => {},
  }))
  return parseHTML(`<!doctype html><html><body>${html}</body></html>`).document
}

describe('an applied filter is one chip', () => {
  const files = sources()

  it('the old chip look is gone from web/src', () => {
    const hits = files.filter((f) => /usage-chip|usage-filter-chips/.test(f.text)).map((f) => f.rel)
    expect(hits, 'draw an applied filter with FilterChipView or StaticFilterChip (FilterOverflowMenu.tsx)').toEqual([])
  })

  it('the /tasks strip draws the home row\'s chip for every condition, a tag included', () => {
    const doc = strip({ projects: ['Garden'], phases: ['TODO', 'IN_PROGRESS'], tagsAny: ['urgent'], blocked: false, timePreset: '24h' })
    const root = doc.querySelector('.task-filter-chips')!
    expect(root.className).toBe('task-filter-chips')
    const list = root.firstElementChild!
    expect(list.className).toBe('task-filter-chips-list')
    const chips = Array.from(list.children)
    expect(chips.map((c) => `${c.className} ${c.getAttribute('data-chip-key')}`)).toEqual([
      'fb-chip phase:TODO', 'fb-chip phase:IN_PROGRESS', 'fb-chip project:Garden', 'fb-chip tag:urgent', 'fb-chip blocked', 'fb-chip time',
    ])
    for (const chip of chips) {
      // Words that are not a key, then the remove part: the only key in the chip.
      expect(chip.querySelector('.fb-chip-text .fb-chip-val')?.textContent).toBeTruthy()
      expect(chip.querySelector('.fb-chip-body, .fb-chip-caret')).toBeNull()
      const keys = Array.from(chip.querySelectorAll('button'))
      expect(keys).toHaveLength(1)
      expect(keys[0].className).toBe('fb-chip-x')
      expect(keys[0].querySelector('svg.wn-cross')).not.toBeNull()
    }
    expect(chips.map((c) => c.querySelector('.fb-chip-text')?.textContent)).toEqual([
      'Status: Not started', 'Status: Working', 'Project: Garden', 'Tag: urgent', 'Not blocked', 'Updated in 24h',
    ])
    // Each cross says which condition it removes: two Status chips are two names.
    const names = chips.map((c) => c.querySelector('.fb-chip-x')?.getAttribute('aria-label'))
    expect(names).toEqual([
      'Remove Status: Not started filter', 'Remove Status: Working filter', 'Remove Project: Garden filter',
      'Remove Tag: urgent filter', 'Remove Blocked: Not blocked filter', 'Remove Time: Updated in 24h filter',
    ])
    expect(new Set(names).size).toBe(names.length)
    // No label before the chips; the home row's Clear in a tail beside them, never inside the
    // wrapping list, so a wrap cannot leave it alone on a line.
    expect(root.textContent).not.toMatch(/filtered by/i)
    expect(root.children).toHaveLength(2)
    const tail = root.lastElementChild!
    expect(tail.className).toBe('task-filter-chips-tail')
    const clear = tail.firstElementChild!
    expect(clear.className).toBe('btn btn-link btn-sm')
    expect(clear.textContent).toBe('Clear')
    expect(clear.getAttribute('aria-label')).toBe('Clear all filters')
  })

  it('a yes or no condition and a time window read alone, in the home row\'s words', () => {
    const words = (q: Partial<TaskQueryFilterState>) => Array.from(strip(q).querySelectorAll('.fb-chip-text')).map((c) => c.textContent)
    expect(words({ blocked: true, pinned: true })).toEqual(['Pinned', 'Blocked'])
    expect(words({ blocked: false, pinned: false })).toEqual(['Not pinned', 'Not blocked'])
    expect(strip({ blocked: true }).querySelector('.fb-chip-dim')).toBeNull()
    // One text for a time window on both surfaces.
    for (const basis of ['created', 'updated', 'created_or_updated'] as const) {
      for (const preset of ['1h', '7d'] as const) {
        const home = timeChipText({ ...DEFAULT_FILTER_STATE.time, basis, preset })
        expect(timeWindowLabel({ ...DEFAULT_TASK_QUERY_FILTER_STATE, timeBasis: basis, timePreset: preset })).toBe(home)
      }
    }
    expect(words({ timeBasis: 'created_or_updated', timePreset: '30d' })).toEqual(['Active in 30d'])
  })

  it('the key that clears every filter is one key: the family\'s link key, reading Clear', () => {
    const text = (rel: string) => files.find((f) => f.rel === rel)?.text ?? ''
    const KEY = /<button type="button" className="btn btn-link btn-sm[^"]*"[^>]*aria-label="Clear all filters"[^>]*>\s*Clear\s*<\/button>/
    // The home row, the /tasks strip and the /tasks View panel's foot.
    for (const rel of ['components/tasks/FilterBar.tsx', 'components/tasks/TaskFilterChips.tsx', 'components/tasks/ViewDropdown.tsx']) {
      expect(KEY.test(text(rel)), `${rel} clears with the family's link key, named "Clear all filters", reading Clear`).toBe(true)
    }
    // The home menu's own Clear is the same key.
    expect(text('components/tasks/FilterHome.tsx')).toMatch(/className="btn btn-link btn-sm fb-group-action" onClick=\{onClear\}>\s*Clear\s*</)
    const own = files.filter((f) => f.rel.startsWith('components/tasks/') && />\s*Clear all\s*</.test(code(f.text))).map((f) => f.rel)
    expect(own, 'a filter surface says Clear, not Clear all').toEqual([])
    expect(files.filter((f) => /\bvd-clear\b/.test(f.text)).map((f) => f.rel)).toEqual([])
  })

  it('a condition in the View panel\'s sentence wears the chip\'s look: a hairline pill, no accent box, no red cross', () => {
    const css = files.filter((f) => f.rel.endsWith('.css')).map((f) => code(f.text)).join('\n')
    const rule = (selector: string) => {
      const at = css.indexOf(`${selector} {`)
      expect(at, `${selector} has a rule`).toBeGreaterThan(-1)
      return css.slice(at, css.indexOf('}', at))
    }
    const chip = rule('\n.fb-chip')
    const token = rule('\n.vd-sc')
    for (const decl of ['border: 1px solid var(--border)', 'border-radius: var(--radius-full)']) {
      expect(chip.replace(/\s+/g, ' '), `the chip: ${decl}`).toContain(decl)
      expect(token.replace(/\s+/g, ' '), `the sentence token: ${decl}`).toContain(decl)
    }
    expect(token, 'the token takes the chip\'s fill and text colour').toMatch(/background: var\(--bg-elevated\)[\s\S]*color: var\(--fg\)/)
    expect(token, 'no accent box').not.toMatch(/--accent/)
    const crossHover = rule('\n.vd-sc-x:hover')
    expect(crossHover.replace(/\s+/g, ' ')).toContain('background: var(--bg-hover); color: var(--fg)')
    expect(rule('\n.fb-chip-x:hover').replace(/\s+/g, ' ')).toContain('background: var(--bg-hover); color: var(--fg)')
    expect(`${rule('\n.vd-sc-x')}${crossHover}`, 'removing a condition is no danger: no red').not.toMatch(/--error|--danger|opacity/)
  })

  it('no condition draws nothing', () => {
    expect(renderToStaticMarkup(createElement(TaskFilterChips, { query: DEFAULT_TASK_QUERY_FILTER_STATE, onQueryChange: () => {} }))).toBe('')
  })

  const named = new Map<string, string>()
  const drawn = new Set<string>()
  for (const f of files) {
    for (const m of code(f.text).matchAll(REMOVE_PART)) {
      if (!named.has(m[1])) named.set(m[1], f.rel)
      if (!f.rel.endsWith('.css')) drawn.add(m[1])
    }
  }

  it('no new class for the remove part of a chip, pill, token or filter', () => {
    const fresh = Array.from(named.entries()).filter(([cls]) => !(cls in REMOVE_PARTS)).map(([cls, rel]) => `${cls} (${rel})`)
    expect(fresh, 'a filter is drawn with FilterChipView or StaticFilterChip; another kind is named in REMOVE_PARTS with what it belongs to').toEqual([])
  })

  it.each(Object.keys(REMOVE_PARTS))('%s is still drawn by a component', (cls) => {
    expect(drawn.has(cls), `${cls} is drawn by no component: take it out of REMOVE_PARTS (and delete its rules)`).toBe(true)
  })
})
