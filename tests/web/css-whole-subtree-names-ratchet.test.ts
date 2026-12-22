/**
 * No new name makes Chromium style a whole subtree again each time it changes on an element
 * (css-subtree-names.ts says how Chromium reads a rule for that).
 *
 * Two rules of globals.css gave the first flow child of a panel's body its top margin while a view
 * is open beside the chat:
 *
 *   .session-panel-split.is-changed-open .session-panel-body > :first-child:not(...)
 *   .session-panel-split.is-changed-open .session-panel-body:where([data-kept]) > :where([data-kept-anchor]:first-child) + :not(:first-child):not(...)
 *
 * Their styled compound names no tag, id, class or attribute: it is whatever stands first in the
 * body. So for `is-changed-open` Chromium had nothing to look for under an element that gains or
 * loses the class, and marked the class "the whole subtree". The class is put on a session panel
 * and on its split each time a view opens or closes beside the chat, and each time every element
 * of the panel had its style computed again.
 *
 * The state is now a variable (`--sp-split-first-flow-top`) set on the body under an open split,
 * a styled compound with a class, and read by the one rule that gives the first flow child its
 * margin, which names no state. An inherited variable that changes makes every element that takes
 * it compute its style again, in WebKit too, so the variable stops at the chat's box
 * (`.session-history`), which never reads it: a view opened or closed styles the body, its few
 * children and the box again, and, with the glass edges off, nothing the box holds. With the glass
 * edges on, another variable (`--sp-cover`, session-scroll-glass.css) changes on the same body at
 * the same moment; the box reads it, so the rows are styled again, and it stops at the rows. This
 * one is pinned at the rows as well, like the panel's other ones (panel-vars-stop-at-rows.test.ts).
 *
 * One more state of the same kind went on 2026-12-20, with its rule:
 *
 *   .session-panel-diff-col.has-terminal-dock > :not(.session-terminal-dock)   (globals.css)
 *
 * It sized whatever stands above a docked terminal; each view the terminal docks under sizes
 * itself, so the rule is gone.
 *
 * A second rule of that kind stays as it is, and its two states are kept by name (KEPT_STATES):
 *
 *   .session-panel-chat-col:is(.is-tree-split, .has-reader) > *      (tree-split.css)
 *
 * It gives every child of a split chat column the whole grid. Its rewrite was tried on that day
 * (the place said on the column while it is split, `grid-area: inherit` on each child) and left
 * the children of Tree Mode's path bar without boxes in Chromium when the column went from one
 * page back to split (tests/e2e/browser/session-tree-split.spec.ts, test C).
 *
 * The ratchet: the names that stand left of a styled compound with nothing to look for are the
 * ones in css-whole-subtree-names-baseline.json. A new name fails with the rules that bring it; a
 * name that is gone fails until the baseline is lowered
 * (`CSS_SUBTREE_NAMES_RECORD=1 bun run test:focus tests/web/css-whole-subtree-names-ratchet.test.ts`),
 * and the baseline holds exactly MAX names, so the number goes down with each name that goes and
 * a name put in shows as a raised number. A name that is new on the list needs a reason: it has an
 * entry in KEPT_STATES, or the test fails (the names that were sorted as costing nothing are a
 * frozen list here, SORTED_2026_12_20, and nothing is added to it). A name taken out on purpose
 * stays out (TAKEN_OUT), record run or not.
 *
 * What the list holds: most names are a class an element keeps for its whole life, which costs
 * nothing, or a state of a small box (a card, a row, a control). The states an element gains and
 * loses on a box that holds a large part of the page are the debt, and each is kept by name with
 * its reason (KEPT_STATES).
 *
 * Read: the `.css` files under web/src. A sheet a package brings (a diff viewer's, an editor's)
 * and a `<style>` of index.html are not read.
 *
 * Read on the sheets as written, as the build's own rewrite writes them (web/css-subject-keys.ts
 * keySubject), and as its minifier writes them (esbuild).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { transform } from 'esbuild'
import { declaresNamespace, keySubject, sheetSelectors, splitTop, subjectOf } from '../../web/css-subject-keys'
import { walk } from './css-scan'
import { TRACKED_PSEUDO_CLASSES, hasFeature, leavesNothingToLookFor, wholeSubtreeNames } from './css-subtree-names'

const SRC = path.resolve(__dirname, '../../web/src')
const BASELINE = path.join(__dirname, 'css-whole-subtree-names-baseline.json')

/** The two rules as they stood until 2026-12-18, and the rule that says the state now. */
const NOT = ':not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor]))'
const WERE = [
  `.session-panel-split.is-changed-open .session-panel-body > :first-child${NOT}`,
  `.session-panel-split.is-changed-open .session-panel-body:where([data-kept]) > :where([data-kept-anchor]:first-child) + :not(:first-child)${NOT}`,
]
const IS = '.session-panel-split.is-changed-open .session-panel-body'
/** The chat's box, where the variable stops. */
const STOPS_AT = '.session-history'

