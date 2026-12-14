/**
 * The scroll keeper of a box with no `reading` skips its keep on a commit that changed nothing at or
 * above the row it holds, judged by the order of the box's nodes (web/src/hooks/scroll-anchor-changes.ts):
 * a node after the held one is taken to be laid out below it. That holds while the box's rows are laid
 * out in their order, top to bottom. A style that reverses them, or orders rows apart from their
 * nodes, would let a change move the held row with no correction.
 *
 * Guard, over every stylesheet in web/src, for the rules that name the classes of those boxes and
 * their rows (the home list's, the mail accounts pane's): none reverses a column, and the `order`
 * rules there, each of which orders the parts inside one row (a row's chevron, a card's pill), are
 * the ones listed below. A new one is checked to order only parts of a row, then listed.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB_SRC = path.resolve(__dirname, '../../web/src')
/** The classes of the boxes the keeper judges by node order, their groups and their rows. */
const BOXES = /home-navigation-scroll|todo-panel|todo-pinned|todo-recent|todo-focus|todo-group|todo-item|todo-search|tier-project|task-group|status-section|mail-/

/**
 * Every `order` rule for those boxes, by its file and selector (2026-12-14): each orders the parts of
 * one row (a row's chevron, a card's pill), and in ext-panel.css the panel's tabs put above its list.
 */
const ROW_PART_ORDERS = [
  'popout/ext-panel.css .ext-home.is-c .todo-panel > .todo-section-tabs',
  'styles/badge.css :is(.status-card-meta, .wn-notice-meta, .todo-search-results .todo-item-content[data-search-meta]) :is(.badge.badge.badge, .task-tag-pills)::before',
  'styles/home-navigation.css .home-navigation-scroll .todo-recent-tier-dot',
  'styles/home-navigation.css .home-navigation-scroll .todo-recent-ago',
  'styles/home-navigation.css .home-navigation-scroll .todo-group-project-header .todo-group-name-btn',
  'styles/home-navigation.css .home-navigation-scroll .tier-project-label-name',
  'styles/home-navigation.css .home-navigation-scroll .todo-group-project-header .collapse-chevron, .home-navigation-scroll .tier-project-label .collapse-chevron, .home-navigation-scroll .task-group-chip .collapse-chevron',
  'styles/home-navigation.css .home-navigation-scroll .todo-group-header-controls > :not(.todo-group-name-btn):not(.collapse-chevron):not(.todo-group-count), .home-navigation-scroll .tier-project-label > :not(.tier-project-label-name):not(.collapse-chevron):not(.tier-project-label-count)',
  'styles/home-navigation.css .home-navigation-scroll .todo-group-header-controls > .todo-group-count, .home-navigation-scroll .tier-project-label > .tier-project-label-count',
  'styles/home-navigation.css .home-navigation-scroll .task-group-chip-icon',
  'styles/home-navigation.css .home-navigation-scroll .task-group-chip-label',
  'styles/home-navigation.css .home-navigation-scroll .task-group-chip > :not(.task-group-chip-icon):not(.task-group-chip-label):not(.collapse-chevron)',
  'styles/home-navigation.css .home-navigation-scroll .todo-panel-item > .collapse-chevron',
  'styles/phone-fixes-r3.css html .app-shell-navigation .todo-panel .todo-item-title-row > .task-phase-icon-btn',
  'styles/phone-fixes-r3.css html .app-shell-navigation .todo-panel .todo-item-title-row::after',
  'styles/phone-fixes-r3.css html .app-shell-navigation .todo-panel .todo-item-title-row > :is(.phone-row-needs-you, .phone-row-need-you-parent)',
  'styles/phone-fixes-r3.css html .app-shell-navigation .todo-panel .todo-item-title-row > :is(.task-row-pill, .todo-item-due-pill, .task-tag-pills, .task-session-pill, .task-blocked-badge, .todo-recent-ago, .task-completed-time)',
  'styles/phone-fixes-r4.css html .app-shell-navigation .todo-panel :is(.todo-pinned-card, .todo-focus-card) > .task-phase-icon-btn',
  'styles/phone-fixes-r4.css html .app-shell-navigation .todo-panel :is(.todo-pinned-card, .todo-focus-card) > :is(.todo-pinned-title, .status-card-body)',
  'styles/phone-fixes-r4.css html .app-shell-navigation .todo-panel :is(.todo-pinned-card, .todo-focus-card)::after',
  'styles/phone-fixes-r4.css html .app-shell-navigation .todo-panel :is(.todo-pinned-card, .todo-focus-card) > .phone-row-needs-you',
  'styles/phone-fixes-r4.css html .app-shell-navigation .todo-panel :is(.todo-pinned-card, .todo-focus-card) > :not(.task-phase-icon-btn, .todo-pinned-title, .status-card-body, .task-start-btn, .task-kebab-wrapper, .todo-recent-ago, .task-unread-dot, .phone-row-needs-you, .todo-pinned-card-override, input, textarea)',
  'styles/phone-fixes-r4.css html .app-shell-navigation .todo-panel :is(.todo-pinned-card, .todo-focus-card) > .todo-pinned-card-override',
  'styles/phone-fixes.css .app-shell-navigation :is(.todo-pinned-card, .todo-focus-card) > .phone-row-needs-you',
  'styles/phone-fixes.css .app-shell-navigation :is(.todo-pinned-card, .todo-focus-card) > :is(.todo-recent-ago, .task-start-btn, .task-kebab-wrapper)',
  'styles/phone-pages.css .app-shell-navigation .todo-panel .todo-item-title-row > .phone-row-needs-you, .app-shell-navigation .todo-panel .todo-item-title-row > .phone-row-need-you-parent',
  'styles/phone-pages.css .app-shell-navigation .todo-panel .todo-item-title-row > .task-start-btn, .app-shell-navigation .todo-panel .todo-item-title-row > .task-kebab-wrapper',
  'styles/row-pills.css .home-navigation-scroll .todo-search-results .todo-item-content[data-search-meta] > .todo-search-meta-row',
  'styles/row-pills.css .home-navigation-scroll .todo-search-results .todo-item-content[data-search-meta] > .todo-item-title-row > :not(.todo-item-title, .task-phase-icon-btn, .task-kebab-wrapper, .task-unread-dot, .task-start-btn)',
]

