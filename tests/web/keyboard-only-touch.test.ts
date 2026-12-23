/**
 * What names a key shows only where keys are (standard.md: "What names a key").
 *
 * 2026-12-22, the UI audit at 393 px on a touch screen: the mention palette and a draft's folder
 * picker each ended in two lines of key hints (51 px: arrows, Tab, Esc), the file popup in one, the
 * folder picker's host row said "Shift+Tab" and the Home board's sort note listed nine keys. Three
 * views had answered it before, each its own way: the chat recall line under `pointer: coarse`, the
 * drawing pad and the prompt cards by the phone layout.
 *
 * One rule now (overlay-family.css): under `@media (pointer: coarse)` a key hint (`wn-key-hint`)
 * and whatever carries `wn-keyboard-only` take no room. KeyHints marks a foot that holds only keys.
 * A hint for words to type ("@?", KeyHints' `'typed'`) is no key: it stays, and its foot with it.
 *
 * This reads every .tsx of web/src by its syntax tree and fails when
 *  - a `<kbd>` is drawn outside a hint and outside the mark, or
 *  - words inside JSX name a key by its sign (the command key, Shift, Return, Tab, Backspace), as a
 *    chord ("Shift+", "Ctrl+") or as Esc, outside a tooltip, a hint pair, a cap and the mark,
 * unless its file is listed below with how many it holds and why they stay. The lists only shrink.
 * It also fails when a hint is handed to KeyHints as `'typed'` for anything but the words listed
 * below: a key called typed would stay on a touch screen.
 *
 * What it cannot see: a string built outside the JSX (a label helper, a table of rows), a key
 * named in plain words other than Esc ("press Enter": a touch keyboard has that one), and an arrow
 * key written as its sign in plain words (an arrow is also drawn where it names no key).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { WEB, placeOf, scan } from './keyboard-only-scan'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { KeyHints } from '../../web/src/components/common/KeyHints'
import { scanCss } from './css-scan'

/** Caps that stay on a touch screen: how many the file draws, and why. */
const CAPS_AS_IS: Record<string, [number, string]> = {
  'components/common/KeyHints.tsx': [1, 'the cap of a hint for words to type ("@?"): a touch keyboard has those'],
  'pages/MainPage.tsx': [2, 'a column\'s number, drawn only while the jump modifier key is held'],
  'keyboard/ShortcutHint.tsx': [1, 'a button\'s key, drawn only while the switching modifier key is held'],
  'keyboard/ShortcutKeys.tsx': [1, 'the table of keys in the shortcuts help and in Settings: the page is about keys'],
  'components/passwords/ExtensionInstall.tsx': [6, 'steps to take in another app on a Mac, not keys of this page'],
  'components/notes/CommandPalette.tsx': [1, '"Press Return to create": a touch keyboard\'s return key creates it too'],
  'components/quickbar/QuickBarFoot.tsx': [2, 'the quick bar\'s foot, not converted yet: its words follow its caps (it draws its key line only off the phone layout)'],
  'components/quickbar/QuickBarPicker.tsx': [3, 'the quick bar, as its foot'],
  'components/quickbar/QuickBarResults.tsx': [1, 'the quick bar, as its foot'],
  'components/org/thread-sweep-frame.tsx': [3, 'the key sweep of thread cards: a line shows on the card the keys focused; not measured on a touch screen yet'],
  'components/org/ThreadSweepBar.tsx': [1, 'the key sweep of thread cards, as its lines'],
}

/** Words that name a key and stay: how many the file holds, and why. */
const WORDS_AS_IS: Record<string, [number, string]> = {
  'components/settings/sections/TasksSection.tsx': [4, 'Settings words about the shortcut a switch turns on'],
  'components/settings/sections/KeyboardShortcutsSection.tsx': [1, 'Settings, Keyboard shortcuts: the page is about keys'],
  'components/sessions/SessionDiffView.tsx': [1, 'a placeholder that names its keys: placeholders are a class of their own (standard.md: a shortcut goes in the tooltip)'],
  'components/tasks/TodoPanel.tsx': [1, 'a placeholder that names its keys, as the diff view\'s'],
}

/** Words a hint may call typed: text a touch keyboard types, never a key. */
const TYPED_WORDS = ['@?']