/** The rule that gives every child of a split chat column the whole grid. It stays as written: KEPT_STATES says why. */
const SPLIT_KEPT = '.session-panel-chat-col:is(.is-tree-split, .has-reader) > *'
/** The rule that sized what stands above a docked terminal until 2026-12-20. Nothing replaces it. */
const DOCK_WAS = '.session-panel-diff-col.has-terminal-dock > :not(.session-terminal-dock)'

/** Names that were taken out of the list on purpose: a state an element gains and loses while the page is used. They do not come back. */
const TAKEN_OUT = [
  '.is-changed-open', // a session panel and its split: a view opens or closes beside the chat
  '.has-terminal-dock', // the column of a view: the terminal docks under it or leaves
]

/**
 * The names the baseline holds, exactly (231 on 2026-12-20; 229 since 2026-12-22, by when
 * `.camera-dock-refused` and `.worker-fold-item` had left the list: their rules name the element
 * they style now, camera-dock.css and worker-fold.css). Lower it in the commit that takes a name
 * out; a name put in needs it raised, and an entry in KEPT_STATES.
 */
const MAX = 229

/**
 * The states still on the list that an element gains and loses while the page is used, on a box
 * that holds a large part of the page: each change styles everything under that box again in
 * Chromium. Each is kept by name, with the box that carries it, what turns it and why it stays.
 * None was measured; the two of the split chat column are the ones whose rewrite was tried. One
 * that is taken out leaves this list for TAKEN_OUT.
 *
 * The other names of the baseline were sorted on 2026-12-20 by reading where the app writes each:
 * a constant piece of an element's class for its whole life, or a state of a small box (a card, a
 * row, a strip, a toast, a control).
 */
