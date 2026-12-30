/**
 * Script never takes the caret out of a box being typed in by clearing the page's selection.
 *
 * 2026-12-18, WebKit (the Mac app): the mic removed the page's selection when a recording ended
 * without words, with the caret in the composer. The caret of a focused text box is part of that
 * selection there: the composer stayed focused and took no more typing until it was clicked, and
 * the words typed next were lost. The same call was written in nine files.
 *
 * Held here:
 *   the one door (releasePageSelection) leaves the selection alone while the focus is in a place
 *   the person types in, and removes it everywhere else;
 *   the press-time clear (releaseSelectionAtPress) goes through it: a selection in the place being
 *   typed in stays when the press leaves the focus there, and goes in the press's frame when the
 *   press took the focus away;
 *   no other place in the page's sources clears the selection, and every place that sets it
 *   somewhere is listed with why it cannot take the caret out of a box being typed in
 *   (selection-change-scan.ts reads the sources: a new place fails until it goes through the door
 *   or, when it sets the selection somewhere, is listed).
 * What a place the person types in is: tests/web/focus-unless-typing.test.ts.
 * The engines themselves: tests/e2e/browser/mic-typing-caret.spec.ts, press-clears-selection.spec.ts
 * and their .webkit twins.
 */
import { describe, expect, it } from 'vitest'
import { isTypingPlace } from '../../web/src/utils/focus-unless-typing'
import { releasePageSelection, releaseSelectionAtPress } from '../../web/src/utils/selection-release'
import { RELEASE, RELEASE_MODULE, changeLabel, releaseCalls, selectionChangeMentions, selectionChanges, selectionChangesIn } from './selection-change-scan'

const element = (tagName: string, more: Record<string, unknown> = {}): Element => ({ tagName, ...more }) as unknown as Element
const selection = () => {
  const s = { removed: 0, removeAllRanges() { s.removed++ } }
  return s
}

describe('the one door: releasePageSelection', () => {
  const TYPING: Array<[string, Element]> = [
    ['a text box', element('TEXTAREA')],
    ['a one-line field', element('INPUT', { type: 'text' })],
    ['a field with no type', element('INPUT', { type: '' })],
    ['a search field', element('INPUT', { type: 'search' })],
    ['a number field', element('INPUT', { type: 'number' })],
    ['a date field', element('INPUT', { type: 'date' })],
    ['a field whose type is written in capitals', element('INPUT', { type: 'TEXT' })],
    ['an editable region', element('DIV', { isContentEditable: true })],
  ]
  it.each(TYPING)('leaves the selection alone while the focus is in %s', (_name, focused) => {
    const sel = selection()
    expect(isTypingPlace(focused)).toBe(true)
    expect(releasePageSelection(sel, focused)).toBe(false)
    expect(sel.removed).toBe(0)
  })

  const ELSEWHERE: Array<[string, Element | null]> = [
    ['nothing', null],
    ['the page itself', element('BODY')],
    ['a button', element('BUTTON')],
    ['a link', element('A')],
    ['a checkbox', element('INPUT', { type: 'checkbox' })],
    ['a slider', element('INPUT', { type: 'range' })],
    ['a file picker', element('INPUT', { type: 'file' })],
    ['a list to pick from', element('SELECT')],
    ['a region that is not editable', element('DIV', { isContentEditable: false })],
    ['a framed page', element('IFRAME')],
  ]
  it.each(ELSEWHERE)('removes the selection while the focus is on %s', (_name, focused) => {
    const sel = selection()
    expect(isTypingPlace(focused)).toBe(false)
    expect(releasePageSelection(sel, focused)).toBe(true)
    expect(sel.removed).toBe(1)
  })

  it('does nothing, and does not throw, with no selection to remove', () => {
    expect(releasePageSelection(null, element('BODY'))).toBe(false)
    expect(releasePageSelection(undefined, null)).toBe(false)
  })
})

