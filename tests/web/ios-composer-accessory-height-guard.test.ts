/**
 * What sits above the phone's composer (its `topAccessory`: the queued and the saved messages)
 * keeps its own height: it never fills the room above the box. 2026-12-04: the saved strip took
 * `holdsNavigation`, whose sheet layout fills all the space it is given, so the strip grew to the
 * whole page above the composer and its row floated mid-page, far from the box the approved stack
 * design puts it on. The UI test `SavedMessagesUITests.assertSitsOnComposer` measures it; this
 * guard catches the class in the source, for every view drawn there.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const APP = path.join(ROOT, 'ios-native/Walnut')
const read = (rel: string) => fs.readFileSync(path.join(APP, rel), 'utf8')

/** The body of `struct <name>` (or of `private var <name>`), braces matched. */
function blockOf(src: string, re: RegExp): string {
  const m = re.exec(src)
  if (!m) return ''
  const open = src.indexOf('{', m.index)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

function swiftFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? swiftFiles(p) : e.name.endsWith('.swift') ? [p] : []
  })
}

// The views drawn as the composer's top accessory, by the file that defines each.
const INLINE: Record<string, string> = {
  SessionQueueStrip: 'Views/Sessions/SessionQueueViews.swift',
  QueueUndoLine: 'Views/Sessions/SessionQueueViews.swift',
  SavedMessagesStrip: 'Views/Sessions/SavedMessagesStrip.swift',
  TaskTransferStrip: 'Views/Sessions/TaskTransferStrip.swift',
  ChatSavedHost: 'Views/Chat/ChatSavedMessages.swift',
}

describe('the views above the phone composer keep their own height', () => {
  it('every place that gives the composer a top accessory is known, and draws only listed views', () => {
    const uses = swiftFiles(APP).flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/(?<!var )topAccessory:\s*([^,\n]+)/g)]
      .map((m) => `${path.relative(APP, f)} ${m[1].trim()}`))
    expect(uses.sort()).toEqual([
      'Views/Chat/ComposerView.swift savedAccessory',
      'Views/Sessions/SessionConversationView.swift AnyView(accessoryStack)',
    ])
    const drawn = [
      blockOf(read('Views/Sessions/SessionConversationView.swift'), /private var accessoryStack\b/),
      blockOf(read('Views/Sessions/SessionConversationView.swift'), /private var queueStrip\b/),
      blockOf(read('Views/Chat/ComposerView.swift'), /private var savedAccessory\b/),
    ].join('\n')
    const views = new Set([...drawn.matchAll(/\b([A-Z]\w+)\(/g)].map((m) => m[1]).filter((n) => !['AnyView', 'VStack', 'Task'].includes(n)))
    for (const v of views) expect(Object.keys(INLINE), `${v} is drawn above the composer: list it here`).toContain(v)
  })

  it('none of them fills the space it is given', () => {
    for (const [name, file] of Object.entries(INLINE)) {
      const body = blockOf(read(file), new RegExp(`struct ${name}\\b[^{]*`))
      expect(body, `${name} is not in ${file}`).not.toBe('')
      expect(body, `${name} fills the room above the composer (maxHeight: .infinity)`).not.toMatch(/maxHeight:\s*\.infinity/)
      for (const m of body.matchAll(/\.holdsNavigation\(([^\n]*)/g)) {
        expect(m[1], `${name}: holdsNavigation fills the space it is given unless it is told fillsSpace: false`).toMatch(/fillsSpace:\s*false/)
      }
    }
  })
})
