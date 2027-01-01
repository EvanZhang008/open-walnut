/**
 * Guard: every surface that draws thread cards runs the one shared close motion (experiment
 * threads_close_motion: web/src/components/org/leave-motion.ts through useLeaveMotion), so a card
 * that leaves any list fades as a grey box and the cards below glide up the same way everywhere.
 *
 * The class, read from the source of the web (comments left out):
 *  - every file that draws a card as the lists do (`<ThreadItem`) calls `useLeaveMotion(` on the
 *    root it draws them in: the Threads lists (OrgThreads), the card above a chat (TopThread), a task
 *    row's card (ThreadAskCard); a new surface without it fails with its file, unless no card leaves
 *    it (STAYS: a reference card stays where he pressed);
 *  - the kinds of card (`<ThreadCard`, `<PoppedThreadCard`, `<MergedThreadRow`, `<ThreadFoldedItem`)
 *    are drawn only through ThreadItem and the cards themselves, so no surface draws one outside it;
 *  - every file that draws a card's row (an element of any tag with the card's test id, its
 *    attributes in any order) is in CARD_KINDS with why it plays the close (the popped card,
 *    PoppedThreadCard, plays it: see there), and plays it, read from the source: each of its rows
 *    carries what the motion reads to find a card (CARD_ROWS: the test id and the thread's id on the
 *    same element), and it is drawn only inside a root that runs the motion;
 *  - every other look a thread has in a list (an element whose test id names a thread kind and that
 *    carries its id: a move's line) is in OTHER_LOOKS
 *    with why it leaves as it does, and in the motion's drawnAs, so a card that turns into it (a
 *    move to another group's line) is no leave; a new look fails until it is listed and wired;
 *  - a root that goes whole with its card (the chat's top, a task row's asks) hands its close to the
 *    box that stays (leave-handover.ts), and a surface's own keeper of its room waits for its copy;
 *  - every row it puts back in its place is told to the box's scroll keeper (SCROLL_PUTBACK_EVENT),
 *    which puts back what WebKit pulled as the row went out and in again;
 *  - the Threads lists run it before their scroll keeper (useThreadsHold), and his own actions
 *    (useLeaveCard: words, a patch that takes the card away, an answer) tell it the close is his;
 *  - every row with an Acknowledge of one answer alone carries the answer's ENTRY_ROWS attributes,
 *    so that answer leaves its card with the same close (a new such row fails with its file);
 *  - every caller of the motion (useLeaveMotion, attachLeaveMotion) names when its cards leave the
 *    flow (LeaveOrder) and is in EARLY or AT_COVER with why; a new caller fails until it is placed;
 *  - every row the list and its cards draw on a condition (thread-ack-rows-scan.ts) is in ACK_ROWS
 *    (thread-ack-rows.ts) with what his own acknowledge drawing it does, and the motion holds those
 *    rows by where they stand (leave-own-rows.ts); a new row drawn on a condition fails with its file.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental'
import { ACK_ROWS } from './thread-ack-rows'
import { conditionalRows, conditionalRowsOf } from './thread-ack-rows-scan'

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
 * Each kind of card, by the file that draws its row, and why its close plays the motion: they are
 * drawn only inside a surface's root (the Threads lists; ThreadItem elsewhere), and the run finds a
 * card by its row (CARD_ROWS), whatever drew it. `leaves`: its own controls take it away.
 */
const CARD_KINDS: Record<string, { why: string; leaves: boolean }> = {
  'web/src/components/org/OrgThreads.tsx': { leaves: false, why: 'ThreadCard, the node\'s own card: its row is the list\'s, its leaves go through ThreadItem' },
  // The popped card (a thread of a task below, listed here while it waits on him): it leaves this
  // list as the node's own cards do (his answer, Acknowledge on what it carries, the task's close),
  // and nothing about it calls for another way out, so it plays the same close.
  'web/src/components/org/PoppedThreadCard.tsx': { leaves: true, why: 'drawn only in OrgThreads\' root, its row carries CARD_ROWS, its answer and Acknowledge go through useLeaveCard' },
  'web/src/components/org/MergedThreadRow.tsx': { leaves: false, why: 'a merged record drawn in the Threads lists: it leaves with the list\'s close' },
  // A folded card has no Acknowledge of its own: its fold is no leave (the thread is still drawn, as its
  // line), and when its thread closes elsewhere the line holds and goes as a card does
  // (thread-close-motion.spec.ts, the card folded to one line).
  'web/src/components/org/thread-fold.tsx': { leaves: false, why: 'a folded card (ThreadFoldedItem), one line in the list: it leaves with the list\'s close' },
}
/**
 * Every other look a thread has in a list, by its test id: the element carries the thread's id
 * (`attr`), so the motion's drawnAs finds the thread still drawn when its card turns into it, and
 * no grey box plays and no room is kept. `why`: how it leaves itself.
 */
