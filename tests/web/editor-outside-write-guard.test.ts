/**
 * A write into the notes editor that no key or press of the person asked for reads the browser's caret first.
 *
 * The browser moves the caret at a press and tells the editor later; a write in between puts the old caret
 * back, and what is typed next lands there: in the first line after a press in the last one, when an agent
 * changed the open note (2026-12-27). `fromOutside` (web/src/components/notes/extensions/outside-write.ts)
 * reads the caret, then writes.
 *
 * Held here, from the sources under web/src (the TypeScript parser): every call that writes the document, the
 * selection, the decorations or the editable state of a ProseMirror editor stands inside `fromOutside(...)`,
 * or is counted in OWN_INPUT with why the person's own key or press made it. One more write in any file fails.
 * A callback put off inside `fromOutside(...)` runs later than the read, so it counts as outside of it.
 * Not seen: a write under a helper listed in OWN_INPUT that somebody calls from a timer or an answer, and a
 * write by another name (`const { commands } = editor`).
 */
import { describe, expect, it } from 'vitest'
import path from 'node:path'
import ts from 'typescript'
import { readSources } from './agent-guard-ast'

const WEB_SRC = path.resolve(import.meta.dirname, '../../web/src')
/** Calls on a view that write, and the editor's own names for the same. */
const WRITES = new Set(['dispatch', 'updateState', 'setProps', 'setEditable', 'registerPlugin', 'unregisterPlugin', 'chain'])

/** What runs its callback after the call returned. */
const LATER = new Set(['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback', 'queueMicrotask', 'then', 'catch', 'finally', 'addEventListener', 'on'])