function stylesheets(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? stylesheets(p) : p.endsWith('.css') ? [p] : []
  })
}

/** Every rule whose selector names those boxes: its file, its selector, its declarations. */
function boxRules(): Array<{ file: string; selector: string; body: string }> {
  const out: Array<{ file: string; selector: string; body: string }> = []
  for (const f of stylesheets(WEB_SRC)) {
    const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const re = /([^{}]+)\{([^{}]*)\}/g
    for (let m = re.exec(css); m; m = re.exec(css)) {
      const selector = m[1]!.trim().replace(/\s+/g, ' ')
      if (BOXES.test(selector)) out.push({ file: path.relative(WEB_SRC, f), selector, body: m[2]! })
    }
  }
  return out
}

describe('the boxes the keeper judges by node order lay their rows out in that order', () => {
  const rules = boxRules()

  it('reads their rules', () => {
    expect(rules.length).toBeGreaterThan(100)
  })

  it('reverse no column', () => {
    expect(rules.filter((r) => /column-reverse|wrap-reverse/.test(r.body)).map((r) => `${r.file} ${r.selector}`)).toEqual([])
  })

  it('order only the parts inside one row, as listed', () => {
    const ordering = rules.filter((r) => /(^|[;\s])order\s*:/.test(r.body)).map((r) => `${r.file} ${r.selector}`).sort()
    expect(ordering, 'an `order` rule added, taken or moved to another selector: check that it orders only parts of one row, then list it').toEqual([...ROW_PART_ORDERS].sort())
  })
})
