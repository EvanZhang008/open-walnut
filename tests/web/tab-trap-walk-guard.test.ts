/**
 * A Tab trap moves the focus through the one walk (web/src/utils/focus-walk.ts: `focusStopFrom`;
 * a layer's own keys through the layers' `moveOverlayFocus`), which asks the browser whether the
 * focus moved and goes on to the next stop when it did not.
 *
 * 2026-12-18, the UI audit: a popover's Tab picked its next stop by index and called focus() on it.
 * A key hidden by `visibility` keeps its box, so it was a stop, and focus() on it does nothing: on
 * the Display menu with one stop hidden, Tab went 0 > 1 > 1 > 1 and Shift+Tab 4 > 3 > 3 > 3. Eleven
 * places were written that way (the overlay layers, the plugin dialog, the dialogs' focus hook, the
 * org chart's question, the phone sidebar, the hidden Home's redirect, and five traps that only wrap
 * at their ends); 2026-12-11 the dialogs' hook had met the same fault with a closed fold and
 * filtered that one cause.
 *
 * What this reads (web/src, plugin-store, examples/plugins; .ts and .tsx; comments removed): every
 * file that tests the Tab key (`=== 'Tab'`, `!== 'Tab'`, `case 'Tab'`) and calls `.focus(`.
 * 1. It calls the walk, or it is on NOT_A_TRAP with what its Tab does.
 * 2. A file that calls the walk focuses no stop it picked itself: no `list[i].focus(`,
 *    `list.at(-1)?.focus(`, `first.focus(`, `last.focus(`, `next.focus(`, `target.focus(`.
 *    A focus that is no Tab step and reads like one is on NOT_A_STEP, by `<file>: <call>`.
 * 3. A file that starts the walk from an end of its list (`focusStopFrom(list, 0, …)`, `-1`,
 *    `back ? -1 : 0`: a wrap) asks `atTrapEnd(stops, current, back)` for where its ends are, and
 *    tests the focus against no `first` or `last` of a list. `atTrapEnd` reads the ends by the stops
 *    that can take the focus: with a hidden stop last in the list, Tab from the stop before it left
 *    the task board for <body> (measured, Chromium and WebKit). The board had read its end by index
 *    (`at === list.length - 1`), so the rule keys on the wrap, not on how the end was written.
 * Both lists hold only what is still there.
 *
 * What it cannot see: a trap whose Tab test and focus() stand in two files; a stop held under
 * another name (`const b = list[i]; b.focus()`); a file on NOT_A_TRAP that later grows a trap (its
 * reason is read by a person); arrow keys that focus a picked menu item (not a Tab trap); a file
 * that asks `atTrapEnd` for one wrap and reads the end of another by index.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { stripComments } from './source-text-scan'

const ROOT = join(__dirname, '..', '..')
const TAB_KEY = /(?:===|!==)\s*['"]Tab['"]|\bcase\s+['"]Tab['"]/
const WALK = /\b(?:focusStopFrom|moveOverlayFocus)\s*\(/
const LIST_END = /\b(?:activeElement|active)\s*===\s*(?:first|last)\b/g
const END_WRAP = /\bfocusStopFrom\(\s*[\w.]+\s*,\s*(?:0|-1|[\w.]+\s*\?\s*-1\s*:\s*0)\s*,/
const ASKS_END = /\batTrapEnd\s*\(/
const PICKED = /\][!?]?\)?\??\.focus\(|\.at\(-?\d+\)[!?]?\??\.focus\(|\b(?:first|last|next|target)[!?]?\??\.focus\(/g

/** `<file>` that tests the Tab key, calls focus() and is no trap: what its Tab does. */
const NOT_A_TRAP: Record<string, string> = {
  'web/src/components/settings/inputs/SecretInput.tsx': 'Tab leaves the field as anywhere: any other key selects a masked secret first, so typing replaces it whole',
  'web/src/components/chat/ChatInput.tsx': 'Tab takes a completion or a mention, Shift+Tab steps the mode: the composer keeps the focus',
  'web/src/components/chat/DrawingPad.tsx': "Tab is only let go on: every other key pressed in the editor stops at the dialog, and the dialog's hook (useModalOverlay) keeps Tab inside",
  'web/src/components/drawing/DrawingWorkspace.tsx': "Tab is only let go on from a drawing's name field, whose other keys stop there: the dialog's hook keeps it inside",
  'web/src/components/org/ack-stay-focus.ts': 'Tab is only heard: a Tab pressed while an Undo is on its way ends the watch that keeps the focus on that card, and moves as anywhere',
  'web/src/components/common/ContextMenu.tsx': 'Tab steps the highlighted row, an index and not the focus; its focus() calls put the focus on the menu and back on the row it came from',
  'web/src/components/hosts/MachinePicker.tsx': 'Tab closes the picker',
  'web/src/components/notes/NoteZoom.tsx': "Tab goes to the zoom's one key, Close",
  'web/src/components/notes/NotesEditor.tsx': "Tab indents a list item or moves through a table: the editor's own key",
  'web/src/components/notes/slash-commands/NoteLinkPanel.tsx': 'Tab picks the highlighted note, as Enter does',
  'web/src/components/quickbar/QuickBar.tsx': 'Tab opens the picker of who gets the words, or switches the mode',
  'web/src/components/quickbar/QuickBarPicker.tsx': 'Tab closes the picker',
  'web/src/components/sessions/DiffComparePicker.tsx': 'Tab closes the picker',
  'web/src/components/sessions/SessionTerminal.tsx': 'Tab is sent to the terminal as a tab character',
  'web/src/components/sessions/ThreadPathBar.tsx': 'Tab closes the menu and gives the focus back to its anchor',
  'web/src/components/sessions/ThreadStackCrumbs.tsx': 'Tab closes the menu; its arrow keys move among menu items that are all drawn',
  'web/src/components/sessions/ThreadStackMenu.tsx': 'Tab closes the menu; its arrow keys move among menu items that are all drawn',
  'web/src/components/tasks/TodoSearchBar.tsx': 'Tab is only noted: he moved the focus himself',
  'web/src/utils/composer-caret-keep.ts': 'Tab only ends the typed run it tracks',
}

