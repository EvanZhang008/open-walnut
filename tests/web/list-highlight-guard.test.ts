/**
 * The row the arrows are on in a suggestion list (the keyboard highlight) is the shared Picked
 * row's highlight (standard.md, "Choice controls", "Picked row"): the row carries `wn-pick-row` and
 * `data-active="true"`, and its fill is `.wn-pick-row[data-active='true']` (`--bg-hover`,
 * styles/pick-and-nav.css), never a class of the view's own.
 *
 * 2026-12-10 UI audit: that one row was drawn five ways. The @ mention palette, the file mention
 * popup, session search, the Quick bar and the tag editor filled it with --accent-subtle; the diff
 * compare picker, the file explorer's path suggestions and the notes wiki-link list with 12 % of the
 * accent; the notes command palette, tag list, the triage rule task picker and the adopt / release
 * worker lists with --bg-hover; the notes slash menu with an rgba fallback; the "Multiple notes
 * named X" picker with nothing at all. Each toggled a class of its own (`selected`, `is-selected`,
 * `is-active`, `active`, `qb-result-on`, `notes-slash-item-active`, `trr-pick-active`).
 *
 * The class, in web/src and the shipped plugins: a className that turns a class on by comparing an
 * index or a key with a highlight state (`i === selectedIdx ? ' selected' : ''`). A comparison that
 * is another kind of state (a picked day, the comparison in effect) is listed below with what it is;
 * a new one fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { openingTags } from './choice-controls-scan'
import { keyFiles } from './ui-standard-scan'

const ROOT = path.join(__dirname, '..', '..')

/** Class toggles on a highlight-named state that are another kind of state. `file | the state compared`. */
const KNOWN: Record<string, string> = {
  // The shared menu's own keyboard highlight: a ring, louder than a fill on purpose (focus stays on the
  // container, so the ring is the only mark, and it lands on disabled rows too). A menu, not a suggestion list.
  'web/src/components/common/ContextMenu.tsx | focusIndex': 'the shared context menu’s keyboard ring (globals.css .wn-context-menu-item.focused)',
  // Other kinds of state.
  'web/src/components/settings/sections/cloud/CloudProviderPicker.tsx | selected': 'the provider card picked for the companion: a current value',
  'web/src/components/passwords/VaultBrowser.tsx | selectedId': 'the item open in the detail pane: a current value',
  'web/src/components/notes/NotesChatSwitcher.tsx | active': 'the chat the notes pane shows: a current value',
  'web/src/components/tasks/QuickSortView.tsx | at': 'the card Quick sort is on: a card, not a row of a list',
  'web/src/components/first-run/FirstRunDialog.tsx | index': 'the dot of the step the setup dialog is on',
  'web/src/components/settings/sections/SttModelRows.tsx | active': 'the speech model in use: a current value',
  'web/src/components/sessions/SessionDiffView.tsx | selectedId': 'the file the diff shows: a current value',
  'web/src/components/tasks/ViewDropdown.tsx | cursor': 'the keyboard cursor over a grid of chips: an outline, since a chip that is on is already a fill',
  'web/src/components/tasks/WorkerFoldTree.tsx | focusedTaskId': 'the task whose panel is open: a current value',
  'web/src/components/tasks/StatusSections.tsx | handlers.focusedTaskId': 'the task whose panel is open: a current value',
  'web/src/components/settings/sections/UsageTables.tsx | activeName': 'the row the usage chart is filtered by: a current value',
  'web/src/components/sessions/SideQuestionDrawer.tsx | state.activeThreadId': 'the side question the drawer shows: a current value',
  'web/src/components/sessions/SessionServerList.tsx | activePort': 'the server whose preview is open: a current value',
  'web/src/components/sessions/DraftDecisionRow.tsx | activeField': 'the chip whose picker is open',
  'web/src/components/notes/NotesTreePanel.tsx | selectedPath': 'the note that is open: a current value',
  'web/src/components/notes/NotesRecentGroup.tsx | selectedPath': 'the note that is open: a current value',
  'web/src/components/notes/NotesBookmarksGroup.tsx | selectedPath': 'the note that is open: a current value',
  'web/src/apps/mail/MailAccountFolders.tsx | selectedMailboxId': 'the mailbox the list shows: a current value',
  'examples/plugins/walnut-time/src/web/tape.tsx | hoverTaskId': 'the task the pointer is on in a chart, lit in its row and its bar together',
}

