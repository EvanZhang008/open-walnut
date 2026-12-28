/**
 * His Threads are folded groups, not a row of chips (2026-11-21, the user: "the default is the view
 * you need: Needs you first, then Done, and the rest auto collapsed"; "why so many tabs"). A filter
 * row whose default was All (commit 9f73d8e161) drew every group's cards at once.
 *
 * Fails when:
 *  - a new group of src/core/org/thread-groups.ts has no place: every group is either open
 *    (FOR_HIM_GROUPS: Needs you, Done) or folded (FOLDED_GROUPS), in the view's order;
 *  - the web view draws its groups in another order, brings back a filter row, or (with
 *    threads_fold_by_state off) keeps an opened fold through utils/view-memory.ts (an opened fold is
 *    plain state, folded again next time). With the switch on every group folds and his choice is
 *    kept per node (2026-12-06: tests/web/thread-group-folds.test.ts);
 *  - a fold head is not the shared DisclosureButton, or a folded group's head no longer sticks to
 *    the pane's bottom (three reviews on his data: under the Done cards the folds were out of sight);
 *  - the phone keeps its folds in @AppStorage, misses a fold for a folded group, or brings back its
 *    row of jump chips over the list.
 * The browser flow is tests/e2e/browser/thread-groups-folds.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FOLDED_GROUPS, FOR_HIM_GROUPS, THREAD_GROUPS } from '../../src/core/org/thread-groups.js'
import { blankComments, quotedStrings } from '../helpers/source-literals.js'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const BY_STATE = 'web/src/components/org/OrgThreadsByState.tsx'
const THREADS = 'web/src/components/org/OrgThreads.tsx'
const IOS_VIEW = 'ios-native/Walnut/Views/Org/OrgThreadsView.swift'
const IOS_MODEL = 'ios-native/Walnut/Views/Org/OrgThreadModel.swift'
const IOS_FOCUS = 'ios-native/Walnut/Views/Org/OrgThreadFocus.swift'
const IOS_FIRST_DRAW = 'ios-native/Walnut/Views/Org/OrgThreadsFirstDraw.swift'

describe('every Threads group has its place: open or folded', () => {
  it('each group is open (Needs you, Done) or folded, once, in the view\'s order', () => {
    expect([...FOR_HIM_GROUPS]).toEqual(['needs', 'read'])
    for (const g of THREAD_GROUPS) {
      const places = [FOR_HIM_GROUPS.includes(g), FOLDED_GROUPS.includes(g)].filter(Boolean).length
      expect(places, `${g}: open or folded, exactly one`).toBe(1)
    }
    expect([...FOR_HIM_GROUPS, ...FOLDED_GROUPS]).toEqual([...THREAD_GROUPS])
  })

  it('the web draws the open groups, then the folded ones, with no filter row', () => {
    const view = read(BY_STATE)
    // Pending triage between them (2026-12-03, the user: "should be after the need before inprogress").
    expect(view).toMatch(/\{FOR_HIM_GROUPS\.map\(\(g\) => section\(g\)\)\}\s*\{triage\}\s*\{FOLDED_GROUPS\.map\(\(g\) => section\(g\)\)\}/)
    // Each fold head is the shared Disclosure (ThreadGroupHead.tsx), in the list after Done: it scrolls
    // with the list and is never pinned to the pane (2026-11-23, the user: "只有我当 scroll 到下面的时候，它才会显示").
    expect(view).toContain('<ThreadGroupHead open={open}')
    expect(read('web/src/components/org/ThreadGroupHead.tsx')).toContain('<DisclosureButton block={!light} expanded={open}')
    expect(view).not.toContain('--org-thread-fold-from-end')
    expect(read('web/src/styles/org-threads.css')).not.toMatch(/\.org-thread-group[^{]*\{[^}]*position:\s*(sticky|fixed)/)
    expect(fs.existsSync(path.join(root, 'web/src/components/org/ThreadsFilterBar.tsx'))).toBe(false)
    for (const f of [BY_STATE, THREADS]) {
      const src = read(f)
      for (const gone of ['ThreadsFilterBar', 'org-threads-chip', "'threads.filter'", 'isThreadFilter', 'ThreadFilter']) {
        expect(src, `${f}: ${gone}`).not.toContain(gone)
      }
    }
  })

  it('with the switch off an opened group fold is never kept: its one kept memory is read only with the switch on', () => {
    expect(read(BY_STATE)).not.toMatch(/usePageView|useView\b/)
    expect(read(THREADS)).not.toMatch(/usePageView|useView\b/)
    // The list's folds live in one hook: the flat lists' page-wide toggles, and the groups' memory
    // that only the switch reads (groupMemory), every other group fold plain state of the visit.
    const folds = read('web/src/components/org/useThreadListFolds.ts')
    expect(folds).toContain("const groupMemory = foldMemory ?? (foldsOn ? ownMemory : undefined);")
    expect(folds).toContain("if (foldsOn && groupMemory) return new Set(THREAD_GROUPS.filter((g) => (light && FOR_HIM_GROUPS.includes(g)) || visitFolds.has(g) || foldShown(groupMemory, g)));")
    // Every kept choice of the list is one of these: a new one (a second memory for a group's fold,
    // a kept filter) fails here until it is named. The groups' memory is the one key with "Folds".
    const kept = quotedStrings(blankComments(folds), /^threads\./).sort()
    expect(kept).toEqual(['threads.groupFolds', 'threads.showClosed', 'threads.showDone', 'threads.showInProgress', 'threads.showSnoozed', 'threads.showTriage'])
    for (const f of [BY_STATE, THREADS, 'web/src/components/org/OrgThreadsFlat.tsx', 'web/src/components/org/ThreadGroupHead.tsx', 'web/src/components/org/ThreadTriageGroup.tsx']) {
      expect(read(f), `${f} keeps no view choice of its own`).not.toMatch(/usePageView|useView\b/)
    }
  })

  it('the phone folds each folded group in view state, never @AppStorage, with no jump bar', () => {
    const ios = read(IOS_VIEW)
    expect(ios).not.toMatch(/@AppStorage\([^)]*[Ff]old/)
    // Kept by the page that hosts the list, for as long as he is on it (`OrgListVisit`).
    expect(ios).toMatch(/private var openFolds: Set<String> \{\s*get \{ stay\.folds \}/)
    // Its open groups, then one fold per folded group, in the server's order (Closed is `closed`
    // there, the group id `done`).
    const model = read(IOS_MODEL)
    expect(model).toMatch(/static let openGroups: \[Group\] = \[\.needs, \.read\]/)
    const foldId: Record<string, string> = { done: 'closed' }
    const folds = /enum Fold: String, CaseIterable, Equatable \{\s*case ([a-z, ]+)\n/.exec(read(IOS_FOCUS))
    expect(folds, 'OrgThreadRevealModel.Fold').not.toBeNull()
    // `finished` (a done thread's own Done, threads_done_group) folds on the phone too: it reads the
    // done kind off the thread (OrgThreadDoneKind.swift) and draws the fold only with the switch on.
    expect(folds![1].split(/,\s*/)).toEqual(FOLDED_GROUPS.map((g) => foldId[g] ?? g))
    // The stack walks the page's one group order, which holds both open groups and every fold.
    expect(ios).toContain('ForEach(OrgThreadGroupFolds.drawOrder(on: foldsOn), id: \\.self)')
    const order = /static func drawOrder\(on: Bool\) -> \[String\] \{([\s\S]*?)\n    \}/.exec(read(IOS_FIRST_DRAW))
    expect(order, 'OrgThreadGroupFolds.drawOrder').not.toBeNull()
    expect(order![1]).toContain('OrgThreadRevealModel.Fold.allCases.map(\\.rawValue)')
    expect(order![1]).toMatch(/on \? \[needs, read, watching\] \+ folds \+ \[triage\]/)
    // No row of jump chips over the list either (the web's filter row's twin).
    for (const gone of ['org.threads.jumps', 'org.threads.jump.', 'jumpBar']) expect(ios, gone).not.toContain(gone)
  })
})