const KEPT_STATES: Record<string, { on: string; when: string; why: string }> = {
  '.has-reader': {
    on: 'a session panel\'s chat column (useReaderSplit.ts)',
    when: 'the reading pane opens or closes',
    why: 'its rule gives every child of the split column the whole grid (`.session-panel-chat-col:is(.is-tree-split, .has-reader) > *`, tree-split.css). Said with no state on its left (the place on the column while it is split, `grid-area: inherit` on each child), Chromium left the children of Tree Mode\'s path bar without boxes when the column went from one page back to split: the bar is a size container under a box whose `display` changes there (flex, then grid). Test C of tests/e2e/browser/session-tree-split.spec.ts failed on it. While the column changes its `display` at this state and holds size containers, the rule stays as written',
  },
  '.is-tree-split': {
    on: 'a session panel\'s chat column (SessionPanel.tsx)',
    when: 'a tree page opens beside the chat, or the last one closes',
    why: 'the other state of the same rule, and the one whose change lost the boxes',
  },
  '.walnut-col-resizing': {
    on: '<html>',
    when: 'from the press on the review column\'s edge to its release (ThreadReviewSidebar.tsx)',
    why: 'its rule is for every element on purpose (`html.walnut-col-resizing *`: one cursor and no text selected for the length of the drag); the page is styled whole at the press and at the release, not while the edge moves',
  },
  '[data-theme]': {
    on: '<html>',
    when: 'the theme is switched (useTheme.ts)',
    why: 'a theme changes the colour variables every element takes, so the whole page is styled again whatever its rules name',
  },
  '[data-wn-input]': {
    on: '<html>',
    when: 'the input that moved the focus last changes between a press and a key (input-modality.ts)',
    why: 'its rules stand inside the phone query of phone-fixes.css and take the focus ring off whatever element holds the focus (`html[data-wn-input="touch"] :focus`); on a phone-width page a press after a key, or a key after a press, styles the page again',
  },
  '.open-walnut-fullscreen-away': {
    on: 'a full-screen sheet (a session panel, a drawer) whose page is not on show (useFullscreen.tsx)',
    when: 'the route leaves the sheet\'s page or comes back to it',
    why: 'its rule hides the sheet and all it holds when the sheet stands outside Home (`html .open-walnut-fullscreen-away:not(.main-page-wrapper *) *`); a sheet inside Home matches nothing and is still styled again whole on each switch: a lead for the page switch, not taken here',
  },
  '.is-phone-layer': {
    on: 'a session panel shown as a phone layer, and each layer drawn over the page on a phone',
    when: 'the window crosses the phone width (a layer keeps the name for its life)',
    why: 'two rules of the phone sheets (phone-fixes-r2.css, phone-pages.css) size the children of a box inside the layer; it never changes on a desktop-width page',
  },
  '.is-filter-empty': {
    on: 'Home\'s task list scroller (TodoPanel.tsx)',
    when: 'the filter chips come to match no task, or match one again',
    why: 'its rule takes every child of the scroller out (`.home-navigation-scroll.is-filter-empty > *`), so the list is drawn again at that change whatever the rule names',
  },
  '.fv-fullscreen': {
    on: 'a file\'s view (FileContentView.tsx)',
    when: 'a click on its Fullscreen key, and on leaving it',
    why: 'two rules cap the width of the document\'s blocks while the view is not full screen (file-doc-bar.css); the document under the view is styled again at that click',
  },
  '.cal-grid-copying': {
    on: 'the calendar\'s grid (MonthView.tsx, TimeGrid.tsx)',
    when: 'a drag of an event turns into a copy or back',
    why: 'its rule is for every element of the grid on purpose (`.cal-grid-copying *`: the copy cursor)',
  },
  '.notes-width-full': {
    on: 'the notes editor\'s panel (MarkdownEditorPanel.tsx)',
    when: 'a click on the editor\'s width key',
    why: 'its rule gives the children of the editor\'s content their width (notes-width.css); the note under the panel is styled again at that click',
  },
  '.notes-width-normal': {
    on: 'the notes editor\'s panel (MarkdownEditorPanel.tsx)',
    when: 'a click on the editor\'s width key',
    why: 'the other stop of the same key, with the same rule',
  },
  '.is-docked': {
    on: 'the browser extension\'s composer; the same name is on a terminal\'s dock and panel and on the stale build pill',
    when: 'the composer docks or grows; the terminal docks under a view or leaves',
    why: 'the rule that brings it is the extension\'s (`.ext-home-composer.is-docked .chat-input-controls > :not(...)`, popout/ext-panel.css); the mark is the name\'s, so a terminal that docks or leaves is styled again whole too (its own box, not the view above it)',
  },
  '.has-update-notice': {
    on: 'a pop-out window\'s root (PopoutRoot.tsx)',
    when: 'an update notice shows in the window or goes',
    why: 'its rule sizes the root\'s first child above the notice; the window is styled again when a notice comes or goes, not while it is used',
  },
  '.is-control': {
    on: 'the browser extension\'s panel root (PopoutExtPanel.tsx)',
    when: 'Browser control opens or closes in the panel',
    why: 'its rule takes every child but the control out of sight on purpose (`.ext-panel.is-control > :not(.ext-control)`)',
  },
  '[data-find-boxes]': {
    on: 'a chat\'s box while a find paints its matches as boxes (page-find.ts)',
    when: 'a find opens or closes',
    why: 'written only in WebKit (prefersBoxPaint), which tries a changed name rule by rule and marks no subtree; never written in Chromium',
  },
  '[data-packed]': {
    on: 'the Org chart\'s grid of cards (useMasonryRows.ts)',
    when: 'once, when the grid is first measured, and when the chart goes',
    why: 'set once for the life of the grid; its rule places each card of the grid',
  },
  '[data-leaving]': {
    on: 'a thread\'s card that is leaving, or its wrap (leave-motion.ts)',
    when: 'a thread closes with the close motion on',
    why: 'with `[data-covers]`, its rule takes the clicks off every later sibling for the length of the motion (`[data-leaving][data-covers] ~ *`), so each later card is styled again whole when a card starts to leave and when it is gone',
  },
  '[data-covers]': {
    on: 'the copy of a leaving card that holds over the card that took its place (leave-motion.ts)',
    when: 'a thread closes with the close motion on',
    why: 'the other half of the same rule',
  },
}

/**
 * The names that were on the list on 2026-12-20 and need no reason: sorted that day by reading
 * where the app writes each, as a constant piece of an element's class for its whole life or a
 * state of a small box (a card, a row, a strip, a toast, a control). Frozen: nothing is added
 * here. A name that comes onto the list later has an entry in KEPT_STATES, with the box that
 * carries it, what turns it and why it stays. A name that left the sheets may stay here: this
 * says what was sorted that day, not what the sheets hold.
 */