describe('the press-time clear: releaseSelectionAtPress', () => {
  const WORDS = { nodeName: 'the words in the editor' } as unknown as Node
  const OTHER = { nodeName: 'other words' } as unknown as Node
  const EDITOR = element('DIV', { isContentEditable: true })
  const BODY = element('BODY')
  /** A selection of some words, the focus on `focus`, and the frame the press asks for kept to run by hand. */
  const press = (focus: Element | null) => {
    const sel = { removed: 0, removeAllRanges() { sel.removed++ }, isCollapsed: false, anchorNode: WORDS as Node | null, anchorOffset: 0, focusNode: WORDS as Node | null, focusOffset: 5 }
    const at = { focus }
    const frames: Array<() => void> = []
    releaseSelectionAtPress(sel, (run) => { frames.push(run) }, () => at.focus)
    return { sel, at, frames, frame: () => { for (const run of frames.splice(0)) run() } }
  }

  it('a selection outside a typing place goes at the press, with nothing left for the frame', () => {
    const p = press(BODY)
    expect(p.sel.removed).toBe(1)
    expect(p.frames).toEqual([])
  })

  it('a selection in the place being typed in stays at the press', () => {
    expect(press(EDITOR).sel.removed).toBe(0)
  })

  it('and stays in the press\'s frame when the press left the focus there (a format key)', () => {
    const p = press(EDITOR)
    p.frame()
    expect(p.sel.removed).toBe(0)
  })

  it('and goes in the press\'s frame when the press took the focus away', () => {
    const p = press(EDITOR)
    p.at.focus = BODY
    expect(p.sel.removed, 'not before the frame').toBe(0)
    p.frame()
    expect(p.sel.removed).toBe(1)
  })

  it('and stays when the press moved the focus to another typing place', () => {
    const p = press(EDITOR)
    p.at.focus = element('TEXTAREA')
    p.frame()
    expect(p.sel.removed).toBe(0)
  })

  it.each([
    ['began at other words', { anchorNode: OTHER }],
    ['began at another place in the same words', { anchorOffset: 2 }],
    ['ends at other words', { focusNode: OTHER }],
    ['ends at another place in the same words', { focusOffset: 9 }],
    ['is a caret now', { isCollapsed: true }],
  ])('a selection that %s by the frame is not the one the press found: it stays', (_name, now) => {
    const p = press(EDITOR)
    p.at.focus = BODY
    Object.assign(p.sel, now)
    p.frame()
    expect(p.sel.removed).toBe(0)
  })
})

/**
 * Every place that sets the selection somewhere, by the function it is written in, and why it
 * cannot take the caret out of a box the person is typing in. One line for each call the scan reads.
 */
const MOVES: Array<{ file: string; why: string; calls: string[] }> = [
  {
    file: 'web/src/utils/code-block-actions.ts',
    why: 'the person\'s own press on Copy where there is no clipboard, and their drag across a code block: the selection goes where they point',
    calls: ['selectCode: removeAllRanges', 'selectCode: addRange', 'move: setBaseAndExtent'],
  },
  {
    file: 'web/src/components/common/CollapsibleUrlEditor.tsx',
    why: 'the caret is placed inside this editor\'s own box, which is the box being typed in',
    calls: ['place: setPosition', 'place: setPosition', 'place: setPosition', 'setCaret: setPosition', 'onSelectionChange: removeAllRanges', 'onSelectionChange: addRange'],
  },
  {
    file: 'web/src/components/tasks/useInlineTitleEdit.ts',
    why: 'the caret is placed in the title the person just pressed to edit: that title is the box being typed in',
    calls: ['placeCaret: removeAllRanges', 'placeCaret: addRange', 'placeCaret: removeAllRanges', 'placeCaret: addRange', 'placeCaret: removeAllRanges', 'placeCaret: addRange'],
  },
  {
    file: 'web/src/components/hosts/HostCommands.tsx',
    why: 'the person\'s own press on a command chip where there is no clipboard: its text is selected for them to copy',
    calls: ['selectText: removeAllRanges', 'selectText: addRange'],
  },
  {
    file: 'web/src/components/board/board-runtime.frame.js',
    why: 'inside a board\'s framed page, at the person\'s own press that opens a link\'s menu: the selection they had before that press is put back',
    calls: ['(top level): removeAllRanges', '(top level): addRange'],
  },
  {
    file: 'web/src/components/chat/island-links.frame.js',
    why: 'inside an interactive block\'s framed page, at the person\'s own press that opens a link\'s menu: the selection they had before that press is put back',
    calls: ['putBack: removeAllRanges', 'putBack: addRange'],
  },
  {
    file: 'web/src/plugins/link-menu-selection.ts',
    why: 'at the person\'s own press that opens a link\'s menu: the selection they had before that press is put back',
    calls: ['settle: removeAllRanges', 'settle: addRange'],
  },
]

/** Script kept as text (for a framed page), by file: how many times it names a change of the selection, and why it is left as it is. */
const MENTIONS: Record<string, { times: number; why: string }> = {
  'src/web/preview-bridge-script.ts': {
    times: 3,
    why: 'inside a previewed page\'s own frame: the press that opens a link\'s menu puts the earlier selection back, and the page above asks it to drop a passage the person just asked about',
  },
}

