/**
 * Guard, the class "a line of the phone's thread card says whether a sentence of his is answered". A Request is a stretch of
 * chat: what shows is what he has not read, what waits for his choice, and what is worked on, each by the server's word. On
 * the phone, read from the Swift source:
 *
 *  1. No file writes "No reply yet", "No answer yet", "Still working" or "Still waiting" on a thread's message; a file that
 *     uses such words for another thing is listed here.
 *  2. Nothing there reads his words by a list of words.
 *  3. Which of his messages still wait, where an older server says no more, is its mark over the record
 *     (`result_since != true && waitsForAnswer`), and the mark is decoded as sent.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../..')
const ORG = 'ios-native/Walnut/Views/Org'
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
/** Swift with its comments blanked: a doc comment that names the words says nothing to him. */
const code = (rel: string) => read(rel).replace(/(^|\s)\/\/[^\n]*/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '')
/** Every Swift file under a folder, subfolders too. */
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) walk(rel, out)
    else if (e.name.endsWith('.swift')) out.push(rel)
  }
  return out
}

/** Files that use the same words for another thing, never a thread's message. */
const OTHER: Record<string, string> = {
  'ios-native/Walnut/Core/PeerMessagePresentation.swift': 'one task asked another and no reply came in time, no thread',
  'ios-native/Walnut/TalkShared/VoiceActivityAttributes.swift': 'voice mode listens while the session runs a step (VoiceWorks.line), no thread',
  'ios-native/Walnut/Views/Inbox/EmailItemCard.swift': 'a mail action\'s status poll ("Still working. Check status."), no thread',
}

describe('the phone never says whether a sentence of his is answered', () => {
  it('no file says it of a thread', () => {
    // The app, the widgets and every other target.
    const says = walk('ios-native').filter((f) => !/\/(WalnutTests|WalnutUITests)\//.test(f))
      .filter((f) => /"[^"\n]*(No reply yet|No answer yet|has not answered yet|Still working|Still waiting)/.test(code(f)))
      .sort()
    expect(says).toEqual(Object.keys(OTHER).sort())
  })

  it('his words are read by no list of words', () => {
    expect(walk('ios-native/Walnut').filter((f) => /PlainReaction/.test(code(f)))).toEqual([])
  })

  it('the boxes read the mark, never the record alone', () => {
    const src = code(`${ORG}/OrgThreadBoxes.swift`)
    expect(src).toMatch(/toldWaits: \{ ex in ex\.messages\.contains \{ OrgThreadEntries\.toldWaits\(t, \$0\) \} \}/)
    // Every plain box of his is built with the told reading, never the default alone.
    const built = src.match(/plainBox\([^)]*\)/g) ?? []
    expect(built.length).toBeGreaterThanOrEqual(3)
    for (const b of built) expect(b, b).toMatch(/waits:/)
  })

  it('a write\'s answer drawn in place of the list\'s thread keeps the last read\'s marks', () => {
    // Every place a write's returned thread replaces the read one (today: Undo) carries the marks.
    const src = code(`${ORG}/OrgThreadsStore.swift`)
    const replaced = src.match(/if let t = answer\??\.thread\b/g) ?? []
    expect(replaced.length).toBeGreaterThanOrEqual(1)
    expect((src.match(/drawn\.messages\[j\]\.result_since = true/g) ?? []).length).toBe(replaced.length)
  })

  it('toldWaits is the mark over the record, and the mark is decoded as sent', () => {
    expect(code(`${ORG}/OrgThreadOneThing.swift`)).toMatch(/static func toldWaits\([^)]*\) -> Bool \{\s*m\.result_since != true && waitsForAnswer\(t, m\)\s*\}/)
    expect(code('ios-native/Walnut/API/WalnutAPIThreads.swift')).toMatch(/var result_since: Bool\? = nil/)
  })
})
