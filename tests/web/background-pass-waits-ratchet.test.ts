/**
 * Work in the background that reads the page's layout waits while a press is being served
 * (web/src/utils/press-served.ts): one that ran between a page switch's commit and its first frame
 * laid the whole new page out there (2026-12-14, WebKit, about 1 to 2 Org > Home switches in 30).
 *
 * Two checks. Each pass in BACKGROUND_PASSES waits in the files it names (a `whenPressServed` or
 * `pressServed` call with its name). And every timer in web/src (setTimeout, setInterval,
 * requestIdleCallback, and a timer awaited in a loop or function: the code after it runs from the
 * timer too) whose code reads layout (a box, a computed style, a scroll, a hit test), with the
 * same-file functions it calls two calls deep and the `x.current` function it calls through a ref,
 * waits too (whenPressServed or pressServed in what it runs), or its file is in TIMER_READS with how many
 * and why: the list only shrinks. It reads the source roughly (helpers/source-reading.ts): a read
 * reached through an import, a method or a function passed in is not seen, and neither is a frame
 * callback (requestAnimationFrame, the usual place for a read), so such a pass is listed in
 * BACKGROUND_PASSES by hand (a chat's growth step runs the row's own `run`; the layer release pass
 * steps in frames). tests/web/background-pass-waits.test.ts checks that each listed pass waits.
 * This is an early warning for part of the class; the guard for all of it is the page switch's own
 * count, tests/e2e/browser/home-to-org-commit-reads.spec.ts (in WebKit: PW_WEBKIT=1 --project webkit).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { balanced, code, definition, files, topLevelArgs, withSameFileCalls } from './helpers/source-reading'
import { BACKGROUND_PASSES } from '../../web/src/utils/press-served'

const ROOT = join(__dirname, '../..')
const WEB = join(ROOT, 'web/src')

/** Files with timers whose code reads layout and does not wait for a press (2026-12-14), with how
 *  many and what they do: some follow an act of his (a scroll, a hover, an open), some poll while a
 *  surface shows. The page switch guard lists the ones it meets in its window (a chat's 2 Hz checks);
 *  one that goes over what it lists goes through the wait. Only shrinks. */