describe('every place in the page that changes the selection', () => {
  const changes = selectionChanges()
  const labels = (how: string) => changes.filter((c) => c.how === how).map(changeLabel).sort()

  it('the selection is cleared in one place, the door', () => {
    expect(labels('clears'), `a call that leaves the page with no selection takes the caret out of a focused text box in WebKit: call ${RELEASE}() (${RELEASE_MODULE}), which leaves a box being typed in alone. A clear is never listed in MOVES`)
      .toEqual([`${RELEASE_MODULE} ${RELEASE}: removeAllRanges`])
  })

  it('no place keeps a selection method to call later, and none is written out inside a string', () => {
    expect(labels('named'), 'a selection method that is kept, bound or passed on cannot be read: call it where it is written').toEqual([])
    expect(labels('text'), 'script in a string that changes the selection: write it as code, or list the file in MENTIONS with why').toEqual([])
  })

  it('every place that sets the selection somewhere is listed with why it cannot take the caret out of a box being typed in', () => {
    const listed = MOVES.flatMap((m) => m.calls.map((call) => `${m.file} ${call}`)).sort()
    expect(labels('moves'), `a new place that sets the selection somewhere (a range put there, a caret placed): list it in MOVES with why it cannot run while the person types in another box. Only that kind is listed: code that removes the selection calls ${RELEASE}()`).toEqual(listed)
    for (const m of MOVES) expect(m.why.length, m.file).toBeGreaterThan(20)
  })

  it('script kept as text names a change of the selection only in the listed files', () => {
    const listed = Object.fromEntries(Object.entries(MENTIONS).map(([file, m]) => [file, m.times]))
    expect(selectionChangeMentions()).toEqual(listed)
  })

  it('the mic gives a kept passage back through the door, with no change of the selection of its own', () => {
    // The place the lost words came from: a take that ends without words (a refused microphone, one
    // that fails to start, no sound, an empty or a failed transcription) ends in this one release.
    const mic = 'web/src/components/common/MicButton.tsx'
    expect(changes.filter((c) => c.file === mic)).toEqual([])
    expect(releaseCalls()[mic]).toBe(1)
  })
})

