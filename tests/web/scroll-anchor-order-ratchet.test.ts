/**
 * The scroll keeper of a box with no `reading` skips its keep on a commit that changed nothing at or
 * above the row it holds, judged by the order of the box's nodes (web/src/hooks/scroll-anchor-changes.ts):
 * a node after the held one is taken to be laid out below it. That holds while the box's rows are laid
 * out in their order, top to bottom. A style that reverses them, or orders rows apart from their
 * nodes, would let a change move the held row with no correction.
 *
 * Guard, over every stylesheet in web/src, for the rules whose selectors name the classes of those
 * boxes and their rows (the home list's, the mail accounts pane's; a rule that names only a class of
 * a part inside a row, such as globals.css `.task-tag-pills .tag-chip-inline`, is not read): the rules
 * there that reverse a flow and the `order` rules, each of which lays out the parts inside one row (a
 * row's chevron, a card's pill), are the ones listed below, and so are the rules that place a box by
 * grid or columns, the ones a later node restyles an earlier one by (`:has(+ ...)`, `:has(~ ...)`),
 * and the ones that change the geometry of a node from what it holds (`:has(...)`). A new one is
 * checked to move no row, then listed. Over the components that draw those boxes and rows, no inline
 * style orders, reverses or places them (a style given as a variable is not read here). Not read: a
 * column packed to its end or centre (none of these boxes is).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB_SRC = path.resolve(__dirname, '../../web/src')
/** The classes of the boxes the keeper judges by node order, their groups and their rows. */
const BOXES = /home-navigation-scroll|todo-panel|todo-pinned|todo-recent|todo-focus|todo-group|todo-item|todo-search|tier-project|task-group|status-section|mail-/

/** Every rule naming those boxes that reverses a flow (2026-12-15): each lays out the parts of one row,
 *  the pull request pill's words right to left in a tight column. */
const ROW_PART_REVERSES = [
  'styles/pr-pill.css .home-navigation-scroll[data-row-fit="tight"] .task-row-pill.pr-pill .pr-pill-short',
]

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

/**
 * The rules for those boxes that place a box by grid or columns (2026-12-15): the detail words of a
 * mail route's line (MailRouteLine.tsx) in that line's grid, a part of one row (a message row, the
 * reader's head).
 */
const PLACED = [
  'apps/mail/mail-route.css .mail-route-detail',
]

/**
 * The rules for those boxes where a later node restyles an earlier one (2026-12-15), each moving
 * nothing in the flow: a card's back button laid over the card (position: absolute,
 * home-navigation.css), and a mail row's divider, an absolutely placed ::after (mail.css).
 */
const LATER_RESTYLES = [
  'styles/home-navigation.css .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card) > .worker-fold-row-back:has(+ .task-start-btn)',
  'apps/mail/mail.css .mail-row:not(:has(+ .mail-row))::after, .mail-row:is(:hover, :focus-visible, .selected, [data-ctx-open])::after, .mail-row:has(+ .mail-row:is(:hover, :focus-visible, .selected, [data-ctx-open]))::after',
]

/**
 * The rules for those boxes that change a node's geometry from what it holds, a `:has()` of a node
 * inside it (2026-12-15), by their file and selector. A change inside a node is judged
 * where it is, after that node's start, so one restyling a box that holds rows could move a row before
 * it uncorrected. None does: each restyles a part of one row (or the row's own inside), a sticky
 * heading's stuck place (`top`, nothing in the flow), a node after the one that holds the change (the
 * change is above it), the empty drop zone (no rows), or the mail list's head, above its rows.
 */
