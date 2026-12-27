/**
 * The [[ list, the slash menu and the # tags: the page is told of what the plugin found once, not at every
 * update of the editor. A draw of the page is an update of the editor, so telling it of the same find again
 * is a page that draws without end while a list is open (web/src/components/notes/extensions/tell-on-change.ts).
 */
import { describe, expect, it } from 'vitest'
import { Schema } from '../../web/node_modules/@tiptap/pm/dist/model/index.js'
import { EditorState, TextSelection } from '../../web/node_modules/@tiptap/pm/dist/state/index.js'
import { WikiLinkExtension } from '../../web/src/components/notes/wiki-link/WikiLinkExtension'
import { SlashCommandExtension } from '../../web/src/components/notes/slash-commands/SlashCommandExtension'
import { TagTrigger } from '../../web/src/components/notes/extensions/tag-trigger'

const schema = new Schema({ nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} } })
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
