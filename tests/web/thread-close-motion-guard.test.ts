/**
 * Guard: every surface that draws thread cards runs the one shared close motion (experiment
 * threads_close_motion: web/src/components/org/leave-motion.ts through useLeaveMotion), so a card
 * that leaves any list fades as a grey box and the cards below glide up the same way everywhere.
 *
 * The class, read from the source of the web (comments left out):
 *  - every file that draws a card as the lists do (`<ThreadItem`) calls `useLeaveMotion(` on the
 *    root it draws them in: the Threads lists (OrgThreads), the card above a chat (TopThread), a task
 *    row's card (ThreadAskCard); a new surface without it fails with its file;
 *  - the kinds of card (`<ThreadCard`, `<PoppedThreadCard`, `<MergedThreadRow`, `<ThreadFoldedItem`)
 *    are drawn only through ThreadItem and the cards themselves, so no surface draws one outside it;
 *  - each kind's row carries what the motion reads to find a card (CARD_ROWS: its test id and its
 *    thread's id on the same element), and every file that draws one is in CARD_KINDS, which says
 *    whether it plays the close (the popped card, PoppedThreadCard, plays it: see there);
 *  - a root that goes whole with its card (the chat's top, a task row's asks) hands its close to the
 *    box that stays (leave-handover.ts), and a surface's own keeper of its room waits for its copy;
 *  - the Threads lists run it before their scroll keeper (useThreadsHold), and his own actions
 *    (useLeaveCard: words, a patch that takes the card away, an answer) tell it the close is his.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental'

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p.split(path.sep).join('/'))
  }
  return out.sort()
}
/** The code of a file with its comments left out. */
const codeOf = (file: string) => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
const FILES = walk('web/src')
/**
 * Each kind of card, by the file that draws its row, and whether its close plays the motion. All four
 * play: they are drawn only inside a surface's root (the Threads lists; ThreadItem elsewhere), and the
 * run finds a card by its row (CARD_ROWS), whatever drew it.
 */
const CARD_KINDS: Record<string, { plays: boolean; why: string; leaves: boolean }> = {
  'web/src/components/org/OrgThreads.tsx': { plays: true, leaves: false, why: 'ThreadCard, the node\'s own card: its row is the list\'s, its leaves go through ThreadItem' },
  // The popped card (a thread of a task below, listed here while it waits on him): it leaves this
  // list as the node's own cards do (his answer, Acknowledge on what it carries, the task's close),
  // and nothing about it calls for another way out, so it plays the same close.
  'web/src/components/org/PoppedThreadCard.tsx': { plays: true, leaves: true, why: 'drawn only in OrgThreads\' root, its row carries CARD_ROWS, its answer and Acknowledge go through useLeaveCard' },
  'web/src/components/org/MergedThreadRow.tsx': { plays: true, leaves: false, why: 'a merged record drawn in the Threads lists: it leaves with the list\'s close' },
  'web/src/components/org/thread-fold.tsx': { plays: true, leaves: false, why: 'a folded card (ThreadFoldedItem), one line in the list: it leaves with the list\'s close' },
}
const drawing = (tag: string) => FILES.filter((f) => new RegExp(`<${tag}[\\s/>]`).test(codeOf(f)))