const PART = 'a part of one row, or the row\'s own inside'
const STUCK = 'a sticky heading\'s stuck place: nothing in the flow moves'
const LATER = 'a node after the one holding the change: the change is above it'
const HAS_RESTYLES: Record<string, string> = {
  'apps/mail/mail-groups.css .mail-list-head-tools:has(> .mail-view-menu-btn)': 'the mail list\'s head, above its rows',
  'styles/filter-bar-row.css .todo-pinned-card:has(> .todo-pinned-card-override), .todo-focus-card:has(> .todo-pinned-card-override)': PART,
  'styles/globals.css .todo-pinned-subgroup:has(.todo-tier-resize-handle) + .todo-pinned-subgroup': LATER,
  'styles/globals.css .todo-panel-item:has(> .collapse-chevron)': PART,
  'styles/globals.css .todo-group-project .todo-panel-item:has(> .collapse-chevron)': PART,
  'styles/globals.css .todo-item-title-row:has(> .task-tag-pills) > .todo-item-title': PART,
  'styles/globals.css .todo-focus-card:has(> .task-tag-pills) > .todo-pinned-title, .todo-pinned-card:has(> .task-tag-pills) > .todo-pinned-title': PART,
  'styles/home-navigation.css .home-navigation-scroll.is-stacked > .todo-pinned-wrapper:has(.todo-pinned-header) ~ .todo-tasks-section > .navigation-heading.todo-tasks-header, .home-navigation-scroll.is-stacked > .todo-tasks-section:has(> .todo-tasks-header) ~ .todo-pinned-wrapper .navigation-heading.todo-pinned-header': LATER,
  'styles/home-navigation.css .home-navigation-scroll .todo-item-title-row:has(> .task-start-btn)': PART,
  'styles/home-navigation.css .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):is(:has(> .task-start-btn), :has(> .worker-fold-row-back))': PART,
  'styles/home-navigation.css .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):has(> .task-start-btn):has(> .worker-fold-row-back)': PART,
  'styles/home-navigation.css .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-select-checkbox)': PART,
  'styles/home-navigation.css .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-limit-pill)': PART,
  'styles/home-navigation.css .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-limit-pill) > .todo-pinned-title': PART,
  'styles/home-navigation.css .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-limit-pill) > .pinned-phase-picker, .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-limit-pill) > .todo-item-select-checkbox, .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-limit-pill) > .task-kebab-wrapper, .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-limit-pill) > .task-start-btn, .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-limit-pill) > .worker-fold-row-back': PART,
  'styles/home-navigation.css .home-navigation-scroll :is(.todo-pinned-card, .todo-focus-card):not(.status-card-two-line):has(> .todo-item-limit-pill) > .task-unread-dot': PART,
  'styles/home-navigation.css .home-navigation-scroll .todo-pinned-card-session-open:not(.status-card-two-line):has(> .todo-item-limit-pill)::after': PART,
  'styles/home-navigation.css .home-navigation-scroll .todo-panel-item, .home-navigation-scroll .todo-panel-item:has(> .collapse-chevron), .home-navigation-scroll .todo-group-project .todo-panel-item:has(> .collapse-chevron)': PART,
  'styles/home-navigation.css .home-navigation-scroll .todo-group-project .todo-panel-item.task-grouped, .home-navigation-scroll .todo-group-project .todo-panel-item.task-grouped:has(> .collapse-chevron)': PART,
  'styles/home-navigation.css .home-navigation-scroll.is-stacked .todo-tasks-section:has(> .todo-tasks-header) .todo-group-project-header': STUCK,
  'styles/home-navigation.css .home-navigation-scroll.is-stacked .todo-pinned-subgroup:not(:has(> .todo-pinned-subgroup-heading)) .tier-project-label': STUCK,
  'styles/phone-fixes.css .app-shell-navigation :is(.todo-pinned-card, .todo-focus-card):has(> .phone-row-needs-you) > .task-unread-dot': PART,
  'styles/phone-fixes.css .app-shell-navigation .home-navigation-scroll.is-stacked .todo-pinned-subgroup-heading, .app-shell-navigation .home-navigation-scroll.is-stacked .todo-tasks-section:has(> .todo-tasks-header) .todo-group-project-header': STUCK,
  'styles/phone-pages.css .app-shell-navigation .todo-panel .todo-panel-item-needs-action .task-unread-dot, .app-shell-navigation .todo-panel .todo-item-title-row:has(.phone-row-needs-you) .task-unread-dot': PART,
  'styles/status-sections.css .home-navigation-scroll .todo-focus-drop-zone-empty:has(.project-status-folds)': 'the empty drop zone: no rows in it',
}
/** The properties that lay a box out (a sticky heading's `top` among them, listed as such), and any
 *  custom property: most sizes here are set through one. */