const SORTED_2026_12_20 = new Set(`
  .App-toolbar__extra-tools-dropdown .ProseMirror .app-shell .app-shell-navigation .apps-home-chips
  .ask-card .ask-card-answer .ask-card-detail .ask-card-question .ask-walnut-slot .badge .badge-paused
  .board-kanban .btn-ghost .btn-link .btn-reserve .cal-form-card .camera-dock-refused
  .chat-composer-overlay .chat-input-box .chat-input-controls .chat-thread-card-seat
  .chat-thread-card-words .chat-tool-block .chat-tool-block-decision .chat-tool-block-header
  .chat-tool-block-result .claude-stream-text .command-palette-wrap .corner-slot .corner-stack
  .draft-session-body .draft-session-panel .draft-v6-field .draft-v6-wp-rows .draft-v6-wp-top
  .drawing-assistant-chat .drawing-canvas-host .drawing-workspace-extra .ext-ask-approvals
  .ext-home-composer .ext-panel .file-content-view .fv-doc-comments .fv-md-preview .fv-pdf-text
  .fv-thread-layer .fv-wysiwyg-editor .global-notes-editor-inline .has-approval .has-close
  .has-corner-close .has-decision .hf-card-body .hf-dash .hii-items .hii-selector .home-navigation-scroll
  .hook-row .host-gate-bar .host-gate-close .hpb-btn-stack .is-collapsed .is-compact .is-decision
  .is-grown .is-open .is-plain-chat .is-popped .kanban-card-detail .kanban-detail-block
  .kanban-detail-session .kanban-prompt .kanban-toasts .mail-console .mail-correct .mail-learn-dialog
  .mail-reader-when .mail-route-rest .mail-row .main-page-wrapper .markdown-body .markdown-rendered-gutter
  .nfc-perm-card .nfc-perm-toast .note-item .notes-callout .notes-callout-content .notes-callout-foldable
  .notes-editor .notes-editor-content .notification-toast .notification-toaster .oc-detail .oc-tree
  .oc-vps .org-answer-inline .org-answer-menu .org-brief-body .org-chat-host .org-detail-body-board
  .org-rail-board .org-router-setup .org-side .org-side-card .org-thread .org-thread-actions
  .org-thread-answer-body .org-thread-box .org-thread-boxes .org-thread-boxes-ground
  .org-thread-decision-question .org-thread-head .org-thread-held-ask .org-thread-summary
  .org-thread-words .page-search-row .panel-notice-actions .panel-notice-body .passage-comment-card
  .perm-options-stack .phone-topbar .plugin-store-installed .plugin-update-label .popout-root
  .provenance-body .provenance-body-text .session-diff-ghost-body .session-diff-rendered-block
  .session-history .session-host-error .session-live-row .session-mode-bar .session-msg-assistant
  .session-msg-content .session-msg-user .session-panel .session-panel-body .session-panel-chat-col
  .session-panel-header-top .session-panel-input .session-panel-title-meta .session-server-chip-open
  .session-servers-strip-chips .session-taskbar-card .session-top .settings-card-body
  .settings-control-cluster .settings-group .settings-layout .settings-pane-stickybar
  .settings-pane-stickybar-inner .settings-row-actions .settings-row-copy .settings-section
  .setup-other-ways .sidebar .status-card-meta .sug-card-body .task-group-chip .tdp .tdp-body
  .thread-ack-stay-label .thread-card-body .thread-sweep .threads-only-view .threads-search-host
  .tier-project-label .tier-solo-heading .tiptap .todo-detail-note .todo-focus-card
  .todo-group-header-controls .todo-item-content .todo-item-title-row .todo-panel .todo-panel-toolbar
  .todo-pinned-card .todo-pinned-list .todo-search-results .top-thread-line .top-thread-list
  .top-thread-row .topic-stack .trr-rule-main .va-badges .voice-keys .wn-dialog-head .wn-list-box
  .wn-notice-body .wn-notice-meta .wn-title .worker-fold-item :first-child :last-child [data-ack-stay-box]
  [data-ack-stay] [data-agent-text] [data-dictation-wait] [data-fit-header] [data-fit-title] [data-fit]
  [data-header-fit] [data-kept-anchor] [data-kept] [data-layer-release] [data-light] [data-peek-down]
  [data-peek-open] [data-room] [data-search-meta] [data-testid]
`.split(/\s+/).filter(Boolean))

/**
 * What is wrong with a baseline: its count against `max`, and each of its names that has neither
 * an entry among `kept` nor a place among `sorted`.
 */
function faults(baseline: readonly string[], max: number, kept: readonly string[], sorted: ReadonlySet<string>): string[] {
  const out: string[] = []
  if (baseline.length !== max) out.push(`the baseline holds ${baseline.length} names and MAX says ${max}`)
  for (const name of baseline) if (!kept.includes(name) && !sorted.has(name)) out.push(`${name} is new on the list and has no entry in KEPT_STATES`)
  return out
}

const HOW = 'a change of this name on an element now restyles everything under it in Chromium: give the styled compound a class, a tag or an attribute of its own, or keep the name off its left side (say the state as a variable set on a box that has a class, read by a rule that names no state: globals.css, --sp-split-first-flow-top); see tests/web/css-subtree-names.ts'