describe('what names a key shows only where keys are', () => {
  const found = scan()

  it('the family rule takes a key hint and the mark off a touch screen', () => {
    const decls = scanCss('styles/overlay-family.css', fs.readFileSync(path.join(WEB, 'styles/overlay-family.css'), 'utf-8'))
    const gone = decls.filter((d) => d.prop === 'display' && /^none\s*!important$/.test(d.value) && d.atRules.some((a) => /^@media \(pointer:\s*coarse\)$/.test(a)))
    expect(gone.flatMap((d) => d.selectors).sort()).toEqual(['html .wn-key-hint', 'html .wn-keyboard-only'])
  })

  it('KeyHints marks a foot that holds only keys, and leaves one that holds more', () => {
    const foot = (children?: unknown) => renderToStaticMarkup(createElement(KeyHints, { hints: [['Esc', 'close'], false] }, children as never)).match(/^<div class="([^"]*)"/)?.[1]
    expect(foot()).toBe('wn-menu-foot wn-keyboard-only')
    expect(foot(false)).toBe('wn-menu-foot wn-keyboard-only')
    expect(foot(createElement('span', null, '3 of 9'))).toBe('wn-menu-foot')
    const hint = renderToStaticMarkup(createElement(KeyHints, { hints: [['Esc', 'close']] }))
    expect(hint).toContain('<span class="wn-key-hint"><kbd class="wn-key">Esc</kbd> close</span>')
    // Words to type are no key: the hint stays on a touch screen, and so does its foot.
    const typed = renderToStaticMarkup(createElement(KeyHints, { hints: [['Esc', 'close'], ['@?', 'recents', 'typed']] }))
    expect(typed).toMatch(/^<div class="wn-menu-foot">/)
    expect(typed).toContain('<span class="wn-typed-hint"><kbd class="wn-key">@?</kbd> recents</span>')
  })

  it('a hint called typed names words to type, never a key', () => {
    const off = Object.entries(found.typed).flatMap(([file, w]) => w.filter((x) => !TYPED_WORDS.includes(x)).map((x) => `${file}: ${x}`))
    expect(off, 'a key is a plain hint (it goes on a touch screen); only words a touch keyboard types are typed').toEqual([])
    expect(Object.keys(found.typed).length, 'the scan no longer finds the typed hints it is here for').toBeGreaterThan(0)
  })

  it('a keyed option keeps its inset only where its number cap shows', () => {
    const decls = scanCss('styles/globals.css', fs.readFileSync(path.join(WEB, 'styles/globals.css'), 'utf-8'))
    const inset = decls.filter((d) => d.prop === 'padding-left' && d.selectors.some((s) => s.includes('.qp-option--keyed')))
    expect(inset.length).toBeGreaterThan(0)
    // The cap is wn-keyboard-only: an inset that stayed on a touch screen would be an empty 32 px.
    expect(inset.filter((d) => !d.atRules.some((a) => /not all and \(pointer:\s*coarse\)/.test(a))).map((d) => d.selectors.join(', '))).toEqual([])
  })

  it('every <kbd> is in a hint or under the mark', () => {
    const off = Object.entries(found.caps).filter(([file, n]) => n !== (CAPS_AS_IS[file]?.[0] ?? 0)).map(([file, n]) => `${file}: ${n} (listed ${CAPS_AS_IS[file]?.[0] ?? 0})`)
    expect(off, 'give the cap wn-keyboard-only (or draw it with KeyHints); a cap that must stay is listed with why').toEqual([])
    expect(Object.keys(CAPS_AS_IS).filter((file) => !found.caps[file]), 'it holds no such cap now: drop it from the list').toEqual([])
  })

  it('words inside JSX that name a key are in a tooltip, a hint, a cap or under the mark', () => {
    const off = Object.entries(found.words).filter(([file, w]) => w.length !== (WORDS_AS_IS[file]?.[0] ?? 0)).map(([file, w]) => `${file}: ${w.length} (listed ${WORDS_AS_IS[file]?.[0] ?? 0}): ${w.join(' | ')}`)
    expect(off, 'wrap the words in wn-keyboard-only, or move the key into the tooltip; words that must stay are listed with why').toEqual([])
    expect(Object.keys(WORDS_AS_IS).filter((file) => !found.words[file]), 'it holds no such words now: drop it from the list').toEqual([])
  })

  it('the scan tells a marked cap, a tooltip and a hint pair from words in sight', () => {
    const at = (code: string, find: string) => {
      const sf = ts.createSourceFile('x.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      let hit: ts.Node | undefined
      const visit = (n: ts.Node) => { if (!hit && (ts.isJsxText(n) || ts.isStringLiteral(n)) && n.text.includes(find)) hit = n; ts.forEachChild(n, visit) }
      visit(sf)
      return hit ? placeOf(hit) : 'none'
    }
    expect(at('const a = <span className="x wn-keyboard-only">Shift+Tab</span>', 'Shift+')).toBe('mark')
    expect(at('const a = <span className="x">Shift+Tab</span>', 'Shift+')).toBe('drawn')
    expect(at('const a = <p>Press <kbd>Ctrl+K</kbd></p>', 'Ctrl+')).toBe('cap')
    expect(at('const a = <button title="Send (Ctrl+Enter)">Send</button>', 'Ctrl+')).toBe('not-drawn')
    // A component may draw its title as words (EmptyState does).
    expect(at('const a = <EmptyState title="Press Ctrl+K to find a note" />', 'Ctrl+')).toBe('drawn')
    expect(at('const a = <span className={on ? "wn-keyboard-only" : ""}>Shift+Tab</span>', 'Shift+')).toBe('drawn')
    expect(at('const a = <span className={`x wn-keyboard-only${on ? " y" : ""}`}>Shift+Tab</span>', 'Shift+')).toBe('mark')
    expect(at('const a = <ul>{rows.map((r) => { return "Ctrl+K" })}</ul>', 'Ctrl+')).toBe('drawn')
    expect(at('const a = <p>Press Esc to close</p>', 'Esc')).toBe('drawn')
    expect(at('const a = <input placeholder="Search (Ctrl+K)" />', 'Ctrl+')).toBe('drawn')
    expect(at('const a = <KeyHints hints={[["Ctrl+K", "find"]]} />', 'Ctrl+')).toBe('pair')
    expect(at('const a = <p>{on ? "Ctrl+K finds" : "none"}</p>', 'Ctrl+')).toBe('drawn')
    expect(at('const a = <ul>{rows.map((r) => <li>Ctrl+K</li>)}</ul>', 'Ctrl+')).toBe('drawn')
    expect(at('const a = <div {...(on ? { "aria-keyshortcuts": "Shift+F10" } : {})} />', 'Shift+')).toBe('not-drawn')
    expect(at('const label = () => { return "Ctrl+K" }', 'Ctrl+')).toBe('outside')
    expect(at('const a = <button onClick={() => { say("Ctrl+K") }}>Go</button>', 'Ctrl+')).toBe('outside')
    expect(at('const a = <button onClick={() => say("Ctrl+K")}>Go</button>', 'Ctrl+')).toBe('outside')
  })
})
