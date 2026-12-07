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
 *  - FOR_INFO_LABEL, the two experiment ids of the finished kind, the Done fold's kept-choice key
 *    or the "Acknowledge all · N" words drift between the web and the phone;
 *  - an experiment id the phone reads is no longer in src/core/experimental.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { THREAD_GROUPS, THREAD_GROUP_LABELS, FOR_INFO_LABEL } from '../../src/core/org/thread-groups.js'

/** What the phone's string read before the group was renamed (remove with the phone's change). */
const PHONE_FORMER_WORD = 'To review'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const MODEL = read('ios-native/Walnut/Views/Org/OrgThreadModel.swift')
const DONE_KIND = read('ios-native/Walnut/Views/Org/OrgThreadDoneKind.swift')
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
    const labels = Object.fromEntries([...MODEL.matchAll(/case \.([a-z]+): return "([^"]+)"/g)].map((m) => [m[1], m[2]]))
    for (const g of THREAD_GROUPS) expect(labels[g], `the phone's word for ${g}`).toBe(THREAD_GROUP_LABELS[g])
  })

  it('Done reads For your information beside the finished kind\'s own Done, by the same switches', () => {
    // The phone's own string is changed in its own Swift change; until then it may still read the
    // word the group had before (PHONE_FORMER_WORD), and nothing else: a third word fails here.
    expect([FOR_INFO_LABEL, PHONE_FORMER_WORD]).toContain(swiftString(DONE_KIND, 'toReviewLabel'))
    // The web's reader of the two switches (done-kind-switch.ts) and the phone's read the same ids.
    const web = read('web/src/components/org/done-kind-switch.ts')
    const ids = { closeSettledID: 'threads_close_settled', doneGroupID: 'threads_done_group' }
    for (const [name, id] of Object.entries(ids)) {
      expect(swiftString(DONE_KIND, name)).toBe(id)
      expect(web).toContain(`experimentalOn('${id}')`)
      expect(read('src/core/experimental.ts')).toContain(`id: '${id}'`)
    }
    // groupLabel: only Done changes its word, and only with both switches on (doneGroupShown).
    expect(MODEL).toMatch(/self == \.read && doneKinds\.groupShown \? OrgThreadDoneKind\.toReviewLabel : label/)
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