describe('the scan reads every way a change of the selection is written', () => {
  const read = (source: string) => selectionChangesIn('web/src/sample.ts', source).map((c) => `${c.inside}: ${c.method} ${c.how}`)

  it.each([
    ['on the call itself', 'function f() { window.getSelection()?.removeAllRanges() }'],
    ['on a name given the selection', 'function f() { const sel = window.getSelection(); sel?.removeAllRanges() }'],
    ['with ! after it', 'function f() { document.getSelection()!.removeAllRanges() }'],
    ['in brackets', 'function f() { const sel = getSelection(); sel["removeAllRanges"]() }'],
    ['inside a condition', 'function f(on: boolean) { const sel = getSelection(); if (on) sel.removeAllRanges() }'],
    ['in an arrow with no braces, a range added on the next line', 'function f() { const sel = getSelection()!; const clear = () => sel.removeAllRanges(); sel.addRange(new Range()); return clear }'],
  ])('a clear %s', (_name, source) => {
    expect(read(source).filter((l) => l.includes('removeAllRanges'))).toEqual([expect.stringMatching(/removeAllRanges clears$/)])
  })

  it.each([
    ['removeRange', 'function f() { const sel = getSelection()!; sel.removeRange(sel.getRangeAt(0)) }', ['f: removeRange clears']],
    ['collapse(null)', 'function f() { getSelection()?.collapse(null) }', ['f: collapse clears']],
    ['collapse(undefined)', 'function f() { const sel = document.getSelection(); sel?.collapse(undefined) }', ['f: collapse clears']],
    ['setPosition(null)', 'function f(s: Selection) { s.setPosition(null) }', ['f: setPosition clears']],
    ['setPosition(null) in brackets, cast', 'function f(s: Selection) { s.setPosition((null as unknown) as Node) }', ['f: setPosition clears']],
  ])('%s leaves no selection: a clear, never a move', (_name, source, want) => {
    expect(read(source)).toEqual(want)
  })

  it('a clear followed by a call that only shares a name with a selection\'s is still a clear', () => {
    // A range collapsed, a class extended: nothing is put back on the page's selection.
    expect(read('function f(r: Range) { const sel = getSelection()!; sel.removeAllRanges(); r.collapse(true); done() }')).toEqual(['f: removeAllRanges clears'])
    expect(read('function f() { const sel = getSelection()!; sel.removeAllRanges(); const Kit = Base.extend({ name: "kit" }); return Kit }')).toEqual(['f: removeAllRanges clears'])
    expect(read('function f(editor: { setPosition(n: number): void }) { getSelection()?.empty(); editor.setPosition(0) }')).toEqual(['f: empty clears'])
    // A clear followed by another clear puts nothing back either.
    expect(read('function f() { const sel = getSelection()!; sel.removeAllRanges(); sel.collapse(null) }')).toEqual(['f: removeAllRanges clears', 'f: collapse clears'])
  })

  it('a clear with the page\'s selection set right after, by a shared name, is a move', () => {
    expect(read('function f(n: Node) { const sel = getSelection()!; sel.removeAllRanges(); sel.collapse(n, 0) }')).toEqual(['f: removeAllRanges moves', 'f: collapse moves'])
    expect(read('function f(a: Range, b: Range) { const sel = getSelection()!; sel.removeRange(a); sel.addRange(b) }')).toEqual(['f: removeRange moves', 'f: addRange moves'])
  })

  it('empty() on the page\'s selection is a clear; on anything else it is not read', () => {
    expect(read('function f() { getSelection()?.empty() }')).toEqual(['f: empty clears'])
    expect(read('function f(s: Selection) { s.empty() }')).toEqual(['f: empty clears'])
    expect(read('function f(editor: { state: { selection: { empty: boolean } } }) { return editor.state.selection.empty }')).toEqual([])
    expect(read('function f(list: { empty(): void }) { list.empty() }')).toEqual([])
  })

  it('a clear with its new range right after is a move, and one with the range three statements on is a clear', () => {
    expect(read('function f(r: Range) { const sel = getSelection()!; sel.removeAllRanges(); sel.addRange(r) }')).toEqual(['f: removeAllRanges moves', 'f: addRange moves'])
    expect(read('function f(r: Range) { const sel = getSelection()!; sel.removeAllRanges(); for (const x of [r]) sel.addRange(x) }')).toEqual(['f: removeAllRanges moves', 'f: addRange moves'])
    expect(read('function f(r: Range) { const sel = getSelection()!; sel.removeAllRanges(); a(); b(); sel.addRange(r) }')).toEqual(['f: removeAllRanges clears', 'f: addRange moves'])
  })

  it('the selection set somewhere is a move, by the methods only a selection has and by the shared names on the page\'s selection', () => {
    expect(read('function f(n: Node) { getSelection()?.setBaseAndExtent(n, 0, n, 1) }')).toEqual(['f: setBaseAndExtent moves'])
    expect(read('function f(n: Node) { const s = document.getSelection(); s?.selectAllChildren(n); s?.collapseToEnd() }')).toEqual(['f: selectAllChildren moves', 'f: collapseToEnd moves'])
    expect(read('function f(n: Node) { const s = document.getSelection(); s?.collapse(n, 0); s?.extend(n, 1); s?.setPosition(n, 0) }')).toEqual(['f: collapse moves', 'f: extend moves', 'f: setPosition moves'])
    expect(read('function f(r: Range) { r.collapse(true) }')).toEqual([])
    expect(read('const Kit = Base.extend({ name: "kit" })')).toEqual([])
  })

  it('a method that is kept and not called there is reported as named', () => {
    expect(read('function f() { const sel = getSelection()!; return sel.removeAllRanges.bind(sel) }')).toEqual(['f: removeAllRanges named'])
    expect(read('function f() { const { removeAllRanges } = getSelection()!; return removeAllRanges }')).toEqual(['f: removeAllRanges named'])
    expect(read('function f() { const { addRange: add } = getSelection()!; return add }')).toEqual(['f: addRange named'])
  })

  it('the names inside a string, a template or markup text are reported as text; in a type they are not', () => {
    expect(read('const script = "getSelection().removeAllRanges()"')).toEqual(['(top level): removeAllRanges text'])
    expect(read('const script = `var s = getSelection(); s.addRange(${"r"})`')).toEqual(['(top level): addRange text'])
    expect(read('const script = "getSelection().empty()"')).toEqual(['(top level): empty text'])
    expect(read('type Door = Pick<Selection, "removeAllRanges">')).toEqual([])
    expect(read('const words = "the selection is removed when the take ends"')).toEqual([])
  })
})