describe('every surface that draws thread cards runs the shared close motion', () => {
  it('finds the surfaces from the source', () => {
    expect(drawing('ThreadItem')).toEqual([
      'web/src/components/org/OrgThreads.tsx',
      'web/src/components/org/ThreadAskCard.tsx',
      'web/src/components/org/TopThread.tsx',
    ])
  })

  it('each one calls useLeaveMotion on its root', () => {
    const missing = drawing('ThreadItem').filter((f) => !/\buseLeaveMotion\(\s*\w+/.test(codeOf(f)))
    expect(missing, 'A surface that draws <ThreadItem> runs the close motion on its root: useLeaveMotion(rootRef, key) (web/src/components/org/useLeaveMotion.ts)').toEqual([])
  })

  it('the kinds of card are drawn only through ThreadItem and the cards themselves', () => {
    const owners = new Set(['web/src/components/org/OrgThreads.tsx', 'web/src/components/org/PoppedThreadCard.tsx', 'web/src/components/org/MergedThreadRow.tsx'])
    for (const tag of ['ThreadCard', 'PoppedThreadCard', 'MergedThreadRow', 'ThreadFoldedItem']) {
      const outside = drawing(tag).filter((f) => !owners.has(f))
      expect(outside, `<${tag}> drawn outside ThreadItem: draw <ThreadItem> instead, so the close motion and the leave path follow it`).toEqual([])
    }
  })

  it('each kind of card carries what the motion reads to find it, and the table says whether it plays', async () => {
    const { CARD_ROWS } = await import('../../web/src/components/org/leave-motion-parts')
    expect(CARD_ROWS).toBe('[data-testid="org-thread"][data-thread-id]')
    const row = /<li\b[^>]*data-testid="org-thread"[^>]*data-thread-id=\{/
    // Every file that draws a card's row, found from the source: a new kind of card fails here until
    // it is in CARD_KINDS with its call.
    expect(FILES.filter((f) => row.test(codeOf(f)))).toEqual(Object.keys(CARD_KINDS).sort())
    for (const [file, kind] of Object.entries(CARD_KINDS)) {
      expect(kind.plays, `${file}: ${kind.why}`).toBe(true)
      // Its controls that take it away go through the one leave path, which tells the motion it was his.
      if (kind.leaves) expect(codeOf(file), file).toMatch(/\buseLeaveCard\(/)
    }
  })

  it('a root that goes whole with its card hands its close to the box that stays', () => {
    const hook = codeOf('web/src/components/org/useLeaveMotion.ts')
    // At its unmount, and when the same surface draws no root this time (a card with nothing left to ask).
    expect(hook).toMatch(/useLayoutEffect\(\(\) => \(\) => \{ if \(engine\.current\) handOver\(engine\.current\)/)
    expect(hook).toMatch(/if \(on && !root && shown\.current === key\) handOver\(was, place\.current\)/)
    // A surface's own keeper of its room lets the room go only when its copy leaves the flow: every
    // file that writes a surface's room on the box under it (the chat top's float).
    const keepers = FILES.filter((f) => /setProperty\('--sp-top-h'/.test(codeOf(f)))
    expect(keepers).toEqual(['web/src/components/actions/SessionActionStrip.tsx'])
    for (const f of keepers) expect(codeOf(f), f).toMatch(/\bwhenRoomGoes\(/)
  })

  it('the Threads lists run it before their scroll keeper', () => {
    const code = codeOf('web/src/components/org/OrgThreads.tsx')
    const motion = code.indexOf('useLeaveMotion(rootRef')
    const hold = code.indexOf('useThreadsHold(rootRef')
    expect(motion).toBeGreaterThan(0)
    expect(motion).toBeLessThan(hold)
  })

  it('his own actions on a card tell it the close is his', () => {
    const code = codeOf('web/src/components/org/useLeaveCard.ts')
    // With its own switch, so the switch off writes nothing (tests/web/leave-motion-costs.test.ts).
    expect(code).toMatch(/const motion = useExperimental\('threads_close_motion'\)/)
    expect(code.match(/noteOwnLeave\(threadId, motion\)/g)?.length).toBe(3)
    expect(code.match(/noteOwnLeave\(/g)?.length).toBe(3)
    expect(code).toMatch(/if \(patchLeaves\(patch\)\) noteOwnLeave\(threadId, motion\)/)
  })

  it('stays behind its own switch, off by default and never turned on by every experiment', () => {
    const f = EXPERIMENTAL_FEATURES.find((x) => x.id === 'threads_close_motion') as { default: boolean; ownSwitchOnly?: boolean; summary?: string } | undefined
    expect(f).toMatchObject({ default: false, ownSwitchOnly: true })
    expect(f!.summary!.length).toBeLessThanOrEqual(120)
    expect(codeOf('web/src/components/org/useLeaveMotion.ts')).toMatch(/useExperimental\('threads_close_motion'\)/)
  })
})