const TIMER_READS: Record<string, { count: number; why: string }> = {
  'web/src/utils/still-watch.ts': { count: 1, why: 'one line, the frame after the chat scrolled within 1.5 s of a press: waiting for the press to be served would miss the very flash it looks for' },
  'web/src/components/actions/SessionActionStrip.tsx': { count: 1, why: 'the room the row above the chat left, taken away 150 ms after his scroll stopped, once, and only while such room is kept' },
  'web/src/hooks/useMenuPlacement.ts': { count: 1, why: 'an open menu placed again once its lost anchor had time to come back' },
  'web/src/components/org/had-on-screen.ts': { count: 1, why: 'the last look of a scroll at the answers near the view, at most one in 100 ms: which of them he had on his screen is asked where the scroll left them, and a press waits for none of it' },
  'web/src/hooks/useThreadMarks.ts': { count: 1, why: 'a chat\'s first passage marks, in the task after its rows mount' },
  'web/src/components/sessions/jump-landing.ts': { count: 2, why: 'a jump he pressed for: where what it goes to stands, once, 150 ms after its scroll stopped; any later act of his ends it first, a mouse press at the end of its own task' },
  'web/src/hooks/useThreadLanding.ts': { count: 1, why: 'the landing place saved 300 ms after his scroll stopped' },
  'web/src/hooks/useArmAfterAppear.ts': { count: 1, why: 'a card\'s control armed once its row stops moving (100 ms checks for the card\'s life, phone layout only)' },
  'web/src/utils/composer-caret-keep.ts': { count: 1, why: 'the caret\'s place after his own send, one task after the reply box lost the focus on a page with a frame: only then does the page say the frame has it, and a later answer would send his next keys nowhere' },
  'web/src/utils/unsaved-work.ts': { count: 2, why: 'the unsaved field he asked to see, looked for until it shows' },
  'web/src/utils/truncation-peek.ts': { count: 2, why: 'a cut row opened or closed after his hover or key' },
  'web/src/utils/session-open-latency.ts': { count: 1, why: 'a chat open\'s measure looking for its rows on screen until they show' },
  'web/src/utils/scroller-census.ts': { count: 1, why: 'the scroller census (a diagnostic, off unless asked): a few boxes he scrolled, every 2 s' },
  'web/src/utils/code-block-actions.ts': { count: 1, why: 'a code block\'s Copy label put back after a copy he made' },
  'web/src/pages/NotesPage.tsx': { count: 4, why: 'the jump to a note\'s passage after it opens, until the passage shows' },
  'web/src/components/tasks/useStableOrder.ts': { count: 1, why: 'a list\'s new order applied once it is scrolled to its top (400 ms checks while one waits)' },
  'web/src/components/tasks/TodoPanel.tsx': { count: 2, why: 'the task he picked scrolled into view' },
  'web/src/components/settings/sections/useFocusKeeper.ts': { count: 1, why: 'the focus put back after a key of his stranded it, for a short while after the key' },
  'web/src/components/settings/hold-anchor.ts': { count: 1, why: 'a Settings section he opened held in place while it loads' },
  'web/src/components/sessions/reader-anchor.ts': { count: 4, why: 'a chat\'s reading place let go after his press or jump settled' },
  'web/src/components/sessions/prompt-keys.ts': { count: 1, why: 'a prompt\'s keys armed once its box shows (50 ms checks)' },
  'web/src/components/sessions/ThreadPanelToast.tsx': { count: 1, why: 'the toast placed again 300 ms after the action that showed it' },
  'web/src/components/sessions/SessionChatHistory.tsx': { count: 3, why: 'a chat\'s 2 Hz check of its height while it shows (a reader the page switch guard lists), a phone turn\'s start, a resize settling' },
  'web/src/components/sessions/follow-growth.ts': { count: 1, why: 'a chat\'s 2 Hz check of its height while it shows (a reader the page switch guard lists)' },
  'web/src/components/sessions/PassageCommentMarks.tsx': { count: 1, why: 'the comment editor opened once the jump he asked for stopped moving' },
  'web/src/components/quickbar/QuickBarPanelPage.tsx': { count: 1, why: 'the quick bar window\'s size sent to the app (its own window, no page switch)' },
  'web/src/components/org/OrgNodeDetail.tsx': { count: 1, why: 'the team\'s scroll place saved 200 ms after his scroll' },
  'web/src/components/org/OrgChannelList.tsx': { count: 1, why: 'the list\'s scroll place saved 200 ms after his scroll' },
  'web/src/components/notes/MarkdownEditorPanel.tsx': { count: 2, why: 'a note\'s cursor placed after it opens' },
  'web/src/components/drawing/settled-size.ts': { count: 1, why: 'a drawing followed to its host\'s size once the host stopped resizing' },
  'web/src/components/drawing/DrawingWorkspace.tsx': { count: 2, why: 'the drawing page\'s 5 s and 30 s polls, which read only whether it is on screen' },
  'web/src/components/common/use-file-reading-place.ts': { count: 1, why: 'a file\'s reading place held while it settles after he opens it' },
  'web/src/components/common/hover-tip.ts': { count: 1, why: 'a hover tip following its control while it shows (150 ms checks)' },
  'web/src/components/common/corner-stack.tsx': { count: 2, why: 'the corner notices placed again 260 ms after one comes or goes, and every 500 ms while one shows' },
  'web/src/components/common/PageFind.tsx': { count: 3, why: 'the find bar after his typing: its matches, its focus, its place' },
  'web/src/components/common/FileThreadLayer.tsx': { count: 1, why: 'a file\'s thread marks measured once their wait is over' },
}