const GEOMETRY = /^(--[\w-]+|display|position|float|writing-mode|margin[\w-]*|padding[\w-]*|(min-|max-)?(height|width|block-size|inline-size)|gap|row-gap|inset[\w-]*|top|bottom|border(-top|-bottom)?(-width)?|font|font-size|font-weight|letter-spacing|line-height|flex[\w-]*|grid[\w-]*|order|content|transform|translate|zoom|box-sizing|white-space|-webkit-line-clamp|overflow[\w-]*|visibility|contain[\w-]*|aspect-ratio)$/

/** The components that draw those boxes and their rows. */
const COMPONENT_DIRS = ['components/tasks', 'apps/mail']

function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? tsxFiles(p) : p.endsWith('.tsx') ? [p] : []
  })
}

/** Each inline style object in a component's source: the text inside `style={{ ... }}`, its nested braces kept. */
function inlineStyles(src: string): string[] {
  const out: string[] = []
  for (let i = src.indexOf('style={{'); i >= 0; i = src.indexOf('style={{', i + 1)) {
    let depth = 0
    for (let j = i + 'style='.length; j < src.length; j++) {
      if (src[j] === '{') depth++
      else if (src[j] === '}' && --depth === 0) { out.push(src.slice(i + 'style={{'.length, j - 1)); break }
    }
  }
  return out
}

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

  it('reverse no column or row, but the parts inside one row as listed', () => {
    const reversing = rules.filter((r) => /column-reverse|row-reverse|wrap-reverse/.test(r.body)).map((r) => `${r.file} ${r.selector}`).sort()
    expect(reversing, 'a rule reverses a column or a row: check that it lays out only the parts of one row, then list it').toEqual([...ROW_PART_REVERSES].sort())
  })

  it('place by grid or columns only the boxes listed', () => {
    const placing = rules.filter((r) => /(^|[;\s])(grid-row|grid-column|grid-area|grid-auto-flow|grid-template-areas|column-count|columns)\s*:/.test(r.body)).map((r) => `${r.file} ${r.selector}`).sort()
    expect(placing, 'a rule places a box by grid or columns: check it moves no row of a keeper\'s box out of its order, then list it').toEqual([...PLACED].sort())
  })

  it('restyle an earlier node from a later one only as listed', () => {
    const later = rules.filter((r) => /:has\(\s*[+~]/.test(r.selector)).map((r) => `${r.file} ${r.selector}`).sort()
    expect(later, 'a later node restyles an earlier one: check it moves nothing in the flow (the judge would take the change to be below it), then list it').toEqual([...LATER_RESTYLES].sort())
  })

  it('change a node\'s geometry from what it holds only as listed', () => {
    const held = rules.filter((r) => /:has\(\s*[^+~\s]/.test(r.selector)
      && r.body.split(';').some((d) => GEOMETRY.test(d.split(':')[0]!.trim())))
      .map((r) => `${r.file} ${r.selector}`).sort()
    expect(held, 'a rule changes a box\'s geometry from a node inside it: check it moves no row before that node, then list it').toEqual(Object.keys(HAS_RESTYLES).sort())
  })

  it('no inline style of their components orders, reverses or places a box', () => {
    const inline = COMPONENT_DIRS.flatMap((d) => tsxFiles(path.join(WEB_SRC, d))).flatMap((f) => {
      const src = fs.readFileSync(f, 'utf8')
      return inlineStyles(src)
        .filter((body) => /\b(order|gridRow|gridColumn|gridArea|gridAutoFlow|gridTemplateAreas|columnCount|columns)\s*:|flexDirection\s*:\s*['"][\w-]*reverse|reverse['"]/.test(body))
        .map((body) => `${path.relative(WEB_SRC, f)}: style={{${body.replace(/\s+/g, ' ').slice(0, 120)}}}`)
    })
    expect(inline).toEqual([])
  })

  it('order only the parts inside one row, as listed', () => {
    const ordering = rules.filter((r) => /(^|[;\s])order\s*:/.test(r.body)).map((r) => `${r.file} ${r.selector}`).sort()
    expect(ordering, 'an `order` rule added, taken or moved to another selector: check that it orders only parts of one row, then list it').toEqual([...ROW_PART_ORDERS].sort())
  })
})