const tight = (s: string) => s.replace(/\s*([>+~,])\s*/g, '$1').replace(/\s+/g, ' ').trim()
interface Sheet { file: string; css: string }
const sheets = (): Sheet[] => walk(SRC, ['.css']).sort().map((file) => ({ file: path.relative(SRC, file), css: fs.readFileSync(file, 'utf8') }))

/** Each name of `list` with the rules that bring it. */
function namesIn(list: Array<{ file: string; selector: string }>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const { file, selector } of list) {
    for (const name of wholeSubtreeNames(selector)) {
      if (!out.has(name)) out.set(name, [])
      out.get(name)!.push(`${file}: ${selector}`)
    }
  }
  return out
}
/** The names of `found` the baseline does not hold, each with up to three of its rules. */
const fresh = (found: Map<string, string[]>, baseline: string[]): string[] => {
  const known = new Set(baseline)
  return [...found].filter(([name]) => !known.has(name)).map(([name, rules]) => `${name}  <=  ${[...new Set(rules)].slice(0, 3).join('  |  ')}`).sort()
}

/**
 * The baseline a record run writes: a name that is gone leaves it; a name the sheets hold and the
 * baseline does not stays out unless `add` says so on purpose, and a name of TAKEN_OUT stays out
 * whatever is said.
 */
function recorded(baseline: string[], found: string[], add: boolean): { next: string[]; added: string[]; dropped: string[]; refused: string[] } {
  const have = new Set(found)
  const known = new Set(baseline)
  const dropped = baseline.filter((name) => !have.has(name))
  const candidates = found.filter((name) => !known.has(name))
  const refused = candidates.filter((name) => !add || TAKEN_OUT.includes(name))
  const added = candidates.filter((name) => add && !TAKEN_OUT.includes(name))
  return { next: [...baseline.filter((name) => have.has(name)), ...added].sort(), added, dropped, refused }
}