/** Rules that fill a `data-active` row with something other than the shared fill. `file | selector`. */
const KNOWN_FILLS: Record<string, string> = {
  "web/src/styles/globals.css | .task-kebab-project-current[data-active='true']": 'the task menus: a row whose flyout is open keeps the menu’s own hover tint',
  "web/src/styles/globals.css | .task-kebab-item[data-active='true']": 'the task menus: a row whose flyout is open keeps the menu’s own hover tint',
  "web/src/styles/globals.css | .task-kebab-item.wn-pick-row[data-active='true']": 'the task menus: a row whose flyout is open keeps the menu’s own hover tint',
}

/** The value of one attribute written as `name={...}`, braces balanced; undefined when it is not there. */
function braced(attrs: string, name: string): string | undefined {
  const at = attrs.search(new RegExp(`\\b${name}=\\{`))
  if (at < 0) return undefined
  let depth = 0
  const start = attrs.indexOf('{', at)
  for (let i = start; i < attrs.length; i++) {
    if (attrs[i] === '{') depth++
    else if (attrs[i] === '}' && --depth === 0) return attrs.slice(start + 1, i)
  }
  return undefined
}

const NAME = String.raw`[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*`
const OPERAND = String.raw`${NAME}|-?\d+`
/** A highlight state, by the last part of its name: the row the arrows (or the pointer) are on. */
const HIGHLIGHT = /^(?:(?:selected|active|cursor|highlight(?:ed)?|hi|hover(?:ed)?|focus(?:ed)?|kb|nav|pointer)(?:[A-Z]\w*)?|index|at)$/
/** `a === b ? 'cls'` and `a === b && 'cls'`: a class turned on by a comparison. */
const TERNARY = new RegExp(String.raw`(${OPERAND})\s*[!=]==?\s*(${OPERAND})\s*\)?\s*(?:\?|&&)\s*['"\`]\s*[A-Za-z]`, 'g')
/** `{ selected: i === active }` in a class helper's object: the same toggle. */
const OBJECT_KEY = new RegExp(String.raw`['"]?[A-Za-z][\w-]*['"]?\s*:\s*(${OPERAND})\s*[!=]==?\s*(${OPERAND})\s*[,}]`, 'g')

const lastPart = (name: string) => name.split(/\??\./).pop() ?? name
/** A loop's own position (`i`, `at`, `index`): the state, when the other side names one, is the other side. */
const LOOP = /^(?:i|j|k|n|at|idx|index)$/

/** The highlight state of one comparison, or undefined when neither side names one. */
function stateOf(a: string, b: string): string | undefined {
  // A state against a literal (`active !== undefined`, `index === 0`) asks whether it is set, not which row it is on.
  if ([a, b].some((side) => /^(?:-?\d+|null|undefined|true|false)$/.test(side))) return undefined
  const named = [a, b].filter((side) => HIGHLIGHT.test(lastPart(side)))
  if (named.length < 2) return named[0]
  return named.find((side) => !LOOP.test(lastPart(side))) ?? b
}

