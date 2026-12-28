/**
 * The [[ list, the slash menu and the # tags: the page is told of what the plugin found once, not at every
 * update of the editor. A draw of the page is an update of the editor, so telling it of the same find again
 * is a page that draws without end while a list is open (web/src/components/notes/extensions/tell-on-change.ts).
 */
import { describe, expect, it } from 'vitest'
import { Schema } from '../../web/node_modules/@tiptap/pm/dist/model/index.js'
import { EditorState, TextSelection, type Plugin, type Transaction } from '../../web/node_modules/@tiptap/pm/dist/state/index.js'
import { WikiLinkExtension } from '../../web/src/components/notes/wiki-link/WikiLinkExtension'
import { SlashCommandExtension } from '../../web/src/components/notes/slash-commands/SlashCommandExtension'
import { TagTrigger } from '../../web/src/components/notes/extensions/tag-trigger'
import { closedHere } from '../../web/src/components/notes/extensions/tell-on-change'

const schema = new Schema({ nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} } })
const docOf = (lines: string[]) => schema.node('doc', null, lines.map((text) => schema.node('paragraph', null, text ? [schema.text(text)] : [])))
/** A line with the caret at its end. */
const line = (text: string) => {
  const doc = schema.node('doc', null, [schema.node('paragraph', null, text ? [schema.text(text)] : [])])
  return { state: EditorState.create({ schema, doc, selection: TextSelection.atEnd(doc) }) }
}
type Told = { phase: string; query?: string; range?: { from: number; to: number } }
type Made = { config: { addProseMirrorPlugins: () => { spec: { view: () => { update: (view: unknown) => void } } }[] } }

describe('what a trigger found is told once', () => {
  for (const [what, extension, open, more] of [
    ['the [[ list', WikiLinkExtension, 'See [[Ro', 's'],
    ['the slash menu', SlashCommandExtension, '/h', '1'],
    ['the # tags', TagTrigger, 'See #ga', 'r'],
  ] as const) {
    it(`${what}: again only when the words, the place or the list itself changed`, () => {
      const told: Told[] = []
      const { update } = (extension as unknown as Made).config.addProseMirrorPlugins.call({ options: { onStateChange: (s: Told) => told.push(s) } } as never)[0]!.spec.view()
      const phases = () => told.map((s) => s.phase === 'closed' ? 'closed' : s.query)
      update(line(''))
      expect(told, 'nothing is open').toEqual([])
      for (let i = 0; i < 5; i++) update(line(open))
      expect(told).toHaveLength(1)
      update(line(open + more))
      expect(told).toHaveLength(2)
      expect(told[1]!.query).toBe(`${told[0]!.query}${more}`)
      for (let i = 0; i < 2; i++) update(line(`${open} `.replace('[[Ro ', 'no ')))
      expect(phases()).toEqual([told[0]!.query, told[1]!.query, 'closed'])
      update(line(open))
      expect(told, 'the same words again').toHaveLength(4)
      update(line(`More: ${open}`.replace('More: /', 'M /')))
      expect(told, 'the same words in another place').toHaveLength(5)
    })
  }
})

/** An editor of the plugin alone: what the page was told last, after each change. */
function editorWith(extension: unknown, lines: string[]) {
  const told: Told[] = []
  const plugin = (extension as Made).config.addProseMirrorPlugins.call({ options: { onStateChange: (s: Told) => told.push(s) } } as never)[0]! as unknown as Plugin
  let state = EditorState.create({ schema, doc: docOf(lines), plugins: [plugin] })
  const { update } = (plugin.spec.view as unknown as () => { update: (view: unknown) => void })()
  const dispatch = (tr: Transaction) => { state = state.apply(tr); update({ state }) }
  const caret = (line: number, offset?: number) => {
    let at = 1
    for (let i = 0; i < line; i++) at += state.doc.child(i).nodeSize
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, at + (offset ?? state.doc.child(line).content.size))))
  }
  return {
    caret,
    type: (text: string) => { for (const letter of text) dispatch(state.tr.insertText(letter)) },
    backspace: (n: number) => { for (let i = 0; i < n; i++) dispatch(state.tr.delete(state.selection.from - 1, state.selection.from)) },
    /** Another writer's change, step by step where it differs. */
    insertAbove: (text: string) => dispatch(state.tr.insert(0, schema.node('paragraph', null, [schema.text(text)]))),
    /** Another writer's change as the page shows it: a new document, and then the caret put back. */
    putDocument: (next: string[], line: number, offset?: number) => {
      dispatch(state.tr.replaceWith(0, state.doc.content.size, docOf(next).content))
      caret(line, offset)
    },
    escape: () => closedHere({ view: { get state() { return state }, dispatch }, get state() { return state } } as never, plugin.spec.key as never),
    open: () => told.length > 0 && told.at(-1)!.phase !== 'closed',
  }
}

describe('a list he closed stays closed at that place until he types there again', () => {
  for (const [what, extension, words] of [
    ['the [[ list', WikiLinkExtension, '[[Ro'],
    ['the slash menu', SlashCommandExtension, '/he'],
    ['the # tags', TagTrigger, '#ga'],
  ] as const) {
    const opened = () => {
      const editor = editorWith(extension, ['Above', '', 'Below'])
      editor.caret(1)
      editor.type(words)
      expect(editor.open(), 'opened by typing').toBe(true)
      editor.escape()
      expect(editor.open(), 'closed').toBe(false)
      return editor
    }
    it(`${what}: through another writer's changes, and the caret going away and back`, () => {
      const editor = opened()
      editor.insertAbove('Someone else')
      expect(editor.open(), 'a line came above').toBe(false)
      editor.putDocument(['New', 'Someone else', 'Above', words, 'Below, longer'], 3)
      expect(editor.open(), 'another document of the same words here').toBe(false)
      editor.caret(0)
      editor.caret(3)
      expect(editor.open(), 'the caret away and back').toBe(false)
      editor.caret(3, words.length - 1)
      editor.caret(3)
      expect(editor.open(), 'the caret within the words').toBe(false)
      editor.backspace(1)
      expect(editor.open(), 'a letter taken back').toBe(false)
      editor.type('a')
      expect(editor.open(), 'a letter typed').toBe(true)
    })
    it(`${what}: and opens at once in another place, or typed anew in the same one`, () => {
      const editor = opened()
      editor.caret(2)
      editor.type(` ${words}`)
      expect(editor.open(), 'in another line').toBe(true)
      editor.caret(1)
      expect(editor.open(), 'back at the one he closed').toBe(false)
      editor.backspace(words.length)
      editor.type(words)
      expect(editor.open(), 'typed anew').toBe(true)
    })
  }
})