describe('wholeSubtreeNames: the names left of a styled compound with nothing to look for', () => {
  it('takes every class, id, attribute and tracked pseudo-class on the left of a compound with no feature', () => {
    expect(wholeSubtreeNames('.box.is-open > *')).toEqual(['.box', '.is-open'])
    expect(wholeSubtreeNames('#list .row[data-open] > :first-child')).toEqual(['#list', '.row', '[data-open]'])
    expect(wholeSubtreeNames('.box:hover > :not(.x)')).toEqual(['.box', ':hover'])
    expect(wholeSubtreeNames('.a + :not(:first-child):not(.b, .c)')).toEqual(['.a'])
    expect(wholeSubtreeNames('.a ~ * > :last-child')).toEqual(['.a'])
    expect(wholeSubtreeNames('.box > :first-child > :has(.x)')).toEqual(['.box', ':first-child'])
    expect(wholeSubtreeNames('.box > *::before')).toEqual(['.box'])
    expect(wholeSubtreeNames('.box ::selection')).toEqual(['.box'])
  })

  it('reads the names inside :is(), :where() and :not() on the left, and leaves those inside :has()', () => {
    expect(wholeSubtreeNames('.box:is(.a, .b) > *')).toEqual(['.a', '.b', '.box'])
    expect(wholeSubtreeNames('.box:where([data-kept]) > :where([data-anchor]:first-child) + :not(:first-child)')).toEqual(['.box', ':first-child', '[data-anchor]', '[data-kept]'])
    expect(wholeSubtreeNames('.box:not(.closed) > *')).toEqual(['.box', '.closed'])
    expect(wholeSubtreeNames('.box:has(> .inner) > *')).toEqual(['.box'])
  })

  it('takes none where the styled compound has a feature: a tag, an id, a class, an attribute', () => {
    for (const selector of [
      '.box.is-open > .row', '.box.is-open > li', '.box.is-open > #a', '.box.is-open > [data-row]', '.box.is-open > .row:first-child',
      '.box.is-open > :is(.a, .b)', '.box.is-open > :where(li)', '.box.is-open > :nth-child(2n of .row)', '.box.is-open > .row::before',
      '.box.is-open ::part(label)', '.box.is-open ::-webkit-slider-thumb', '.box.is-open', '*', ':first-child',
    ]) expect(wholeSubtreeNames(selector), selector).toEqual([])
  })

  it('counts a list as a feature only when every branch has one, and never a :not() or a :has()', () => {
    expect(hasFeature(':is(.a, .b)')).toBe(true)
    expect(hasFeature(':is(.a, *)')).toBe(false)
    expect(hasFeature(':is(.a, :first-child)')).toBe(false)
    expect(hasFeature(':where(.a .b)')).toBe(true)
    expect(hasFeature(':not(.a)')).toBe(false)
    expect(hasFeature(':has(.a)')).toBe(false)
    expect(hasFeature(':nth-child(2n of .a)')).toBe(true)
    expect(hasFeature(':nth-child(2n)')).toBe(false)
    expect(wholeSubtreeNames('.box.is-open > :is(.a, :first-child)')).toEqual(['.box', '.is-open'])
  })

  it('takes a ::first-line or a ::first-letter whatever the compound names, and no scrollbar part as a feature', () => {
    expect(leavesNothingToLookFor('p::first-line')).toBe(true)
    expect(wholeSubtreeNames('.box.is-open p::first-letter')).toEqual(['.box', '.is-open'])
    expect(wholeSubtreeNames('.box.is-open ::-webkit-scrollbar-thumb')).toEqual(['.box', '.is-open'])
  })

  it('takes the names of the styled compound itself under a ::first-line or a ::first-letter, one compound or many', () => {
    expect(wholeSubtreeNames('.box.is-open::first-letter')).toEqual(['.box', '.is-open'])
    expect(wholeSubtreeNames('.box.is-open::first-line')).toEqual(['.box', '.is-open'])
    expect(wholeSubtreeNames('.box .lead.is-open::first-line')).toEqual(['.box', '.is-open', '.lead'])
    expect(wholeSubtreeNames('.box:is(.a, .b)::first-letter')).toEqual(['.a', '.b', '.box'])
    expect(wholeSubtreeNames('.box:hover::first-letter')).toEqual(['.box', ':hover'])
    expect(wholeSubtreeNames('.row:host-context(.dark)')).toEqual(['.dark', '.row'])
    // No name to mark, and another pseudo-element marks nothing by itself.
    expect(wholeSubtreeNames('p::first-letter')).toEqual([])
    expect(wholeSubtreeNames('.box.is-open::before')).toEqual([])
  })

  it('takes every pseudo-class Chromium keeps a set for, with an argument or without', () => {
    expect(wholeSubtreeNames('.form:user-invalid > *')).toEqual(['.form', ':user-invalid'])
    expect(wholeSubtreeNames('.form:user-valid > *')).toEqual(['.form', ':user-valid'])
    expect(wholeSubtreeNames('.field:in-range > *')).toEqual(['.field', ':in-range'])
    expect(wholeSubtreeNames('.field:out-of-range > *')).toEqual(['.field', ':out-of-range'])
    expect(wholeSubtreeNames('.field:autofill > *')).toEqual(['.field', ':autofill'])
    expect(wholeSubtreeNames('.field:-webkit-autofill > *')).toEqual(['.field', ':-webkit-autofill'])
    expect(wholeSubtreeNames('x-card:defined > *')).toEqual([':defined'])
    expect(wholeSubtreeNames('.box:dir(rtl) > *')).toEqual(['.box', ':dir'])
    expect(wholeSubtreeNames('.box:lang(en) > *')).toEqual(['.box', ':lang'])
    expect(wholeSubtreeNames('.box:state(open) > *')).toEqual(['.box', ':state'])
    expect(wholeSubtreeNames('.box:first-of-type > *')).toEqual(['.box', ':first-of-type'])
    // Read by their own guards: a :has() and an :nth- one.
    expect(wholeSubtreeNames('.box:has(.x) > *')).toEqual(['.box'])
    expect(wholeSubtreeNames('.box:nth-child(2) > *')).toEqual(['.box'])
    expect(TRACKED_PSEUDO_CLASSES.size).toBeGreaterThan(80)
  })

  it('reads the names inside a :host() and a :host-context() on the left', () => {
    expect(wholeSubtreeNames(':host(.x) > *')).toEqual(['.x'])
    expect(wholeSubtreeNames(':host-context(.dark) .row > *')).toEqual(['.dark', '.row'])
  })
})

describe('recorded: what a record run writes', () => {
  it('takes out a name that is gone and puts none in', () => {
    expect(recorded(['.a', '.b', '.gone'], ['.a', '.b', '.new'], false)).toEqual({ next: ['.a', '.b'], added: [], dropped: ['.gone'], refused: ['.new'] })
  })
  it('puts a name in only when that is said, and never one that was taken out on purpose', () => {
    expect(recorded(['.a'], ['.a', '.new', TAKEN_OUT[0]!], true)).toEqual({ next: ['.a', '.new'], added: ['.new'], dropped: [], refused: [TAKEN_OUT[0]] })
  })
  it('writes back the baseline it was given when nothing changed', () => {
    expect(recorded(['.a', '.b'], ['.b', '.a'], false)).toEqual({ next: ['.a', '.b'], added: [], dropped: [], refused: [] })
  })
})