/** `<file>: <call>` in a file that walks, where the call is not a step of its Tab: what it is. */
const NOT_A_STEP: Record<string, string> = {
  'web/src/apps/mail/MailUnsubscribePlanDialog.tsx: first?.focus(': 'the focus on open: the first row that can be ticked',
}

/** What a source does with Tab and the focus: `walks`, `picked` (stops it focuses itself), `listEnds` (ends it reads off its list), or null when it is not read. */
export function readTabFocus(source: string): { walks: boolean; picked: string[]; listEnds: number } | null {
  const src = stripComments(source)
  if (!TAB_KEY.test(src) || !src.includes('.focus(')) return null
  // An end read off the list: a first or last compared with the focus, or a wrap with no atTrapEnd beside it.
  const listEnds = [...src.matchAll(LIST_END)].length + (END_WRAP.test(src) && !ASKS_END.test(src) ? 1 : 0)
  return { walks: WALK.test(src), picked: [...src.matchAll(PICKED)].map((m) => m[0]), listEnds }
}

describe('a Tab trap moves the focus through the one walk', () => {
  const read = keyFiles(['.ts', '.tsx'])
    .map((file) => ({ file: relative(ROOT, file), found: readTabFocus(readFileSync(file, 'utf8')) }))
    .filter((r): r is { file: string; found: { walks: boolean; picked: string[]; listEnds: number } } => r.found !== null)

  it('reads the traps: the dialogs walk, the plugin dialog and the hand-written ones', () => {
    expect(read.filter((r) => r.found.walks).map((r) => r.file)).toEqual(expect.arrayContaining([
      // The two dialog hooks' one walk (useDialogFocus and useModalOverlay call it).
      'web/src/utils/dialog-tab.ts',
      'web/src/plugins/PluginDialogHost.tsx',
      'web/src/components/org/OrgChartSheet.tsx',
      'web/src/components/layout/AppShell.tsx',
      'web/src/components/sessions/EngineSettingsPopover.tsx',
      'web/src/hooks/useHiddenHome.ts',
    ]))
  })

  it('a file that handles Tab and calls focus() walks, or says what its Tab does', () => {
    const grew = read.filter((r) => !r.found.walks && !NOT_A_TRAP[r.file]).map((r) => r.file)
    expect(grew, `A Tab trap moves the focus with focusStopFrom(stops, from, back) (web/src/utils/focus-walk.ts): it passes over a stop that cannot take the focus. A file whose Tab is no trap goes on NOT_A_TRAP with what its Tab does:\n${grew.join('\n')}`).toEqual([])
  })

  it('a file that walks focuses no stop it picked itself', () => {
    const picked = read.filter((r) => r.found.walks).flatMap((r) => r.found.picked.map((call) => `${r.file}: ${call}`)).filter((key) => !NOT_A_STEP[key])
    expect(picked, `focus() on a stop picked from a list has no check that the focus moved; give the list and the place to focusStopFrom:\n${picked.join('\n')}`).toEqual([])
  })

  it('a file that walks finds its ends by the stops that can take the focus, not by its list', () => {
    const byList = read.filter((r) => r.found.walks && r.found.listEnds > 0).map((r) => r.file)
    expect(byList, `A trap that wraps at its ends (a walk started from 0 or -1) asks atTrapEnd(stops, document.activeElement, back) (web/src/utils/focus-walk.ts), never "is it the first or last of my list", by name or by index: a stop that cannot take the focus may stand there:\n${byList.join('\n')}`).toEqual([])
  })

  it('NOT_A_TRAP and NOT_A_STEP hold only what is still there', () => {
    const live = new Set(read.filter((r) => !r.found.walks).map((r) => r.file))
    expect(Object.keys(NOT_A_TRAP).filter((file) => !live.has(file)), 'It walks now, or handles Tab no more: take it off NOT_A_TRAP').toEqual([])
    const calls = new Set(read.filter((r) => r.found.walks).flatMap((r) => r.found.picked.map((call) => `${r.file}: ${call}`)))
    expect(Object.keys(NOT_A_STEP).filter((key) => !calls.has(key)), 'Gone from the source: take it off NOT_A_STEP').toEqual([])
  })

  it('finds a walk by index, a wrap at the ends and a picked target, and passes the shared walk and a file with no Tab', () => {
    const tab = "if (e.key !== 'Tab') return;\n"
    expect(readTabFocus(`${tab}stops[next].focus({ preventScroll: true });`)).toEqual({ walks: false, picked: ['].focus('], listEnds: 0 })
    expect(readTabFocus(`${tab}focusStopFrom(stops, at, false); btns[next]!.focus();`)).toEqual({ walks: true, picked: [']!.focus('], listEnds: 0 })
    expect(readTabFocus(`${tab}focusStopFrom(a, 0, false); (back ? stops[stops.length - 1] : stops[0]).focus();`)?.picked).toEqual(['])' + '.focus('])
    expect(readTabFocus(`${tab}focusStopFrom(a, 0, false); items.at(-1)?.focus(); last.focus(); first?.focus(); target.focus();`)?.picked).toEqual(['.at(-1)?.focus(', 'last.focus(', 'first?.focus(', 'target.focus('])
    expect(readTabFocus(`switch (e.key) { case 'Tab': controls[i]?.focus(); }`)).toEqual({ walks: false, picked: [']?.focus('], listEnds: 0 })
    expect(readTabFocus(`${tab}e.preventDefault(); focusStopFrom(stops, at + 1, e.shiftKey); inputRef.current?.focus();`)).toEqual({ walks: true, picked: [], listEnds: 0 })
    expect(readTabFocus(`${tab}if (!moveOverlayFocus(root, e.shiftKey)) root.focus({ preventScroll: true });`)).toEqual({ walks: true, picked: [], listEnds: 0 })
    // An end read off the list: the wrap misses when the stop there cannot take the focus.
    expect(readTabFocus(`${tab}if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); focusStopFrom(stops, 0, false); } else if (e.shiftKey && document.activeElement === first) focusStopFrom(stops, -1, true); root.focus();`)?.listEnds).toBe(3)
    // The same end read by index, or under another name: the wrap from a literal end still tells.
    expect(readTabFocus(`${tab}const current = items.indexOf(document.activeElement); if (e.shiftKey && current <= 0) focusStopFrom(items, -1, true); else if (current === items.length - 1) focusStopFrom(items, 0, false); root.focus();`)?.listEnds).toBe(1)
    expect(readTabFocus(`${tab}const active = document.activeElement; if (active === last) focusStopFrom(stops, at, false); root.focus();`)?.listEnds).toBe(1)
    expect(readTabFocus(`${tab}if (edge) focusStopFrom(stops, e.shiftKey ? -1 : 0, e.shiftKey); root.focus();`)?.listEnds).toBe(1)
    expect(readTabFocus(`${tab}if (atTrapEnd(stops, document.activeElement, e.shiftKey)) { e.preventDefault(); focusStopFrom(stops, e.shiftKey ? -1 : 0, e.shiftKey); } root.focus();`)).toEqual({ walks: true, picked: [], listEnds: 0 })
    // A comment that names the key or a focus call is not read; nor is a file with only one of the two.
    expect(readTabFocus(`// if (e.key === 'Tab') stops[0].focus()\nconst x = 1;`)).toBeNull()
    expect(readTabFocus(`if (e.key === 'Enter') input.focus();`)).toBeNull()
    expect(readTabFocus(`${tab}onClose();`)).toBeNull()
  })
})