/** The writes of a file that stand outside `fromOutside(...)`, each with its line. */
function writesOf(text: string): string[] {
  // CodeMirror's views have a dispatch of their own, and read the caret their own way.
  if (/from '@codemirror\//.test(text)) return []
  if (!/\bfromOutside\(|\bdispatch\(|\bcommands\b|\bchain\(|\bupdateState\(|\bsetProps\(|\bsetEditable\(|\b(?:un)?registerPlugin\(|[vV]iew\.focus\(/.test(text)) return []
  const sf = ts.createSourceFile('x.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const out: string[] = []
  const add = (at: ts.Node, call: ts.Node) => out.push(`${sf.getLineAndCharacterOfPosition(at.getStart(sf)).line + 1}: ${call.getText(sf).split('\n')[0]!.slice(0, 100)}`)
  const visit = (n: ts.Node, read = false): void => {
    if (ts.isAwaitExpression(n) && read) out.push(`${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: await inside fromOutside()`)
    if (ts.isCallExpression(n)) {
      const f = n.expression
      if (ts.isIdentifier(f) && f.text === 'fromOutside') { ts.forEachChild(n, (c) => visit(c, true)); return }
      // What is put off runs after the caret was read, whatever it stands in.
      const name = ts.isIdentifier(f) ? f.text : ts.isPropertyAccessExpression(f) ? f.name.text : ''
      if (LATER.has(name)) { visit(f, read); n.arguments.forEach((a) => visit(a, false)); return }
      // A hook's own helper that is handed the transaction (useEditorDictation), or a ProseMirror command.
      if (ts.isIdentifier(f) && f.text === 'dispatch' && n.arguments[0]?.getText(sf) === 'tr' && !read) add(f, n)
      if (ts.isPropertyAccessExpression(f)) {
        const on = f.expression
        const command = ts.isPropertyAccessExpression(on) && on.name.text === 'commands'
        const asked = on.getText(sf).endsWith('.can()') // asks whether it could, and writes nothing
        // A view's focus() writes the selection the editor knows into the page.
        const focus = f.name.text === 'focus' && /(^|\.|_)view$/.test(on.getText(sf))
        if (!read && (command || focus || (WRITES.has(f.name.text) && !asked))) add(f.name, n)
      }
    }
    ts.forEachChild(n, (c) => visit(c, read))
  }
  visit(sf)
  return out
}

interface Own { writes: number; why: string }
const OWN_INPUT: Record<string, Own> = {
  'components/common/FileMarkdownEditor.tsx': { writes: 2, why: 'the caret given to an editor the person just opened or pressed Edit in' },
  'components/notes/NotesBubbleMenu.tsx': { writes: 7, why: 'a press on the bubble over the selection, or Escape in it' },
  'components/notes/NotesEditor.tsx': { writes: 8, why: 'a paste, Tab, an arrow key, a pick from the [[ or # list, the Edit press; and the first caret of an editor that has none, which waits while the focus is in it (focus-when-laid-out)' },
  'components/notes/NotesFormatToolbar.tsx': { writes: 9, why: 'a press on the toolbar' },
  'components/notes/block-transforms.ts': { writes: 1, why: 'a pick from the slash menu or a press on the bubble' },
  'components/notes/extensions/focus-at-once.ts': { writes: 1, why: "the editor's own focus command: whoever calls it is counted where it calls" },
  'components/notes/extensions/callout-node.ts': { writes: 2, why: 'a press on the fold, or Delete at the end of a folded title' },
  'components/notes/extensions/image-clipboard.ts': { writes: 1, why: 'a paste' },
  'components/notes/extensions/image-keys.ts': { writes: 2, why: 'an arrow key or a deletion beside a picture' },
  'components/notes/extensions/list-indent.ts': { writes: 5, why: 'Tab, Shift+Tab, or the toolbar\'s indent' },
  'components/notes/extensions/math-render.ts': { writes: 4, why: 'an arrow key past a formula, a press on one, and the focus, blur, press or key that shows or hides the source under the caret' },
  'components/notes/image-zoom.ts': { writes: 4, why: 'a press on a picture, and the one that closes it' },
  'components/notes/link-prompt.ts': { writes: 2, why: 'Apply in the link dialog: the dialog has the keyboard, so the page\'s caret is not the note\'s, and the editor\'s own selection is the one the link is for' },
  'components/notes/slash-commands/SlashCommandPortal.tsx': { writes: 3, why: 'a pick from the slash menu, or Escape in it' },
  'components/notes/wiki-link/WikiLinkClickExtension.ts': { writes: 1, why: 'a press on a link' },
  'hooks/useEditorDictation.ts': { writes: 1, why: 'the one place its writes go through, called inside fromOutside() (each such call is counted too)' },
}
/** Objects of their own with a `dispatch`, no editor in either. */
const NO_EDITOR = new Set(['api/client.ts', 'voice/voice-answer.ts'])

describe('a write into the notes editor from outside reads the caret first', () => {
  it('sees a write that does not, whatever its form, and not one that does', () => {
    const bad = [
      'view.dispatch(tr)', 'editor.view.dispatch(tr)', 'editor.commands.setContent(md, { emitUpdate: false })',
      'editor.commands.setTextSelection(3)', 'editor!.chain().focus().insertContent("x").run()', 'editor.setEditable(false)',
      'view.updateState(state)', 'dispatch(tr, meta, false)', 'view.setProps({})', 'editor.registerPlugin(p)',
      'fromOutside(editor.view, () => {}); editor.commands.focus()', 'editor.view.focus()',
      'fromOutside(editor.view, () => { requestAnimationFrame(() => editor.view.focus()) })', 'fromOutside(view, () => { void load().then(() => view.dispatch(tr)) })',
      'fromOutside(view, async () => { await load() })',
    ]
    for (const line of bad) expect(writesOf(`export function late() { ${line} }`), line).toHaveLength(1)
    for (const line of ['fromOutside(editor.view, () => editor.commands.setContent(md))', 'fromOutside(view, () => { if (a) view.dispatch(tr) })', 'editor.can().chain().undo().run()', 'requestAnimationFrame(() => fromOutside(editor.view, () => editor.view.focus()))', 'input.focus()', 'dispatch({ type: "x" })']) {
      expect(writesOf(`export function late() { ${line} }`), line).toEqual([])
    }
  })

  it('every other write is the person\'s own key or press', () => {
    const found: Record<string, string[]> = {}
    for (const [file, text] of Object.entries(readSources(WEB_SRC))) {
      const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
      const writes = NO_EDITOR.has(rel) ? [] : writesOf(text)
      if (writes.length) found[rel] = writes
    }
    const wrong: string[] = []
    for (const file of new Set([...Object.keys(found), ...Object.keys(OWN_INPUT)])) {
      const [now, held] = [found[file] ?? [], OWN_INPUT[file]?.writes ?? 0]
      if (now.length !== held) wrong.push(`web/src/${file}: ${now.length} writes, ${held} listed\n  ${now.join('\n  ')}`)
    }
    expect(wrong, 'A write that no key or press made (another writer, an answer, a timer) goes through fromOutside() of components/notes/extensions/outside-write.ts, or the caret jumps back and the next word lands there. One the person\'s own input made is counted in OWN_INPUT, with why.').toEqual([])
  })

  it('another version of the document goes in by replaceDocument alone, for setContent is one more thing Ctrl+Z takes back', () => {
    // The raw view's own text, as the person goes back to the rendered one, is an edit of theirs.
    const own = new Set(['components/notes/MarkdownEditorPanel.tsx'])
    const found = Object.entries(readSources(WEB_SRC)).filter(([, text]) => /\.setContent\(/.test(text))
      .map(([file]) => path.relative(WEB_SRC, file).split(path.sep).join('/')).filter((rel) => !own.has(rel))
    expect(found, 'Use replaceDocument or showInEditor of components/notes/editor-merge.ts: it writes only what differs, keeps a space just typed, and stays out of the undo history.').toEqual([])
  })
})