describe('faults: a baseline that grew, or holds a name with no reason', () => {
  const kept = ['.kept']
  const sorted = new Set(['.a', '.b'])
  it('finds none in a baseline of MAX names, each kept by name or sorted', () => {
    expect(faults(['.a', '.b', '.kept'], 3, kept, sorted)).toEqual([])
  })
  it('names a name that was put in with MAX as it was', () => {
    expect(faults(['.a', '.b', '.kept', '.new'], 3, kept, sorted)).toEqual(['the baseline holds 4 names and MAX says 3', '.new is new on the list and has no entry in KEPT_STATES'])
  })
  it('names it still when MAX was raised for it and it has no entry in KEPT_STATES', () => {
    expect(faults(['.a', '.b', '.kept', '.new'], 4, kept, sorted)).toEqual(['.new is new on the list and has no entry in KEPT_STATES'])
  })
  it('takes it with MAX raised and an entry in KEPT_STATES', () => {
    expect(faults(['.a', '.b', '.kept', '.new'], 4, [...kept, '.new'], sorted)).toEqual([])
  })
  it('names a name that went with MAX not lowered, and a swap of one name for another', () => {
    expect(faults(['.a', '.kept'], 3, kept, sorted)).toEqual(['the baseline holds 2 names and MAX says 3'])
    expect(faults(['.a', '.kept', '.new'], 3, kept, sorted)).toEqual(['.new is new on the list and has no entry in KEPT_STATES'])
  })
})

