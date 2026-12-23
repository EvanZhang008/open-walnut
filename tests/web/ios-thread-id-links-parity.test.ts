/**
 * The phone's thread id links (ios-native ThreadMentionLink, ThreadLinkFacts, ThreadLinkOpener)
 * are the web's (src/lib/thread-id-shape.ts, web/src/utils/id-links.ts, thread-link-open.ts),
 * behind the same switch: the same id shape, every markdown pass that links a letter id links a
 * thread id after it, every tap handler that opens a letter link opens a thread link, and the tap
 * asks the server's holder route. A change on one side the other lacks fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental.js'
import { sourceLiterals } from '../helpers/source-literals.js'

const read = (p: string) => fs.readFileSync(p, 'utf8')
const LINK = 'ios-native/Walnut/Markdown/ThreadMentionLink.swift'

/** The value of a `const NAME = '...'` in TypeScript source, read with the shared literal walker. */
function constString(src: string, name: string): string {
  const at = src.indexOf(`const ${name} = `)
  expect(at, name).toBeGreaterThanOrEqual(0)
  const lit = sourceLiterals(src).find((l) => l.start > at && l.quote !== '/')
  expect(lit, name).toBeDefined()
  return lit!.value
}

/** The value of a `static let name = "..."` (or `#"..."#`) in Swift source. */
function swiftString(src: string, name: string): string {
  const m = new RegExp(`static let ${name} = (?:#"(.*?)"#|"((?:[^"\\\\]|\\\\.)*)")`, 'u').exec(src)
  expect(m, name).not.toBeNull()
  return m![1] ?? m![2]!.replace(/\\\\/gu, '\\')
}

describe('the phone links thread ids as the web does', () => {
  it('the same id shape and the same switch', () => {
    const swift = read(LINK)
    expect(swiftString(swift, 'bodyPattern')).toBe(constString(read('src/lib/thread-id-shape.ts'), 'THREAD_ID_BODY'))
    const id = swiftString(swift, 'experimentID')
    expect(EXPERIMENTAL_FEATURES.map((f) => f.id)).toContain(id)
    expect(id).toBe('thread_id_links')
  })

  /** Every Swift file under ios-native/Walnut, read once. */
  const swiftFiles = (() => {
    const out: Array<{ file: string; src: string }> = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = `${dir}/${e.name}`
        if (e.isDirectory()) walk(p)
        else if (e.name.endsWith('.swift')) out.push({ file: p, src: read(p) })
      }
    }
    walk('ios-native/Walnut')
    return out
  })()

  it('every markdown pass that links a letter id links a thread id right after it', () => {
    const passes = swiftFiles.filter((f) => /linkifyLetterIDs\(&/u.test(f.src))
    expect(passes.map((f) => f.file).sort()).toEqual(expect.arrayContaining([
      'ios-native/Walnut/Markdown/MarkdownParser.swift', 'ios-native/Walnut/Timeline/TimelineTextStyler.swift',
    ]))
    for (const { file, src } of passes) {
      const lines = src.split('\n')
      const letters = lines.flatMap((l, i) => (/linkifyLetterIDs\(&/u.test(l) && !/func /u.test(l) ? [i] : []))
      for (const i of letters) {
        const next = lines.slice(i + 1, i + 4).join('\n')
        expect(next, `${file}:${i + 1}`).toMatch(/linkifyThreadIDs\(&/u)
      }
    }
  })

  it('every tap handler that opens a letter link opens a thread link, through the one opener', () => {
    const handlers = swiftFiles.filter((f) => f.src.includes('LetterMentionLink.letterID(from:'))
    expect(handlers.length).toBeGreaterThanOrEqual(2)
    for (const { file, src } of handlers) {
      expect(src, file).toContain('ThreadMentionLink.threadID(from: url)')
      expect(src, file).toContain('ThreadLinkOpener.shared.open(threadID)')
    }
  })

  it('every render key that holds the task titles holds the thread link facts too', () => {
    const parser = read('ios-native/Walnut/Markdown/MarkdownParser.swift')
    const keys = parser.split('\n').filter((l) => /let key = "\\\((?:TaskMentionResolver\.shared|resolver)\.version\)/u.test(l))
    expect(keys.length).toBeGreaterThanOrEqual(2)
    for (const k of keys) expect(k).toContain('ThreadLinkFacts.shared.version')
    // One property says it, and both the open page's memo and a layout made ahead compare it.
    const actor = read('ios-native/Walnut/Timeline/TimelineLayoutActor.swift')
    expect(actor).toMatch(/static var mentionsVersion: Int \{\s*TaskMentionResolver\.shared\.version[^\n]*ThreadLinkFacts\.shared\.version/u)
    expect(actor).toContain('let mentionsVersion = Self.mentionsVersion')
    expect(read('ios-native/Walnut/Timeline/TimelineWarmLayouts.swift')).toContain('TimelineLayoutActor.mentionsVersion')
    expect(read('ios-native/Walnut/Core/LocalDataReset.swift')).toContain('ThreadLinkFacts.shared.forgetMissing()')
  })

  it('the tap asks the server\'s holder route, and the switch reaches the phone\'s facts', () => {
    expect(read('src/web/routes/thread-holder-v1.ts')).toContain("'/threads/:id/holder'")
    expect(read('ios-native/Walnut/API/WalnutAPIOrg.swift')).toContain('"/threads/\\(escape(threadId))/holder"')
    expect(read('ios-native/Walnut/Stores/ServerClientSettings.swift')).toContain('ThreadLinkFacts.shared.setLinksOn(isOn(ThreadMentionLink.experimentID))')
  })
})