/** `const isActive = idx === selectedIdx`: a comparison kept in a name first (PathList, 2026-12-10). */
const KEPT = new RegExp(String.raw`\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(${OPERAND})\s*[!=]==?\s*(${OPERAND})\s*;`, 'g')
/** `isActive ? ' active'` and `isActive && 'active'`: a class turned on by a name. */
const BY_NAME = /([A-Za-z_$][\w$]*)\s*(?:\?|&&)\s*['"`]\s*[A-Za-z]/g

/** The highlight states one source's classNames toggle a class on, sorted. */
export function highlightToggles(src: string): string[] {
  const kept = new Map<string, string>()
  for (const m of src.matchAll(KEPT)) {
    const state = stateOf(m[2], m[3])
    if (state) kept.set(m[1], state)
  }
  const out = new Set<string>()
  for (const t of openingTags(src)) {
    const cls = braced(t.attrs, 'className')
    if (!cls) continue
    for (const re of [TERNARY, OBJECT_KEY]) {
      for (const m of cls.matchAll(re)) {
        const state = stateOf(m[1], m[2])
        if (state) out.add(state)
      }
    }
    for (const m of cls.matchAll(BY_NAME)) {
      const state = kept.get(m[1])
      if (state) out.add(state)
    }
  }
  return [...out].sort()
}

describe('the row the arrows are on is the shared keyboard highlight', () => {
  it('reads each shape of a toggle', () => {
    expect(highlightToggles("<div className={`row${i === selectedIdx ? ' selected' : ''}`} />")).toEqual(['selectedIdx'])
    expect(highlightToggles("<div className={`row ${i === selectedIndex ? 'row-active' : ''}`} />")).toEqual(['selectedIndex'])
    expect(highlightToggles("<div className={`row${row.key === selectedKey ? ' selected' : ''}`} />")).toEqual(['selectedKey'])
    expect(highlightToggles("<li className={i === cursor ? 'on' : undefined} />")).toEqual(['cursor'])
    expect(highlightToggles("<button className={`pick${active === i ? ' is-active' : ''}`} />")).toEqual(['active'])
    expect(highlightToggles("<div className={clsx('row', i === activeIndex && 'hl')} />")).toEqual(['activeIndex'])
    expect(highlightToggles("<div className={cx('row', { selected: i === highlighted })} />")).toEqual(['highlighted'])
    // A comparison kept in a name first.
    expect(highlightToggles("const isActive = idx === selectedIdx;\n<div className={`row${isActive ? ' active' : ''}`} />")).toEqual(['selectedIdx'])
    // Two names that both read as a position: the one that is not the loop's own.
    expect(highlightToggles("<div className={`item${focusIndex === at ? ' focused' : ''}`} />")).toEqual(['focusIndex'])
    expect(highlightToggles("<div className={`row${at === index ? ' row-on' : ''}`} />")).toEqual(['index'])
    // The shared highlight, a toggle on some other state, and a state that is no comparison.
    expect(highlightToggles("<div className=\"row wn-pick-row\" data-active={i === selectedIdx ? 'true' : undefined} />")).toEqual([])
    expect(highlightToggles("<div className={`row${t.id === pinnedId ? ' pinned' : ''}`} />")).toEqual([])
    expect(highlightToggles("<div className={`row${selected ? ' is-selected' : ''}`} />")).toEqual([])
    expect(highlightToggles("const canBeOn = active !== undefined;\n<div className={`row${canBeOn ? ' wn-pick-row' : ''}`} />")).toEqual([])
  })

  it('every class toggled on a highlight state is listed with what it is', () => {
    const files = keyFiles(['.tsx'])
    expect(files.length).toBeGreaterThan(400)
    const found = files.flatMap((f) => highlightToggles(fs.readFileSync(f, 'utf8')).map((state) => `${path.relative(ROOT, f).split(path.sep).join('/')} | ${state}`))
    expect(found.filter((g) => !(g in KNOWN)), 'A row that toggles a class of its own for the row the arrows are on: give the row `wn-pick-row` and write `data-active={<the same condition> ? \'true\' : undefined}`; the fill is `.wn-pick-row[data-active=\'true\']` (styles/pick-and-nav.css). If the class is another kind of state (a picked value, an open row), list it in KNOWN with what it is').toEqual([])
    // The list holds no entry whose toggle is gone.
    expect(Object.keys(KNOWN).filter((k) => !found.includes(k)), 'a listed toggle no longer exists: remove its line').toEqual([])
  })

  it('no stylesheet gives the row the arrows are on a fill of its own', () => {
    // The className half cannot see a stylesheet that beats the shared rule (the topic composer's
    // mention rows took the task menus' tint through their row class, 2026-12-10).
    const found: string[] = []
    for (const f of keyFiles(['.css'])) {
      const rel = path.relative(ROOT, f).split(path.sep).join('/')
      if (rel === 'web/src/styles/pick-and-nav.css') continue
      const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const fill = /\bbackground(?:-color)?\s*:\s*([^;]+)/.exec(m[2])?.[1].trim()
        if (!fill || fill === 'var(--bg-hover)') continue
        for (const sel of m[1].split(',').map((x) => x.trim().replace(/\s+/g, ' '))) {
          if (sel.includes('[data-active')) found.push(`${rel} | ${sel}`)
        }
      }
    }
    expect(found.filter((g) => !(g in KNOWN_FILLS)), 'A stylesheet that fills a `data-active` row itself: the fill is the shared rule’s (`.wn-pick-row[data-active=\'true\']`, `--bg-hover`). Remove it, or write `var(--bg-hover)` where a rule of the row’s own class must be beaten').toEqual([])
    expect(Object.keys(KNOWN_FILLS).filter((k) => !found.includes(k)), 'a listed fill no longer exists: remove its line').toEqual([])
  })
})