describe('the names that restyle a whole subtree are the ones the baseline lists', () => {
  const all = sheets()
  const written = all.flatMap(({ file, css }) => sheetSelectors(css).map((s) => ({ file, selector: s.selector })))
  const found = namesIn(written)

  if (process.env.CSS_SUBTREE_NAMES_RECORD === '1') {
    const before = fs.existsSync(BASELINE) ? (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as { names: string[] }).names : []
    const { next, added, dropped, refused } = recorded(before, [...found.keys()], process.env.CSS_SUBTREE_NAMES_RECORD_ADD === '1')
    fs.writeFileSync(BASELINE, JSON.stringify({ names: next }, null, 2) + '\n')
    console.warn(`css-whole-subtree-names-baseline.json: ${dropped.length} taken out${dropped.length ? `: ${dropped.join(' ')}` : ''}; ${added.length} PUT IN${added.length ? ` (CSS_SUBTREE_NAMES_RECORD_ADD=1): ${added.join(' ')}` : ''}; ${refused.length} NOT put in${refused.length ? `: ${refused.join(' ')}` : ''}`)
  }
  const baseline = (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as { names: string[] }).names

  it('flags the two rules that were, and not the rule that says the state now', () => {
    for (const selector of WERE) expect(wholeSubtreeNames(selector), selector).toEqual(expect.arrayContaining(['.is-changed-open', '.session-panel-split', '.session-panel-body']))
    expect(wholeSubtreeNames(IS)).toEqual([])
    // The state is said in the sheets, and the two rules are gone from them.
    const have = new Set(written.map((s) => tight(s.selector)))
    expect(have.has(tight(IS))).toBe(true)
    expect(WERE.filter((selector) => have.has(tight(selector)))).toEqual([])
  })

  it('stops the variable at the chat\'s box, which the rule that reads it leaves out', () => {
    const rules = all.flatMap(({ css }) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@;]+)\{([^{}]*)\}/g)].map((m) => ({ selector: tight(m[1]!), body: m[2]! })))
    const pins = rules.filter((r) => /--sp-split-first-flow-top\s*:\s*initial\s*;/.test(r.body)).map((r) => r.selector)
    expect(pins).toContain(STOPS_AT)
    const readers = rules.filter((r) => /var\(--sp-split-first-flow-top\b/.test(r.body))
    expect(readers.length).toBe(1)
    for (const selector of splitTop(readers[0]!.selector, ',')) expect(subjectOf(selector.trim()), 'a reader of the variable that the chat\'s box could be: the box would read `initial`').toContain(':not(.session-history,')
  })

  it('flags the rule of the split chat column, which stays as written, and keeps its two states by name', () => {
    expect(wholeSubtreeNames(SPLIT_KEPT)).toEqual(['.has-reader', '.is-tree-split', '.session-panel-chat-col'])
    expect(written.some((s) => tight(s.selector) === tight(SPLIT_KEPT))).toBe(true)
    for (const name of ['.has-reader', '.is-tree-split']) {
      expect(Object.keys(KEPT_STATES), name).toContain(name)
      expect(TAKEN_OUT, name).not.toContain(name)
    }
  })

  it('flags the rule above a docked terminal that was, and finds it gone', () => {
    expect(wholeSubtreeNames(DOCK_WAS)).toEqual(['.has-terminal-dock', '.session-panel-diff-col'])
    expect(written.some((s) => tight(s.selector) === tight(DOCK_WAS))).toBe(false)
  })

  it('reads the sheets of web/src: some names, most selectors with none', () => {
    expect(written.length).toBeGreaterThan(10_000)
    expect(found.size).toBeGreaterThan(20)
    expect(written.filter((s) => wholeSubtreeNames(s.selector).length === 0).length).toBeGreaterThan(written.length * 0.9)
  })

  it('gains no name, as written', () => {
    expect(fresh(found, baseline), HOW).toEqual([])
  })

  it('keeps no name that is gone: the baseline only shrinks', () => {
    const gone = baseline.filter((name) => !found.has(name))
    expect(gone, 'gone from the style sheets: lower the baseline with CSS_SUBTREE_NAMES_RECORD=1 bun run test:focus tests/web/css-whole-subtree-names-ratchet.test.ts, and MAX with it').toEqual([])
    expect([...baseline].sort()).toEqual(baseline)
    expect(new Set(baseline).size).toBe(baseline.length)
  })

  it('holds exactly MAX names, and none that is new without an entry in KEPT_STATES', () => {
    const kept = Object.keys(KEPT_STATES)
    expect(faults(baseline, MAX, kept, SORTED_2026_12_20), `MAX goes down with a name that went; a name that is new needs an entry in KEPT_STATES (the box that carries it, what turns it, why it stays). ${HOW}`).toEqual([])
    // The same on this baseline with one name more: red with MAX as it is, red with MAX raised, green only with a reason.
    const grown = [...baseline, '.zz-a-state-that-is-new']
    expect(faults(grown, MAX, kept, SORTED_2026_12_20)).toEqual([`the baseline holds ${MAX + 1} names and MAX says ${MAX}`, '.zz-a-state-that-is-new is new on the list and has no entry in KEPT_STATES'])
    expect(faults(grown, MAX + 1, kept, SORTED_2026_12_20)).toEqual(['.zz-a-state-that-is-new is new on the list and has no entry in KEPT_STATES'])
    expect(faults(grown, MAX + 1, [...kept, '.zz-a-state-that-is-new'], SORTED_2026_12_20)).toEqual([])
  })

  it('keeps the sorted names frozen: the 212 of 2026-12-20, none of them kept by name or taken out', () => {
    expect(SORTED_2026_12_20.size).toBe(212)
    expect([...SORTED_2026_12_20].filter((name) => name in KEPT_STATES || TAKEN_OUT.includes(name))).toEqual([])
  })

  it('keeps out the names that were taken out on purpose', () => {
    expect(TAKEN_OUT.filter((name) => found.has(name) || baseline.includes(name)), HOW).toEqual([])
  })

  it('keeps by name, each with its reason, the states still on a box that holds a large part of the page', () => {
    const kept = Object.keys(KEPT_STATES)
    // One that is gone from the sheets, or was taken out, leaves the list: it is no debt any more.
    expect(kept.filter((name) => !found.has(name) || !baseline.includes(name)), 'no longer a name that restyles a whole subtree: take it out of KEPT_STATES').toEqual([])
    expect(kept.filter((name) => TAKEN_OUT.includes(name))).toEqual([])
    for (const [name, { on, when, why }] of Object.entries(KEPT_STATES)) {
      expect(on.trim() && when.trim(), name).toBeTruthy()
      expect(why.trim().length, name).toBeGreaterThan(20)
    }
  })

  it('gains none as the build writes its sheets: its own rewrite of list subjects, then its minifier', async () => {
    const rewritten = all.flatMap(({ file, css }) => {
      const taken = !declaresNamespace(css)
      return sheetSelectors(css).flatMap((s) => (taken ? keySubject(s.selector) : [s.selector]).map((selector) => ({ file, selector })))
    })
    expect(rewritten.length).toBeGreaterThan(written.length)
    expect(fresh(namesIn(rewritten), baseline), HOW).toEqual([])
    const minified = (await Promise.all(all.map(async ({ file, css }) => {
      const out = await transform(css, { loader: 'css', minify: true, target: ['chrome87', 'edge88', 'firefox78', 'safari14'], logLevel: 'silent' })
      return sheetSelectors(out.code).map((s) => ({ file, selector: s.selector }))
    }))).flat()
    expect(minified.length).toBeGreaterThan(10_000)
    const small = namesIn(minified)
    expect(fresh(small, baseline), HOW).toEqual([])
    expect(TAKEN_OUT.filter((name) => small.has(name))).toEqual([])
  })
})
