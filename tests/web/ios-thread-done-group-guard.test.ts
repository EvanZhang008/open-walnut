/**
 * The phone's Threads groups read the web's words (2026-12-04, a parity report: the phone had no
 * Done-group tag, no folded Done group for threads their agent marked done, and no "Acknowledge
 * all · N"). The rules are ported to Swift (ios-native/Walnut/Views/Org/OrgThreadModel.swift,
 * OrgThreadDoneKind.swift, OrgThreadEntries.swift), so the words and switches are compared here,
 * read from the sources, where a land runs it.
 *
 * Fails when:
 *  - a group of src/core/org/thread-groups.ts (THREAD_GROUPS, THREAD_GROUP_LABELS) is missing on
 *    the phone, in another order, or reads another word there;
 *  - a word of a thread's status (STATUS5_WORDS, the phone's one table OrgStatusWords.swift, and its UI test), the phone
 *    draws a second group for him beside Needs you, or the two experiment ids of the finished kind, the Done fold's kept-choice key
 *    or the "Acknowledge all · N" words drift between the web and the phone;
 *  - an experiment id the phone reads is no longer told on with Threads (src/core/experimental.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { effectiveExperimentalFlags } from '../../src/core/experimental.js'
import { THREAD_GROUPS, THREAD_GROUP_LABELS } from '../../src/core/org/thread-groups.js'
import { STATUS5_WORDS } from '../../src/core/org/thread-status5.js'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const MODEL = read('ios-native/Walnut/Views/Org/OrgThreadModel.swift')
const DONE_KIND = read('ios-native/Walnut/Views/Org/OrgThreadDoneKind.swift')
const KEYS = read('ios-native/Walnut/Views/Org/OrgKeysBelow.swift')
const STATUS_WORDS = read('ios-native/Walnut/Views/Org/OrgStatusWords.swift')
const ENTRIES = read('ios-native/Walnut/Views/Org/OrgThreadEntries.swift')

/** One `static let <name> = "<value>"` of a Swift source. */
function swiftString(src: string, name: string): string {
  const m = new RegExp(`static let ${name} = "([^"]*)"`).exec(src)
  expect(m, `static let ${name}`).not.toBeNull()
  return m![1]!
}

describe('the phone reads the web\'s Threads groups and words', () => {
  it('every group, in the server\'s order, with its word', () => {
    const cases = /enum Group: String, CaseIterable \{\s*case ([a-z, ]+)\n/.exec(MODEL)
    expect(cases, 'OrgThreadModel.Group').not.toBeNull()
    expect(cases![1]!.split(/,\s*/)).toEqual([...THREAD_GROUPS])
    const labels = Object.fromEntries([...MODEL.matchAll(/case \.([a-z]+): return (?:"([^"]+)"|OrgStatusWords\.([A-Za-z]+))/g)].map((m) => [m[1], m[2] ?? swiftString(STATUS_WORDS, m[3]!)]))
    // `read` stands under Needs you on both; with the two switches off the phone alone still draws it as a Done of its own.
    for (const g of THREAD_GROUPS) expect(labels[g], `the phone's word for ${g}`).toBe(g === 'read' ? 'Done' : THREAD_GROUP_LABELS[g])
  })

  it('a card holds Requests and their messages: no words on it name another kind of thing, an update', () => {
    const dir = 'ios-native/Walnut/Views/Org'
    const said = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.swift')).flatMap((f) =>
      read(`${dir}/${f}`).split('\n').filter((l) => !/^\s*\/\//.test(l))
        .flatMap((l) => [...l.matchAll(/"((?:[^"\\]|\\.)*\bupdates?\b(?:[^"\\]|\\.)*)"/gi)].map((m) => `${f}: ${m[1]}`)))
    // `update` alone is the server's word for a reply's kind, never drawn; the other says a write failed.
    expect(said.filter((x) => !/: update$/.test(x) && !x.endsWith("Couldn't update the thread. It is back as it was. Try again."))).toEqual([])
    expect(said.some((x) => x.endsWith(': update')), 'the search finds nothing at all').toBe(true)
  })

  it('one group for him, Needs you, whose cards say to read or to decide, by the web\'s switches', () => {
    // The user, 2026-12-23: whatever needs him, a read too, is Needs you; no card changes group for it.
    expect(MODEL).toContain('if s.oneForHim { return g == .needs ? open : [] }')
    expect(MODEL).toContain('Sections(oneForHim: doneKinds.groupShown)')
    // Every status the server serves reads the server's word: the phone's key names a line of its one table.
    const wordOf = Object.fromEntries([...KEYS.matchAll(/case ((?:\.[a-z]+(?:, )?)+): return OrgStatusWords\.([A-Za-z]+)/g)]
      .flatMap((m) => m[1]!.split(', ').map((s) => [s.slice(1), swiftString(STATUS_WORDS, m[2]!)])))
    expect(wordOf).toEqual(STATUS5_WORDS)
    expect(DONE_KIND).toContain('static let toReadLabel = OrgKeysBelow.Status.read.word')
    // The UI test's copy of the word (it cannot import the app) reads the same.
    const ui = /enum OrgWord \{[^}]*static let toRead = "([^"]*)"/.exec(read('ios-native/WalnutUITests/ThreadsDoneGroupUITests.swift'))
    expect(ui?.[1], 'ThreadsDoneGroupUITests OrgWord.toRead').toBe(STATUS5_WORDS.read)
    // The phone reads the two switches by id. A graduated one is told on with Threads, so the phone keeps its rule.
    const ids = { closeSettledID: 'threads_close_settled', doneGroupID: 'threads_done_group' }
    for (const [name, id] of Object.entries(ids)) {
      expect(swiftString(DONE_KIND, name)).toBe(id)
      expect(effectiveExperimentalFlags({ threads: true })[id], id).toBe(true)
    }
    // groupLabel: only Done changes its word, and only with both switches on (doneGroupShown).
    expect(MODEL).toMatch(/self == \.read && doneKinds\.groupShown \? OrgThreadDoneKind\.toReadLabel : label/)
    expect(DONE_KIND).toMatch(/var groupShown: Bool \{ counts && group \}/)
  })

  it('the Done fold keeps his tap under the web\'s own key', () => {
    // The list's folds live in one hook since 2026-12-06 (useThreadListFolds.ts). This key is the
    // Done fold with threads_fold_by_state off; with it on, each client keeps every group's fold per
    // node (the web in thread-group-folds.ts useFoldMemory).
    const key = /usePageView\('org', '(threads\.showDone)', false/.exec(read('web/src/components/org/useThreadListFolds.ts'))
    expect(key, 'the web keeps the Done fold').not.toBeNull()
    expect(DONE_KIND).toContain(`static let foldKey = ViewMemory.key("org", "${key![1]}")`)
  })

  it('"Acknowledge all · N" reads the same on both', () => {
    expect(read('web/src/components/org/OrgThreads.tsx')).toContain('`Acknowledge all \\u00b7 ${entries.length}`')
    expect(ENTRIES).toContain('count > 1 ? "Acknowledge all \\u{00B7} \\(count)" : "Acknowledge"')
  })
})
