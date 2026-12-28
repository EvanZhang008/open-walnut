/**
 * Guard, the class "a phone line says a message still waits by a reading of its own" (2026-12-10, the
 * web's 2189afde1a; reported 2026-12-08, paraphrased: a box said "Still working" though the work had
 * come back). The server judges it once on the whole thread and sends `result_since`
 * (src/core/org/still-waits.ts); the web's readers are listed in
 * tests/core/org/still-waits-readers-guard.test.ts. On the phone, read from the Swift source:
 *
 *  1. Every file of the thread card that writes "No answer yet", "Still working" or "Still waiting" in
 *     code is listed here with the reader that decides it; a new one fails until it is listed.
 *  2. Each listed reader asks the told reading (OrgThreadEntries.toldWaits, the mark), never only the
 *     record: the box's time line by `b.waits`, set from toldWaits in `OrgThreadBoxes.of`; the holding
 *     row's footer by `waits:` from toldWaits.
 *  3. toldWaits is the mark over the record (`result_since != true && waitsForAnswer`), and the mark
 *     is decoded as sent.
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

/** The files that say a message still waits, and the reader that decides it. */
const TELLS: Record<string, string> = {
  [`${ORG}/OrgThreadBoxes.swift`]: 'a box\'s time line (foot), by Box.waits',
  [`${ORG}/OrgThreadEntryViews.swift`]: 'the holding row of a card without boxes (OrgThreadHoldingRow.footer)',
  [`${ORG}/OrgThreadBoxViews.swift`]: 'reads the foot OrgThreadBoxes.foot wrote (its "No answer yet" look), never a reading of its own',
}

/** Files that use the same words for another thing, never a thread's message. */
const OTHER: Record<string, string> = {
  'ios-native/Walnut/TalkShared/VoiceActivityAttributes.swift': 'voice mode listens while the session runs a step (VoiceWorks.line), no thread',
  'ios-native/Walnut/Views/Inbox/EmailItemCard.swift': 'a mail action\'s status poll ("Still working. Check status."), no thread',
}

describe('the phone says a message still waits only by the server\'s mark', () => {
  it('every file that says it is listed', () => {
    // The app, the widgets and every other target: a thread's waiting words anywhere are listed.
    const says = walk('ios-native').filter((f) => !/\/(WalnutTests|WalnutUITests)\//.test(f))
      .filter((f) => /"[^"\n]*(No answer yet|Still working|Still waiting)/.test(code(f)) || /\bnoAnswerWords\b/.test(code(f)))
      .sort()
    expect(says).toEqual([...Object.keys(TELLS), ...Object.keys(OTHER)].sort())
  })

  it('the box\'s time line reads Box.waits, set from the told reading', () => {
    const src = code(`${ORG}/OrgThreadBoxes.swift`)
    expect(src).toMatch(/let waits = !earlier && \(b\.kind == \.waiting \|\| b\.kind == \.holding\) && b\.waits/)
    expect(src).toMatch(/toldWaits: \{ ex in ex\.messages\.contains \{ OrgThreadEntries\.toldWaits\(t, \$0\) \} \}/)
    // Every plain box of his is built with the told reading, never the default alone.
    const built = src.match(/plainBox\([^)]*\)/g) ?? []
    expect(built.length).toBeGreaterThanOrEqual(3)
    for (const b of built) expect(b, b).toMatch(/waits:/)
  })

  it('the holding row\'s footer reads the told reading', () => {
    const src = code(`${ORG}/OrgThreadEntryViews.swift`)
    expect(src).toMatch(/let waits = exchange\.messages\.contains \{ OrgThreadEntries\.toldWaits\(thread, \$0\) \}/)
    expect(src).toMatch(/Self\.footer\(thread: thread, answer: a, waits: waits, taskOf: taskOf\)/)
    expect(src).toMatch(/guard waits else \{ return nil \}/)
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