const OTHER_LOOKS: Record<string, { file: string; attr: string; also?: string; why: string }> = {
  'org-thread-soon': { file: 'web/src/components/org/OrgThreads.tsx', attr: 'data-thread-id', why: 'a card not drawn yet (cards-soon.tsx), its title alone for the frame or two after the list opens: it turns into the card, and goes with the list as a card does' },
  'org-thread-move-note': { file: 'web/src/components/org/OrgThreadsByState.tsx', attr: 'data-moved-id', why: 'a move\'s line ("Moved to"), the last look of a card that moved: it goes at once with its own fold; drawn by his own leave (his Acknowledge of its answers), it waits unseen while the card\'s copy holds (keepsOwnLines)' },
}
/** Elements with a thread kind's test id and a thread's id that are no look of a thread in a list. */
const NOT_LOOKS: Record<string, string> = {
  'org-thread-parent-line': 'the "Parent:" line inside a card, naming its parent: it goes with the card',
}
/** Files drawing `tag`, or its memo wrapper `List<tag>` (OrgThreads.tsx ListThreadItem = memo(ThreadItem)). */
const drawing = (tag: string) => FILES.filter((f) => new RegExp(`<(?:List)?${tag}[\\s/>]`).test(codeOf(f)))

/** The opening tag of every JSX element in `code` with a thread kind's test id (`org-thread...`), whatever its tag and the order of its attributes. */
function threadElements(code: string): Array<{ testid: string; tag: string }> {
  const rows: Array<{ testid: string; tag: string }> = []
  // An attribute (after a space), never a selector in a string ('[data-testid="org-thread"]').
  for (const m of code.matchAll(/(?<=\s)data-testid=(?:"(org-thread[\w-]*)"|'(org-thread[\w-]*)'|\{\s*['"`](org-thread[\w-]*)['"`]\s*\})/g)) {
    const start = code.lastIndexOf('<', m.index)
    if (!/^<[A-Za-z]/.test(code.slice(start, start + 2))) continue
    let depth = 0
    let end = m.index
    for (; end < code.length; end++) {
      const c = code[end]
      if (c === '{') depth += 1
      else if (c === '}') depth -= 1
      else if (c === '>' && depth === 0) break
    }
    rows.push({ testid: (m[1] ?? m[2] ?? m[3])!, tag: code.slice(start, end + 1) })
  }
  return rows
}
/** The opening tag of every JSX element in `code` that carries a card's test id. */
const cardRows = (code: string): string[] => threadElements(code).filter((e) => e.testid === 'org-thread').map((e) => e.tag)
/** The elements with a thread kind's test id that carry a thread's id: a look of that thread. */
const LOOK_ATTR = /\sdata-(?:thread|parent|moved)-id=/
const looks = (code: string) => threadElements(code).filter((e) => e.testid !== 'org-thread' && LOOK_ATTR.test(e.tag))

/**
 * The file draws its cards inside a root that runs the motion: it runs it itself (useLeaveMotion), or
 * each file that draws one of its components does, and someone does.
 */
function drawnInMotion(file: string, seen = new Set<string>()): boolean {
  const code = codeOf(file)
  if (/\buseLeaveMotion\(\s*\w+/.test(code)) return true
  if (seen.has(file)) return false
  seen.add(file)
  const names = [...code.matchAll(/export (?:function|const) ([A-Z]\w*)/g)].map((m) => m[1]!)
  const drawers = [...new Set(names.flatMap((n) => drawing(n)))].filter((f) => f !== file)
  return drawers.length > 0 && drawers.every((f) => drawnInMotion(f, seen))
}

/** Its close plays the motion: every row of it is found as a card (CARD_ROWS), inside a root that runs the motion. */
function plays(file: string): { rows: number; found: boolean; inMotion: boolean } {
  const rows = cardRows(codeOf(file))
  return { rows: rows.length, found: rows.length > 0 && rows.every((r) => /\sdata-thread-id=/.test(r)), inMotion: drawnInMotion(file) }
}

/**
 * Surfaces no card leaves: the card stays where he pressed, redrawn by its record, so no close plays.
 * `never`: what in the file takes the list's own leave away, read from its code.
 */
const STAYS: Record<string, { why: string; never: RegExp }> = {
  'web/src/components/org/ThreadRefCard.tsx': { why: 'a reference card in a chat, or floating where he clicked (threads_ref_cards): it goes only as he folds or closes it: what he presses on it greys in place (useAckStay, every press), and with the stays off the list\'s own leave is taken out', never: /const \{ leave: _leave, isLeft: _left, \.\.\.rest \} = listed;\s+return rest;[\s\S]*useMemo\(\(\) => \(stays \? listed : stayingState\(listed\)\), \[listed, stays\]\);\s+const \{ state, provide \} = useAckStay\(given, [^\n]*every: true/ },
}

describe('every surface that draws thread cards runs the shared close motion', () => {
  it('finds the surfaces from the source', () => {
    expect(drawing('ThreadItem')).toEqual([
      'web/src/components/org/OrgThreads.tsx',
      'web/src/components/org/ThreadAskCard.tsx',
      'web/src/components/org/ThreadRefCard.tsx',
      'web/src/components/org/TopThread.tsx',
    ])
  })

  it('each one calls useLeaveMotion on its root, or lets no card leave', () => {
    for (const [f, s] of Object.entries(STAYS)) expect(codeOf(f), `${f}: ${s.why}`).toMatch(s.never)
    const missing = drawing('ThreadItem').filter((f) => !STAYS[f] && !/\buseLeaveMotion\(\s*\w+/.test(codeOf(f)))
    expect(missing, 'A surface that draws <ThreadItem> runs the close motion on its root: useLeaveMotion(rootRef, key) (web/src/components/org/useLeaveMotion.ts)').toEqual([])
  })

  it('the kinds of card are drawn only through ThreadItem and the cards themselves', () => {
    const owners = new Set(['web/src/components/org/OrgThreads.tsx', 'web/src/components/org/PoppedThreadCard.tsx', 'web/src/components/org/MergedThreadRow.tsx'])
    for (const tag of ['ThreadCard', 'PoppedThreadCard', 'MergedThreadRow', 'ThreadFoldedItem']) {
      const outside = drawing(tag).filter((f) => !owners.has(f))
      expect(outside, `<${tag}> drawn outside ThreadItem: draw <ThreadItem> instead, so the close motion and the leave path follow it`).toEqual([])
    }
  })

  it('each kind of card carries what the motion reads to find it, and plays it', async () => {
    const { CARD_ROWS } = await import('../../web/src/components/org/leave-motion-parts')
    expect(CARD_ROWS).toBe('[data-testid="org-thread"][data-thread-id]')
    // Every file that draws a card's row, found from the source: a new kind of card fails here until
    // it is in CARD_KINDS with why it plays.
    expect(FILES.filter((f) => cardRows(codeOf(f)).length > 0)).toEqual(Object.keys(CARD_KINDS).sort())
    for (const [file, kind] of Object.entries(CARD_KINDS)) {
      // A row that loses the thread's id, or a card drawn outside every root that runs the motion, stops playing: it fails here.
      expect(plays(file), `${file}: ${kind.why}`).toMatchObject({ found: true, inMotion: true })
      // Its controls that take it away go through the one leave path, which tells the motion it was his.
      if (kind.leaves) expect(codeOf(file), file).toMatch(/\buseLeaveCard\(/)
    }
  })

  it('every other look of a thread is listed, and the motion counts it as the thread still drawn', async () => {
    const { drawnAs } = await import('../../web/src/components/org/leave-motion-parts')
    // Found from the source: a new look (a new kind of row or card that stands for a thread) fails
    // here until it is in OTHER_LOOKS with why it leaves as it does, or in NOT_LOOKS.
    const found = new Map<string, Set<string>>()
    for (const f of FILES) for (const e of looks(codeOf(f))) (found.get(e.testid) ?? found.set(e.testid, new Set()).get(e.testid)!).add(f)
    expect([...found.keys()].sort()).toEqual([...Object.keys(OTHER_LOOKS), ...Object.keys(NOT_LOOKS)].sort())
    const all = drawnAs('X')
    for (const [testid, look] of Object.entries(OTHER_LOOKS)) {
      expect([...found.get(testid)!], `${testid}: ${look.why}`).toEqual([look.file])
      // Its element carries the thread's id where drawnAs reads it.
      expect(looks(codeOf(look.file)).filter((e) => e.testid === testid).every((e) => e.tag.includes(` ${look.attr}=`)), testid).toBe(true)
      expect(all, `${testid}: a card that turns into it is no leave only when drawnAs finds it`).toContain(`[data-testid="${testid}"][${look.attr}="X"]`)
      // A parent card also names every branch it holds, the ones in its "N more" too.
      if (look.also) {
        expect(looks(codeOf(look.file)).filter((e) => e.testid === testid).every((e) => e.tag.includes(` ${look.also}=`)), testid).toBe(true)
        expect(all).toContain(`[data-testid="${testid}"][${look.also}~="X"]`)
      }
    }
    for (const testid of Object.keys(NOT_LOOKS)) expect(all).not.toContain(`"${testid}"`)
    expect(all).toContain('[data-testid="org-thread"][data-thread-id][data-thread-id="X"]:not([data-copy])')
  })

  it('finds a card of any tag and attribute order, and one that would not play', () => {
    expect(cardRows('<article data-thread-id={t.id} className="x" data-testid="org-thread">')).toHaveLength(1)
    expect(cardRows("<div data-testid={'org-thread'} data-thread-id={id}/>")).toHaveLength(1)
    expect(cardRows('<li data-testid="org-thread-head">')).toHaveLength(0)
    const [row] = cardRows('<div onClick={() => { go() }} data-testid="org-thread">')
    expect(row).toBe('<div onClick={() => { go() }} data-testid="org-thread">')
    expect(/\sdata-thread-id=/.test(row!)).toBe(false)
    expect(looks('<li className="x" data-thread-id={t.id} data-testid="org-thread-branch">')).toHaveLength(1)
    expect(looks('<li data-testid="org-thread-group-head">')).toHaveLength(0)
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

  // A card another closed stayed as its line in the List; the switch to the Tree removed the list's
  // groups, the run put the removed group back around that line, and the Tree was drawn 14,615 px
  // down, under the old list. What a root shows is named by the run's key: another thing shown stops
  // the run with every node it kept, before it reads what React removed.
  it('a root that draws another view in place of its cards names that view in the run\'s key', () => {
    const hook = codeOf('web/src/components/org/useLeaveMotion.ts')
    // Another key: the run is stopped (its copies go) and a new one starts, in the same commit.
    expect(hook).toMatch(/if \(was && \(was\.root !== root \|\| shown\.current !== key\)\) \{[\s\S]*?else was\.stop\(\);/)
    // Every surface that runs the motion and can draw the Tree in place of its cards (useCardsTree).
    const swaps = FILES.filter((f) => /\buseCardsTree\(/.test(codeOf(f)) && /\buseLeaveMotion\(/.test(codeOf(f)))
    expect(swaps).toEqual(['web/src/components/org/OrgThreads.tsx'])
    for (const f of swaps) {
      const code = codeOf(f)
      const view = /\bconst (\w+) = useCardsTree\(/.exec(code)?.[1]
      expect(view, `${f}: the result of useCardsTree is kept by name`).toBeTruthy()
      const key = /\buseLeaveMotion\(\s*\w+,\s*([^,]+),/.exec(code)?.[1] ?? ''
      // Two different words by the view drawn, so the key of the Tree is never the key of the cards.
      const words = new RegExp(`\\$\\{${view}\\.tree \\? '(\\w+)' : '(\\w+)'\\}`).exec(key)
      expect(words, `${f}: the run's key names the view drawn (${view}.tree), so the Tree starts with no node the List's run kept: ${key}`).toBeTruthy()
      expect(words![1]).not.toBe(words![2])
      // The view is read before the run: the key is of this commit.
      expect(code.indexOf('useCardsTree(')).toBeLessThan(code.indexOf('useLeaveMotion('))
    }
  })

  // 2026-12-02, macOS WebKit: a card answered 97px from the end of Threads only, put back as React
  // removed it, pulled the box 21px; the keeper read that as his scroll and every card moved.
  it('every row it puts back in its place is told to the box\'s scroll keeper, which puts back what that pulled', () => {
    const files = walk('web/src').filter((f) => /\breinsert\(/.test(codeOf(f)))
    expect(files).toEqual(['web/src/components/org/leave-motion-parts.ts', 'web/src/components/org/leave-motion-run.ts', 'web/src/components/org/leave-motion.ts', 'web/src/components/org/leave-own-rows.ts'])
    // A row his leave took out of its card, put back as it stood: one way, its leave told to the keeper with the commit.
    const own = codeOf('web/src/components/org/leave-own-rows.ts')
    expect(own.match(/\breinsert\(/g)).toHaveLength(1)
    expect(own).toMatch(/if \(!g \|\| !reinsert\(r, root\)\) continue;\s*hideAround\(node\);\s*g\.hid\.push\(\{ el: node, display: null \}\);\s*onCopyClock\(g, node\);\s*kept\.add\(g\);/)
    // What held a card (its group), put back with it: one way (adopt), told to the keeper with the card.
    expect(codeOf('web/src/components/org/leave-motion-run.ts').match(/\breinsert\(/g)).toHaveLength(1)
    const code = codeOf('web/src/components/org/leave-motion.ts')
    // The other ways a row goes back: a card (putBack), a surface's handed close (take).
    expect(code.match(/\breinsert\(/g)).toHaveLength(2)
    expect(code).toMatch(/if \(!reinsert\(r, root\)\) return null;\s*return track\(/)
    // What React removed around a copy goes back only when it is no change of the view (viewChange: it
    // still holds a live card, or follows his click outside every card); else every copy in it goes with
    // it. Measured before: a group he folded with a kept line in it stayed, 14,814 px, while the line did
    // (tests/web/leave-motion-view-change.test.ts, tests/e2e/browser/thread-fold-stay.spec.ts).
    expect(code).toMatch(/if \(viewChange\(r\)\) \{ for \(const g of inside\) \{ g\.why = '[^']+'; cancel\(g\); \} continue; \}\s*const held = inside\.filter\(\(g\) => g\.state !== 'out'\);\s*if \(held\.length && adopt\(r, held, root\)\) back\.push\(\.\.\.held\);/)
    expect(code.match(/\badopt\(/g), 'one place puts back what React removed around a copy, behind viewChange').toHaveLength(1)
    expect(codeOf('web/src/components/org/leave-motion-parts.ts')).toMatch(/export const viewChange = \(r: Removed\): boolean => cardsIn\(r\.node\)\.length > 0 \|\| hisViewChange\(\);/)
    expect(code).toMatch(/const g = putBack\(x\.r, x\.cards\[0\]!, arrivals\); if \(g\) \{ takeClock\(g, since\.get\(x\.r\.node\)\); back\.push\(g\); \}/)
    // Told after all of the commit is in place (what React drew beside it hidden), on every way out.
    expect(code.match(/holdBeside\(others\);\s*putBackTold\(back\);/g)).toHaveLength(2)
    expect(code).toMatch(/reinsert\(r, root\)\) \{[\s\S]{0,700}hide\(g, n\);\s*putBackTold\(\[g\]\);/)
    // His own press only (leftByHimAt, or an answer he read alone): a focus inside a card an agent closed is no press of his.
    expect(code).toMatch(/dispatchEvent\(putBackEvent\(gs\.some\(\(g\) => !!g\.entry \|\| leftByHimAt\(g\.ids\) !== null\)\)\)/)
    const hook = codeOf('web/src/hooks/useScrollAnchor.ts')
    expect(hook).toMatch(/box\.addEventListener\(SCROLL_PUTBACK_EVENT, onPutBack\);/)
    expect(hook).toMatch(/const onPutBack = \(e: Event\) => \{ e\.preventDefault\(\); keep\(box, 'putback', putBackByHim\(e\)\); \};/)
    expect(hook).toMatch(/from === 'putback' \? putBackPull\(held, box\.scrollTop, input\.current, his\)/)
    expect(hook).toMatch(/from === 'commit' \|\| from === 'mark' \|\| from === 'putback'/)
    // While another keeper holds the box (a close moving rows) no row is held: the pull is still put
    // back, from the scroll read last (2026-12-02, Linux WebKit: 74px with a close near the end).
    expect(hook).toMatch(/if \(from === 'putback' && standsDown\(box\)\) \{ putBackHeld\(box, his\); return; \}/)
    expect(hook).toMatch(/function putBackHeld\(box: HTMLElement, his: boolean\): void \{[\s\S]{0,200}putBackPull\(was, box\.scrollTop, input\.current, his\)[\s\S]{0,300}write\(box, to\);/)
    expect(hook.match(/seen\.current = \{ scrollTop: box\.scrollTop, at: performance\.now\(\) \};/g)).toHaveLength(2)
  })

  it('his own actions on a card tell it the close is his', () => {
    const code = codeOf('web/src/components/org/useLeaveCard.ts')
    // With its own switch, so the switch off writes nothing (tests/web/leave-motion-costs.test.ts).
    expect(code).toMatch(/const motion = useExperimental\('threads_close_motion'\)/)
    // words, patch, answer, and a box's own Follow up (boxWords: the close when it read the card's last box).
    expect(code.match(/noteOwnLeave\(threadId, motion\)/g)?.length).toBe(4)
    expect(code.match(/noteOwnLeave\(/g)?.length).toBe(4)
    // The card's row and the node's rows go with the patch: answers read leave only when they take the
    // card from where it is drawn (thread-left.ts patchLeaves, answersTakeCard).
    expect(code).toMatch(/const row = state\.threads\?\.find\(\(t\) => t\.id === threadId\);\s*const how = patchLeaves\(patch, row, state\.threads \?\? undefined\);\s*let undo: \(\) => void = \(\) => \{\};\s*if \(how\) \{\s*undo = noteOwnLeave\(threadId, motion\);/)
    // The grey box and its label are retired (leave-motion.ts plays one fade): no leave carries the card's
    // title or says Acknowledged any more, so the hook no longer notes it.
    expect(code).not.toMatch(/noteAcked|noteFollowed/)
    // Each own note returns its undo, which a write the server refuses calls (patchCard, words).
    expect(code).toMatch(/const undo = noteOwnLeave\(threadId, motion\);/)
    expect(code).toMatch(/if \(!ok\) undo\(\);/)
  })

  // One answer acknowledged inside a card stays grey for a while before it goes, as a whole card does (2026-12-04).
  it('every row with an Acknowledge of one answer alone carries what the motion reads to play its close', async () => {
    const { ENTRY_ROWS } = await import('../../web/src/components/org/leave-motion-parts')
    expect(ENTRY_ROWS).toBe('[data-entry][data-ack-id]')
    // Found from the source: a control that reads one answer alone sends a list written out, or its box's own
    // (request-one-answer.ts acksOf: one answer in every place it is filed), built by ackAnswersPatch.
    // A box's own Follow up reads that box as its Acknowledge would: these hooks predict which motion
    // it plays (patchLeaves) and draw no row of their own; the box's rows are thread-card-boxes.tsx's.
    const PREDICT_ONLY = ['web/src/components/org/useAckStay.tsx', 'web/src/components/org/useLeaveCard.ts']
    for (const f of PREDICT_ONLY) expect(threadElements(codeOf(f)), f).toEqual([])
    // The chat's thread cards (threads_chat_cards, chat-thread-card.tsx) grey in place too: a card in the
    // chat is never taken away, so it draws no thread row and plays no motion.
    const GREYS_IN_PLACE = ['web/src/components/sessions/chat-thread-card.tsx']
    for (const f of GREYS_IN_PLACE) expect(threadElements(codeOf(f)), f).toEqual([])
    expect(codeOf('web/src/components/sessions/chat-thread-card.tsx')).not.toMatch(/\buseLeaveMotion\(/)
    // The card's "Acknowledge n replies" beside an open decision (ackEachBox) presses each box's own: the rows are the boxes'.
    const PRESSES_BOXES = ['web/src/components/org/CardAckAll.tsx']
    for (const f of PRESSES_BOXES) expect(threadElements(codeOf(f)).filter((e) => /^org-thread-entry/.test(e.testid)), f).toEqual([])
    const listed = /\backAnswersPatch\((?:\[|acksOf\(|acks\))/
    const files = FILES.filter((f) => listed.test(codeOf(f)) && !PREDICT_ONLY.includes(f) && !GREYS_IN_PLACE.includes(f) && !PRESSES_BOXES.includes(f))
    expect(FILES.filter((f) => PREDICT_ONLY.includes(f) && listed.test(codeOf(f)))).toEqual(PREDICT_ONLY)
    expect(files, 'a new file with an Acknowledge of one answer: its rows carry data-entry and data-ack-id (ENTRY_ROWS), then list it here').toEqual(['web/src/components/org/RequestCard.tsx', 'web/src/components/org/thread-card-boxes.tsx', 'web/src/components/org/thread-reply-entries.tsx'])
    for (const f of files) {
      const rows = threadElements(codeOf(f)).filter((e) => /^org-thread-entry(-holding)?$/.test(e.testid))
      expect(rows.length, f).toBeGreaterThan(0)
      for (const r of rows) expect(r.tag, `${f}: ${r.testid}`).toMatch(/\sdata-entry=[\s\S]*\sdata-ack-id=|\sdata-ack-id=[\s\S]*\sdata-entry=/)
    }
    // His press tells it the answer is his (the card staying): through the card's one leave path.
    expect(codeOf('web/src/components/org/useLeaveCard.ts')).toMatch(/else if \(patch\.ack_answers\) undo = noteOwnEntryAcks\(threadId, patch\.ack_answers\.map\(\(a\) => a\.id\), motion\)/)
  })

  it('stays behind its own switch, off by default and never turned on by every experiment', () => {
    const f = EXPERIMENTAL_FEATURES.find((x) => x.id === 'threads_close_motion') as { default: boolean; ownSwitchOnly?: boolean; summary?: string } | undefined
    expect(f).toMatchObject({ default: false, ownSwitchOnly: true })
    expect(f!.summary!.length).toBeLessThanOrEqual(120)
    expect(codeOf('web/src/components/org/useLeaveMotion.ts')).toMatch(/useExperimental\('threads_close_motion'\)/)
  })
})

/**
 * When each caller's cards leave the flow (LeaveOrder, web/src/components/org/leave-motion.ts), by
 * file. 'early': at the end of the still hold, the cards below held where they stood by a translate
 * in their own style until their glide (leave-motion-run.ts armFlip), so the layout of the list
 * without the card lands while nothing moves.
 */
const EARLY: Record<string, string> = {
  'web/src/components/org/OrgThreads.tsx': 'the Threads lists, long lists of long cards: the density spec measured the glide\'s worst frame at 65 to 100 ms leaving at the cover, 17 ms leaving early (4x CPU, 44 cards)',
  'web/src/components/org/TopThread.tsx': 'the card above a chat: the chat\'s timeline below it is held where it stood, then glides, as the lists do (surfaces spec)',
  'web/src/components/org/ThreadAskCard.tsx': 'a task row\'s card: the asks and rows below it are held where they stood, then glide, as the lists do (surfaces spec)',
}
/** 'at-cover': it leaves the flow once its fade made it faint, the cards below gliding at once. */
const AT_COVER: Record<string, string> = {
  'web/src/components/org/leave-handover.ts': 'a surface\'s run (the box that stays as a root goes whole with its card): it takes over a close on its way, never positions its box, and holds no row of a list it does not own',
}
/** The hook that runs it for a surface: it passes on the order its caller names. */
const HOOK = 'web/src/components/org/useLeaveMotion.ts'

describe('every caller of the close motion names when its cards leave the flow', () => {
  const callers = FILES.filter((f) => f !== HOOK && f !== 'web/src/components/org/leave-motion.ts' && /\b(?:useLeaveMotion|attachLeaveMotion)\(/.test(codeOf(f)))

  it('finds the callers from the source, each placed in EARLY or AT_COVER', () => {
    expect(callers.length).toBeGreaterThan(0)
    for (const f of callers) {
      expect([f in EARLY, f in AT_COVER].filter(Boolean).length, `${f} calls the close motion: place it in EARLY or AT_COVER (tests/web/thread-close-motion-guard.test.ts) with why`).toBe(1)
    }
    expect(Object.keys({ ...EARLY, ...AT_COVER }).sort(), 'every file listed still calls it').toEqual([...callers].sort())
  })

  it('each call names the order its list says', () => {
    for (const f of callers) {
      const code = codeOf(f)
      const want = f in EARLY ? 'early' : 'at-cover'
      const calls = [...code.matchAll(/\b(useLeaveMotion|attachLeaveMotion)\(([^;]*?)\)\s*(?:;|$)/gm)]
      expect(calls.length, f).toBeGreaterThan(0)
      for (const m of calls) {
        const named = m[1] === 'useLeaveMotion' ? /,\s*'(early|at-cover)'\s*(?:,\s*[\w.]+){0,2}$/.exec(m[2]!)?.[1] : /\border:\s*'(early|at-cover)'/.exec(m[2]!)?.[1]
        expect(named, `${f}: ${m[0]}`).toBe(want)
        if (/\bsurface:\s*true\b/.test(m[2]!)) expect(want, `${f}: a surface's run never leaves early`).toBe('at-cover')
      }
    }
  })

  it('the hook passes the order on, and only an early run flips early', () => {
    expect(codeOf(HOOK)).toMatch(/export function useLeaveMotion\(ref: [^)]*, key: string, order: LeaveOrder(?:, went\?: WentOf \| null(?:, onIdle\?: \(\) => void)?)?\)/)
    expect(codeOf(HOOK)).toMatch(/attachLeaveMotion\(root, \{ order(?:, went: [^}]*)? \}\)/)
    const motion = codeOf('web/src/components/org/leave-motion.ts')
    expect(motion).toMatch(/const early = !surface && \(opts\.order \?\? 'early'\) === 'early';/)
    expect(motion.match(/armFlip\(/g)?.length).toBe(1)
    // And only with a row of its own list below it: the last card keeps its room to its fade's end, so a
    // surface that takes its whole list (the card above a chat) glides what is below it (2026-12-08).
    expect(motion).toMatch(/&& early && mode === 'full' && followersOf\(g\.wrap \?\? g\.el, root, nearView\(\)\)\.length\) armFlip\(/)
  })
})

// 2026-12-05, a live recording: his own acknowledge drew rows below the copy while it held its room
// (a card's "Earlier" line, a new group's head), and the cards below jumped 21 to 51 px.
describe('what his own acknowledge draws below its copy waits until the copy leaves the flow', () => {
  it('finds every row drawn on a condition from the source, each listed with what it does', () => {
    // The files that draw the list and its cards: a new file drawing a row of them goes in ACK_ROWS too.
    expect(Object.keys(ACK_ROWS).sort()).toEqual([
      'web/src/components/org/EachResponse.tsx',
      'web/src/components/org/OrgThreads.tsx',
      'web/src/components/org/OrgThreadsByState.tsx',
      'web/src/components/org/OrgThreadsFlat.tsx',
      'web/src/components/org/RequestCard.tsx',
      'web/src/components/org/ThreadCompactBox.tsx',
      'web/src/components/org/ThreadGroupHead.tsx',
      'web/src/components/org/ThreadTriageGroup.tsx',
      'web/src/components/org/card-late.tsx',
      'web/src/components/org/thread-card-boxes.tsx',
      'web/src/components/org/thread-exchange.tsx',
      'web/src/components/org/thread-fold.tsx',
      'web/src/components/org/thread-handed-to.tsx',
      'web/src/components/org/thread-reply-body.tsx',
      'web/src/components/org/thread-reply-entries.tsx',
    ])
    for (const [file, rows] of Object.entries(ACK_ROWS)) {
      const found = [...new Set(conditionalRows(file).map((r) => r.name))].sort()
      expect(found, `${file}: a row drawn on a condition goes in tests/web/thread-ack-rows.ts with what his acknowledge drawing it does`).toEqual(Object.keys(rows).sort())
      for (const [name, r] of Object.entries(rows)) expect(r.why.length, `${file} ${name}`).toBeGreaterThan(5)
    }
  })

  it('reads a row drawn on a condition, and no other', () => {
    const names = (code: string) => conditionalRowsOf(code).map((r) => r.name)
    expect(names('const A = () => <div>{x && <span data-testid="a" />}<p className="b c" /></div>')).toEqual(['a'])
    expect(names('const A = () => <ul>{xs.map((x) => <li key={x} className="row" />)}</ul>')).toEqual(['li.row'])
    expect(names('const A = () => <div>{x ? <Foo /> : <Bar testId="bar" />}</div>')).toEqual(['Foo', 'bar'])
    expect(names('function A() { if (!x) return null; return <section data-testid="s"><h3 /></section> }')).toEqual(['s'])
    expect(names('function A() { return <section data-testid="s" /> }')).toEqual([])
    // Through a fragment, alone or in another: it draws nothing itself. One that always stands makes nothing conditional.
    expect(names('const A = () => <h4>{x && <> <span data-testid="a">{x}</span></>}</h4>')).toEqual(['a'])
    expect(names('const A = () => <div>{x ? null : <><><Foo /></></>}</div>')).toEqual(['Foo'])
    expect(names('const A = () => <div><><p /></></div>')).toEqual([])
  })

  it('the motion holds them by where they stand, on every way a commit comes in', () => {
    const code = codeOf('web/src/components/org/leave-motion.ts')
    // A row (no card) his leave drew: in its answer's card, or after its copy in no other card.
    expect(code).toMatch(/\?\? \(begun \|\| surface \? undefined : \[\.\.\.ghosts\]\.find\(\(x\) => drawnByHisLeave\(x, n, root\)\)\)/)
    // What it took away in that card stays as it stood: in a commit with a close and in one without.
    expect(code.match(/back\.push\(\.\.\.keepTaken\(ghosts, removed, root\)\);\s*holdBeside\(others\);\s*putBackTold\(back\);/g)).toHaveLength(2)
    // What a copy held unseen and React then took away goes with no copy of its own (2026-12-05: a
    // second grey box), before any close, entry or kept row is read from what went.
    expect(code).toMatch(/const removed = takeUnseen\(ghosts, taken\)\.filter\(\(r\) => !goesStill\(r\)\);[\s\S]*const closes = removed\.map/)
    // The commit's rows read once (leave-motion-parts.ts recordsOf), then only takeUnseen reads them.
    expect(code.match(/\btaken\b/g)).toHaveLength(2)
    expect(code).toMatch(/const \{ taken, arrivals, others \} = recordsOf\(records\);/)
    const rows = codeOf('web/src/components/org/leave-own-rows.ts')
    expect(rows).toMatch(/const his = card \? card === cardOf\(g\) : !!\(\(g\.wrap \?\? g\.el\)\.compareDocumentPosition\(n\) & Node\.DOCUMENT_POSITION_FOLLOWING\);/)
    // Past where the close is seen (its glide's own window) nothing he sees moves: it changes as before.
    expect(rows).toMatch(/return his && !pastView\(g, n\.getBoundingClientRect\(\)\.top\);/)
    expect(rows).toMatch(/top >= nearView\(\(g\.wrap \?\? g\.el\)\.getBoundingClientRect\(\)\.height\)\.bottom/)
    // Shown (or taken away) as the copy leaves the flow, one of the rows that glide or waiting for
    // their end (shownGlides), and on every other ending.
    const run = codeOf('web/src/components/org/leave-motion-run.ts')
    expect(run).toMatch(/place\(g, -1, surface\);\s*const shown = showAgain\(g\.hid\);/)
    expect(run).toMatch(/const rows = shownGlides\(shown, moves\);/)
    expect(code).toMatch(/if \(keep\) stopCount\(g\); else reportClose\(g, surface\);\s*showAgain\(g\.hid\);/)
    // A row taken away fades on the copy's clock: never drawn under a row that glides over it.
    expect(rows).toMatch(/g\.hid\.push\(\{ el: node, display: null \}\);[^]*?onCopyClock\(g, node\);/)
  })
})