// A box, a computed style, a hit test, a scroll read (`scrollTop += x` reads it first; only `=` writes
// alone), the drawn text or the box an element is placed in.
const READ = /getBoundingClientRect|getComputedStyle|getClientRects|elementsFromPoint|elementFromPoint|caretRangeFromPoint|caretPositionFromPoint|checkVisibility|\.offset(?:Width|Height|Top|Left|Parent)\b|\.client(?:Width|Height|Top|Left)\b|\.scroll(?:Width|Height|Top|Left)\b(?!\s*=(?!=))|\.innerText\b(?!\s*=(?!=))/
// A wait is a call that runs the work later: whenPressServed or pressServed (a pressServing() check
// alone could drop the work, or only log it).
const WAITS = /\b(?:whenPressServed|pressServed)\s*\(/
const TIMER = /(?<![\w$])(?:window\.|globalThis\.)?(?:setTimeout|setInterval|requestIdleCallback)\s*\(/g

/** `body` with the same-file functions it calls, and the functions it calls through a ref (`run.current(...)`, set as `run.current = ...`). */
function expanded(src: string, body: string, before: number): string {
  let out = withSameFileCalls(src, body, before)
  for (const m of out.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\.current\s*\(/g)) {
    const set = new RegExp(`(?<![\\w$.])${m[1]}\\.current\\s*=\\s*`).exec(src)
    if (!set) continue
    const at = set.index + set[0].length
    const rest = src.slice(at)
    const arrow = /^(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*(?::[^=]*)?=>\s*/.exec(rest)
    if (!arrow) continue
    const start = at + arrow[0].length
    const fn = src[start] === '{' || src[start] === '(' ? balanced(src, start) : src.slice(start, src.indexOf('\n', start))
    out += '\n' + withSameFileCalls(src, fn, set.index)
  }
  return out
}

/** The block around `at` that runs again or on after it: the innermost one, past an `if` or `else`
 *  branch (a loop's or a function's body). */
function blockAround(body: string, at: number): string {
  let depth = 0
  for (let i = at - 1; i >= 0; i--) {
    if (body[i] === '}') depth++
    else if (body[i] === '{' && depth-- === 0) {
      if (/(?:\bif\s*\([^{}]*\)|\belse)\s*$/.test(body.slice(Math.max(0, i - 200), i))) { depth = 0; continue }
      return balanced(body, i)
    }
  }
  return body
}

/** Whether what `run` runs waits for a press before it reads (a wait after the read does not count). */
function waitsFirst(run: string): boolean {
  const wait = WAITS.exec(run)
  const read = READ.exec(run)
  return !!wait && (!read || wait.index < read.index)
}

/** Each timer in `src`: whether the code it runs reads layout, and whether it waits for a press first.
 *  A timer awaited (`await new Promise((r) => setTimeout(r, 0))`, or a same-file function that
 *  makes one) runs the rest of its block, and in a loop the block again: that block is what it runs. */
function timerCallbacks(src: string): Array<{ reads: boolean; waits: boolean }> {
  const body = code(src)
  const out: Array<{ reads: boolean; waits: boolean }> = []
  const judge = (run: string) => out.push({ reads: READ.test(run), waits: waitsFirst(run) })
  const timer = new RegExp(TIMER.source)
  for (const m of body.matchAll(/\bawait\s+(?:new\s+Promise\s*(?:<[^>]*>\s*)?\(|([A-Za-z_$][\w$]*)\s*\()/g)) {
    const made = m[1] ? definition(body, m[1], m.index!) : balanced(body, m.index! + m[0].length - 1)
    if (made && timer.test(made) && (!m[1] || /new\s+Promise/.test(made))) judge(expanded(body, blockAround(body, m.index!), m.index!))
  }
  for (const m of body.matchAll(TIMER)) {
    const args = topLevelArgs(balanced(body, m.index! + m[0].length - 1).slice(1, -1))
    const cb = args[0]?.trim()
    if (!cb || isResolve(body, cb, m.index!)) continue
    const named = /^[A-Za-z_$][\w$]*$/.test(cb) ? definition(body, cb, m.index!) : null
    judge(expanded(body, named ?? cb, m.index!))
  }
  return out
}

/** A timer that only resolves an awaited promise (`setTimeout(resolve, 0)`): judged as the await. */
function isResolve(body: string, cb: string, at: number): boolean {
  if (!/^[A-Za-z_$][\w$]*$/.test(cb)) return false
  const before = body.slice(Math.max(0, at - 120), at)
  return new RegExp(`await\\s+new\\s+Promise\\s*(?:<[^>]*>\\s*)?\\(\\s*\\(?\\s*${cb}\\s*\\)?\\s*=>\\s*\\{?\\s*(?:window\\.)?$`).test(before)
}

describe('background passes that read layout wait for a press to be served', () => {
  const sources = files(WEB).map((f) => [relative(ROOT, f), readFileSync(f, 'utf8')] as const)

  it('each listed pass waits in the files it names', () => {
    const missing: string[] = []
    for (const [name, pass] of Object.entries(BACKGROUND_PASSES)) {
      for (const file of pass.files) {
        const src = sources.find(([rel]) => rel === file)?.[1]
        const call = new RegExp(`\\b(?:whenPressServed|pressServed)\\(\\s*'${name}'`)
        if (!src || !call.test(code(src))) missing.push(`${name}: ${file}`)
      }
    }
    expect(missing, 'wait for a press in each file BACKGROUND_PASSES names (press-served.ts whenPressServed or pressServed)').toEqual([])
  })

  it('a timer whose callback reads layout waits for a press, or is listed with why', () => {
    const found: Record<string, number> = {}
    for (const [rel, src] of sources) {
      if (rel === 'web/src/utils/press-served.ts') continue
      const n = timerCallbacks(src).filter((c) => c.reads && !c.waits).length
      if (n > 0) found[rel] = n
    }
    const over = Object.entries(found).filter(([f, n]) => n > (TIMER_READS[f]?.count ?? 0)).map(([f, n]) => `${f}: ${n}`)
    expect(over, 'a timer that reads layout runs as a background pass: wait for a press being served (press-served.ts whenPressServed), or list it in TIMER_READS with why').toEqual([])
    const stale = Object.entries(TIMER_READS).filter(([f, { count }]) => (found[f] ?? 0) < count).map(([f, { count }]) => `${f}: listed ${count}, found ${found[f] ?? 0}`)
    expect(stale, 'lower or remove the entry').toEqual([])
  })

  it('reads the timers it judges', () => {
    expect(timerCallbacks("setTimeout(() => { box.getBoundingClientRect() }, 50)")).toEqual([{ reads: true, waits: false }])
    expect(timerCallbacks("const measure = () => el.scrollHeight\nwindow.setTimeout(measure, 0)")).toEqual([{ reads: true, waits: false }])
    expect(timerCallbacks("function plan() { return el.clientWidth }\nconst go = () => plan()\nsetInterval(() => go(), 1000)")).toEqual([{ reads: true, waits: false }])
    expect(timerCallbacks("run.current = (kind) => { if (pressServing()) { whenPressServed('layer release', k, () => run.current(kind)); return } el.offsetHeight }\nsetTimeout(() => run.current('drawn'), 10)")).toEqual([{ reads: true, waits: true }])
    expect(timerCallbacks("setTimeout(() => { if (pressServing()) return; el.offsetHeight }, 10)"), 'a check alone is no wait').toEqual([{ reads: true, waits: false }])
    expect(timerCallbacks("setTimeout(() => { el.scrollTop = 0 }, 0)"), 'a scroll written, not read').toEqual([{ reads: false, waits: false }])
    expect(timerCallbacks("setTimeout(() => { el.scrollTop += 10 }, 0)"), 'a scroll moved: read first').toEqual([{ reads: true, waits: false }])
    expect(timerCallbacks("setTimeout(() => whenPressServed('growth turn', key, () => el.getBoundingClientRect()), 0)")).toEqual([{ reads: true, waits: true }])
    expect(timerCallbacks("// setTimeout(() => el.clientWidth)\nconst t = setTimeout(resolve, 0)")).toEqual([{ reads: false, waits: false }])
    // The page vitals census as it was: chunks of reads, a timer awaited between them.
    const census = "function tallyOne(el, win) { win.getComputedStyle(el) }\nasync function collect() {\n  for (let i = 0; i < all.length; i += CHUNK) {\n    for (const el of all.slice(i, i + CHUNK)) tallyOne(el, win)\n    await new Promise<void>((resolve) => setTimeout(resolve, 0))\n  }\n}"
    expect(timerCallbacks(census)).toEqual([{ reads: true, waits: false }])
    expect(timerCallbacks(census.replace('for (const el', "await pressServed('layer census')\n    for (const el"))).toEqual([{ reads: true, waits: true }])
    expect(timerCallbacks("async function load() {\n  if (gap > 0) await new Promise((r) => setTimeout(r, gap))\n  return fetch(url)\n}")).toEqual([{ reads: false, waits: false }])
    // A yield of its own, and one in a branch of the loop: the loop's body is what runs after it.
    expect(timerCallbacks("const yieldNow = () => new Promise((r) => setTimeout(r, 0))\nasync function pass() {\n  for (const el of all) {\n    if (i++ % 100 === 0) { await yieldNow() }\n    el.getBoundingClientRect()\n  }\n}").filter((c) => c.reads)).toEqual([{ reads: true, waits: false }])
    // A wait after the read is no wait; a spread call is followed.
    expect(timerCallbacks("setTimeout(() => { el.clientWidth; whenPressServed('layer census', k, go) }, 0)")).toEqual([{ reads: true, waits: false }])
    expect(timerCallbacks("const vitals = () => ({ w: el.clientWidth })\nsetInterval(() => log({ ...vitals() }), 1000)")).toEqual([{ reads: true, waits: false }])
  })
})
