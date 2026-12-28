/**
 * Every ResizeObserver callback in web/src that writes layout waits a frame (frame-later.ts, or its
 * own requestAnimationFrame), except the few listed below whose writes cannot change the size of any
 * box an observer watches (a mask, an opacity, a box placed absolutely inside the observed one).
 *
 * A callback whose write changes a watched box's size inside the delivery (a box outside its own
 * targets, or the target itself, which sits no deeper than the boxes already delivered) makes WebKit
 * raise "ResizeObserver loop completed with undelivered notifications": 2026-11-23, 43 in a day from
 * the glass composer's padding variable (useHeightVar); 2026-12-01, three more as Home folded away
 * for an app page, when the chat top's --sp-top-h (useTopFloat) and a dozen others still wrote inside
 * their callbacks. This reads each callback's source (an inline function, or the nearest function of
 * that name before it in the same file), leaves out what it hands to requestAnimationFrame, frameLater,
 * a timer (setTimeout: its work never runs inside the delivery)
 * or a same-file helper that waits a frame, adds the same-file functions it calls (two calls deep),
 * and fails on a new one that writes a style, a CSS variable, a class, an attribute or `hidden`. It
 * does not follow imports or functions passed in as arguments (the one writer known to hide there, the
 * scroll keeper's room, has its own case at the end), and it counts writers per file, so a
 * listed writer swapped for a new one in the same file passes:
 * tests/e2e/browser/resize-observer-loop.webkit.spec.ts checks the pages themselves.
 *
 * web/src/utils/after-layout.ts runs, in its observer's delivery of <html>, the reads its callers
 * ask for and then the writes they hand it. Its reads are read here as a callback's are, and none may
 * write; a caller that hands a write is listed in AFTER_LAYOUT_WRITES with why. <html> is the
 * shallowest box, delivered in a frame's first pass, so every box those writes move is deeper and is
 * delivered in the same frame; a case below keeps that observer on <html> and nothing else. A kept
 * value's confirm step (kept-fit.ts checkKept) asks it for its caller: those calls are read the same
 * way, and every row that starts from a kept value confirms it there (KEPT_CONFIRMED_ELSEWHERE: the
 * one that confirms it in its own observer's first delivery).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { balanced, code, definition, files, topLevelArgs, withSameFileCalls } from './helpers/source-reading'

const ROOT = join(__dirname, '../..')
const WEB = join(ROOT, 'web/src')

/** Files whose callbacks write inside the delivery without changing any watched box's size, with how many. */
const SELF_ONLY: Record<string, { count: number; why: string }> = {
  'web/src/hooks/useRoomAbove.ts': { count: 1, why: 'a variable on the composer box that only its popovers read, as their max-height' },
  'web/src/components/org/box-last.tsx': { count: 1, why: 'a variable on the observed box that its last row and the mark before it take as one margin and its opposite: where the row may stand, never the height of the box' },
  'web/src/components/org/request-folds.tsx': { count: 1, why: 'a variable on the card that only says where a Request\'s name stays pinned (its sticky top), read by no size' },
  'web/src/components/org/thread-light-opening.tsx': { count: 1, why: 'a long answer drawn out of sight is cut once, as it first has a width: the observer stops before the write, so nothing is watched when it lands' },
  'web/src/components/org/TopThread.tsx': { count: 1, why: 'data-clipped on the observed blocks, which draws a mask and moves nothing' },
  'web/src/components/org/TopThreadRow.tsx': { count: 1, why: 'data-fit on the observed row, which shows or hides parts inside it: the row is one line tall and as wide as its column whatever it holds (min-width 0 up to the panel)' },
  'web/src/utils/strip-edges.ts': { count: 1, why: 'data-strip-more on the strip, which draws a mask and moves nothing' },
  'web/src/components/org/thread-light-words.tsx': { count: 1, why: 'data-cut on one of his messages, which shows "... More" laid over its last line (position absolute) and moves nothing' },
  'web/src/components/org/thread-card-boxes-sight.ts': { count: 1, why: 'data-more on the compact card\'s boxes, which draws their end fade and moves nothing' },
  'web/src/components/sessions/cut-cue.ts': { count: 1, why: 'data-cut on the observed rows, which only shows a chevron inside them' },
  'web/src/components/common/useShiftClickGuard.ts': { count: 1, why: 'data-settling, which changes opacity only' },
  'web/src/hooks/useSheetInHost.ts': { count: 1, why: 'variables on the sheet, an absolutely placed box inside the observed host' },
  'web/src/utils/hidden-motion.ts': { count: 2, why: 'the mark of held motion comes off what came into view, and its animation is given its start time back: an endless animation changes how a box is painted, never its size (hidden-motion.test.ts reads the keyframes of each), so no watched box is told of again' },
  'web/src/components/sessions/useSessionHeaderFit.ts': { count: 1, why: 'paints at once only when the row itself resized (its items, deeper, are delivered in the same pass); an item that resized waits a frame' },
}

/** Files that hand after-layout.ts a write (afterLayout(read, write)), with how many and what it moves. */
const AFTER_LAYOUT_WRITES: Record<string, { count: number; why: string }> = {
  'web/src/hooks/useHeightVar.ts': { count: 1, why: 'a panel\'s height variable on its host, confirmed from the height kept for it: the transcript it pads is inside the host' },
  'web/src/utils/code-block-actions.ts': { count: 1, why: 'a new code block\'s fit: its own attributes, its pre\'s padding and tab stop, inside the message that holds it' },
  'web/src/components/sessions/useSessionHeaderFit.ts': { count: 1, why: 'a tool row drawn from its kept fit: the forms of its own items, inside the session header' },
  'web/src/hooks/usePanelWidthTier.ts': { count: 1, why: 'a panel\'s width tier confirmed from the one kept for it: React state, drawn after the paint, no box' },
  'web/src/components/common/kept-fit.ts': { count: 1, why: 'checkKept passes on its caller\'s read and write, each judged at that caller\'s own checkKept call' },
}

/** Rows that start from a kept value (takeKeptStart) and confirm it outside checkKept, with how: each
 *  confirms it in its observer's first delivery, after the frame's layout (standsAt). */
const KEPT_CONFIRMED_ELSEWHERE: Record<string, string> = {
  'web/src/components/chat/ComposerControlsBar.tsx': 'the controls row: its observer\'s first delivery says whether the kept fit stands at the width it is drawn at',
}

/** Mentions of a kept start's two steps other than the calls this ratchet reads (`.takeKeptStart()`,
 *  `.checkKept(`), or a type's key naming one: a destructured or renamed step is a call it cannot see. */
function hiddenKeptSteps(src: string): string[] {
  const body = code(src)
  const out: string[] = []
  for (const m of body.matchAll(/\b(takeKeptStart|checkKept)\b/g)) {
    const at = m.index!
    const before = body[at - 1]
    const after = body.slice(at + m[0].length)
    if (before === "'" && after.startsWith("'")) continue
    if (before === '.' && (m[1] === 'takeKeptStart' ? /^\(\)/.test(after) : /^\s*(?:<[^>]*>\s*)?\(/.test(after))) continue
    out.push(body.slice(Math.max(0, at - 20), at + m[0].length + 10).trim())
  }
  return out
}

const WRITE = /\.style\.cssText\s*=|Object\.assign\(\s*[\w.]+\.style|\.style\[[^\]]+\]\s*=(?!=)|\.(hidden|className)\s*=(?!=)|\.style\.(?!getPropertyValue)[a-zA-Z]+\s*=(?!=)|\.style\.(setProperty|removeProperty)\(|\.dataset\.[a-zA-Z]+\s*=(?!=)|delete\s+[\w.]+\.dataset\.|classList\.(add|remove|toggle)\(|\.(setAttribute|removeAttribute|toggleAttribute)\(|\.textContent\s*=(?!=)|\.innerHTML\s*=(?!=)|flushSync\(/

/** Whether a same-file function waits a frame before running what it is given (plugin-bounds' `frame`). */
function defersLocally(src: string, name: string, before: number): boolean {
  if (name === 'requestAnimationFrame' || name === 'frameLater' || name === 'setTimeout') return true
  const def = definition(src, name, before)
  return !!def && /^[^=]*=\s*(?:\([^)]*\)|[\w$]+)\s*(?::[^=]*)?=>[\s\S]*requestAnimationFrame\(/.test(def) && /\bfn\b|\bcb\b|\bwork\b|\bthen\b/.test(def.slice(0, def.indexOf('=>')))
}

/** `body` without what it hands to something that waits a frame: that part runs after the delivery. */
function undeferred(src: string, body: string, before: number): string {
  let out = ''
  let i = 0
  const re = /(?<![\w$.])(?:window\.)?([A-Za-z_$][\w$]*)\s*\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    if (!defersLocally(src, m[1], before)) continue
    const call = balanced(body, m.index + m[0].length - 1)
    out += body.slice(i, m.index)
    i = m.index + m[0].length - 1 + call.length
    re.lastIndex = i
  }
  return out + body.slice(i)
}

/** The callback's own text, with the same-file functions it calls by name, two calls deep, each without its deferred parts. */
const withCalls = (src: string, body: string, before: number): string => withSameFileCalls(src, body, before, 2, (b) => undeferred(src, b, before))

/** How many of the observers in `src` write layout inside their callback. */
function writersIn(src: string): number {
  let n = 0
  const re = /new\s+ResizeObserver\s*\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const args = balanced(src, m.index + m[0].length - 1)
    const inner = args.slice(1, -1).trim()
    const named = /^[A-Za-z_$][\w$]*$/.test(inner) ? inner : null
    const direct = named ? (definition(src, named, m.index) ?? '') : inner
    if (WRITE.test(withCalls(src, direct, m.index))) n++
  }
  return n
}

function writingCallbacks(): Record<string, number> {
  const found: Record<string, number> = {}
  for (const file of files(WEB)) {
    const n = writersIn(readFileSync(file, 'utf8'))
    if (n) found[relative(ROOT, file)] = n
  }
  return found
}

/**
 * Each afterLayout(read, write) call in `src`, and each kept value's confirm step that asks it
 * (`.checkKept(read, write)`): whether its read writes (with the same-file functions it calls), and
 * whether it hands a write. A read it cannot see (a function from another file, a method) is judged as
 * one that writes: hand it as an inline function, or define it in the same file.
 */
function afterLayoutCalls(src: string): Array<{ readWrites: boolean; hands: boolean }> {
  const out: Array<{ readWrites: boolean; hands: boolean }> = []
  const re = /(?:(?<![\w$.])afterLayout|\.checkKept)\s*(?:<[^>]*>\s*)?\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const at = m.index
    const args = topLevelArgs(balanced(src, at + m[0].length - 1).slice(1, -1))
    if (args.length === 0) continue
    const read = args[0]!.trim()
    const named = /^[A-Za-z_$][\w$.]*$/.test(read)
    const body = named ? (read.includes('.') ? null : definition(src, read, at)) : read
    out.push({ readWrites: body === null || WRITE.test(withCalls(src, body, at)), hands: args.length > 1 })
  }
  return out
}

describe('after-layout.ts is a read phase: its reads write nothing, and who hands it a write is listed', () => {
  const reads: string[] = []
  const hands: Record<string, number> = {}
  for (const file of files(WEB)) {
    const rel = relative(ROOT, file)
    if (rel === 'web/src/utils/after-layout.ts') continue
    for (const call of afterLayoutCalls(readFileSync(file, 'utf8'))) {
      if (call.readWrites) reads.push(rel)
      if (call.hands) hands[rel] = (hands[rel] ?? 0) + 1
    }
  }

  it('its observer watches <html> and nothing else', () => {
    const src = readFileSync(join(WEB, 'utils/after-layout.ts'), 'utf8')
    const observed = [...src.matchAll(/\.observe\(([^)]*)\)/g)].map((m) => m[1].trim())
    expect(observed).toEqual(['html'])
    expect(src).toMatch(/const html = document\.documentElement;/)
    expect(src.match(/new ResizeObserver\(/g)?.length).toBe(1)
  })

  it('no read it is asked for writes', () => {
    expect(reads, 'hand the write to afterLayout as its second argument (it runs after every read of the delivery), and list the file in AFTER_LAYOUT_WRITES with why').toEqual([])
  })

  it('each caller that hands it a write is listed, and the list holds no entry the code no longer needs', () => {
    const listed = Object.fromEntries(Object.entries(AFTER_LAYOUT_WRITES).map(([file, { count }]) => [file, count]))
    expect(hands, 'a write handed to after-layout.ts moves boxes before the paint: list it in AFTER_LAYOUT_WRITES with what it moves').toEqual(listed)
  })

  it('reads the calls it judges', () => {
    expect(afterLayoutCalls("afterLayout(() => { el.style.height = '1px' })")).toEqual([{ readWrites: true, hands: false }])
    expect(afterLayoutCalls("afterLayout(() => el.clientWidth, (w) => { el.style.width = `${w}px` })")).toEqual([{ readWrites: false, hands: true }])
    expect(afterLayoutCalls("const fit = (b) => { b.toggleAttribute('data-fits', true) }\nconst read = () => fit(box)\nafterLayout(read)")).toEqual([{ readWrites: true, hands: false }])
    expect(afterLayoutCalls("afterLayout(() => (live ? sizeOf({ a: 1, b: 2 }) : undefined), write)")).toEqual([{ readWrites: false, hands: true }])
    expect(afterLayoutCalls("afterLayout(() => { requestAnimationFrame(() => { el.hidden = true }) })")).toEqual([{ readWrites: false, hands: false }])
    // A typed call, and reads it cannot see: judged as writing.
    expect(afterLayoutCalls("afterLayout<number>(() => { el.style.height = '1px'; return 1 })")).toEqual([{ readWrites: true, hands: false }])
    expect(afterLayoutCalls("import { readIt } from './other'\nafterLayout(readIt)")).toEqual([{ readWrites: true, hands: false }])
    expect(afterLayoutCalls("afterLayout(fitter.read, fitter.write)")).toEqual([{ readWrites: true, hands: true }])
    // A kept value's confirm step, read as an afterLayout call.
    expect(afterLayoutCalls("const stop = kept.checkKept(() => el.clientWidth, (w) => setTier(w))")).toEqual([{ readWrites: false, hands: true }])
    expect(afterLayoutCalls("kept.handle.checkKept(() => { el.dataset.form = 'short' })")).toEqual([{ readWrites: true, hands: false }])
    // Its own definition in an interface is not a call.
    expect(afterLayoutCalls("  checkKept<T>(read: () => T | undefined): () => void;")).toEqual([])
  })

  it('every row that starts from a kept value confirms it through checkKept, or is listed with how it does', () => {
    const sources = files(WEB).map((f) => [relative(ROOT, f), readFileSync(f, 'utf8')] as const)
      .filter(([rel]) => rel !== 'web/src/components/common/kept-fit.ts')
    const takers = sources.filter(([, src]) => /\.takeKeptStart\(\)/.test(code(src)))
    const unconfirmed = takers.filter(([, src]) => !/\.checkKept\s*(?:<[^>]*>\s*)?\(/.test(code(src))).map(([rel]) => rel)
    expect(unconfirmed.sort(), 'confirm a kept start with checkKept (kept-fit.ts), the one step every kept row takes').toEqual(Object.keys(KEPT_CONFIRMED_ELSEWHERE).sort())
    const notAsListed = Object.keys(KEPT_CONFIRMED_ELSEWHERE).filter((rel) => {
      const src = sources.find(([r]) => r === rel)?.[1]
      return !src || !/\.standsAt\(/.test(code(src))
    })
    expect(notAsListed, 'a row listed as confirming its kept start elsewhere does it with standsAt').toEqual([])
    const hidden = sources.map(([rel, src]) => [rel, hiddenKeptSteps(src)] as const).filter(([, h]) => h.length > 0)
    expect(hidden, 'call takeKeptStart and checkKept on the handle (handle.checkKept(...)), never destructured or renamed: this ratchet reads only those calls').toEqual([])
  })

  it('sees a kept start\'s steps however they are reached', () => {
    expect(hiddenKeptSteps('if (kept.takeKeptStart()) stop = kept.checkKept(() => el.clientWidth, at)')).toEqual([])
    expect(hiddenKeptSteps("type K = Pick<KeptFitHandle<unknown>, 'checkKept'>\nk.handle.checkKept<number>(read)")).toEqual([])
    expect(hiddenKeptSteps('// kept-fit.ts checkKept, once the frame has laid it out\n/* takeKeptStart */')).toEqual([])
    expect(hiddenKeptSteps('const { takeKeptStart, checkKept } = useKeptFit(key)').length).toBe(2)
    expect(hiddenKeptSteps('const confirm = keeper.checkKept\nconfirm(read, write)').length).toBe(1)
    expect(hiddenKeptSteps('if (keeper.takeKeptStart) go()').length).toBe(1)
  })

  it('is called by its own name: no file imports it under another', () => {
    const aliased = files(WEB).filter((f) => /\bafterLayout\s+as\s+[A-Za-z_$]/.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))
    expect(aliased, 'import afterLayout by its name, so this ratchet reads its calls').toEqual([])
  })
})

describe('ResizeObserver callbacks that write layout wait a frame', () => {
  const found = writingCallbacks()

  it('none writes inside its callback unless listed as unable to change a watched box\'s size', () => {
    const over = Object.entries(found)
      .filter(([file, n]) => n > (SELF_ONLY[file]?.count ?? 0))
      .map(([file, n]) => `${file}: ${n} callback(s) write layout inside the observer's delivery`)
    expect(over, 'run the write on the next frame with frameLater (web/src/utils/frame-later.ts); a write that cannot change the size of any watched box may be listed in SELF_ONLY with why').toEqual([])
  })

  it('the list holds no entry the code no longer needs', () => {
    const stale = Object.entries(SELF_ONLY)
      .filter(([file, { count }]) => (found[file] ?? 0) < count)
      .map(([file, { count }]) => `${file}: listed ${count}, found ${found[file] ?? 0}`)
    expect(stale).toEqual([])
  })

  it('reads the callbacks it judges', () => {
    // Each shape a callback takes here, so a reader that saw nothing cannot pass everything.
    expect(writersIn("const ro = new ResizeObserver(() => { host.style.setProperty('--h', '1px') })")).toBe(1)
    expect(writersIn("const apply = () => { el.dataset.float = '' }\nconst ro = new ResizeObserver(apply)")).toBe(1)
    expect(writersIn("function fit(el) { el.style.height = '2px' }\nconst ro = new ResizeObserver((es) => { for (const e of es) fit(e.target) })")).toBe(1)
    expect(writersIn("const apply = () => { el.dataset.float = '' }\nconst later = frameLater(apply)\nconst ro = new ResizeObserver(later)")).toBe(0)
    expect(writersIn("const ro = new ResizeObserver(() => { requestAnimationFrame(() => { el.classList.add('x') }) })")).toBe(0)
    expect(writersIn("const frame = (fn: () => void) => { requestAnimationFrame(fn) }\nconst ro = new ResizeObserver(() => frame(() => { el.style.maxWidth = '1px' }))")).toBe(0)
    expect(writersIn("const ro = new ResizeObserver(() => setWide(el.clientWidth > 300))")).toBe(0)
    // A write beside an animation frame still counts; only what the frame holds waits.
    expect(writersIn("const ro = new ResizeObserver(() => { el.style.width = '1px'; requestAnimationFrame(() => {}) })")).toBe(1)
    expect(writersIn("const place = () => { el.style.bottom = '1px' }\nconst soon = () => { t = window.setTimeout(() => place(), 200) }\nconst ro = new ResizeObserver(soon)")).toBe(0)
    expect(writersIn("const ro = new ResizeObserver(() => { el.style.bottom = '1px'; setTimeout(() => {}, 0) })")).toBe(1)
    expect(writersIn("const ro = new ResizeObserver(() => { for (const p of parts) p.hidden = true })")).toBe(1)
    // Each hook's own `read`: the one before the observer, not the file's first.
    expect(writersIn("const read = () => { el.style.height = '1px' }\nconst later = frameLater(read)\nconst ro = new ResizeObserver(later)\nconst read = () => setOpen(true)\nconst ro2 = new ResizeObserver(read)")).toBe(0)
    expect(writersIn("const read = () => setOpen(true)\nconst ro = new ResizeObserver(read)\nconst read = () => { box.classList.add('x') }\nconst ro2 = new ResizeObserver(read)")).toBe(1)
  })
})

/**
 * The scroll keeper (web/src/hooks/useScrollAnchor.ts) writes inside its observer's delivery, through a
 * function from another file that the reading above does not follow (scroll-anchor-rows.ts edgeRoom): the
 * room for the row being read, a padding of its scroll BOX, which sits above the children it was told
 * about. A frame later the row would be drawn moved and then put back, so the write stays; what keeps the
 * delivery whole is that nobody observes that box's content box, the only box a padding changes
 * (2026-12-22 and 2026-12-23, the live Home page: the pane's box was left undelivered).
 */
describe('a scroll box the keeper may pad is observed by its border box', () => {
  /** A box found by the shared finders of a list's scroll box, and the name it is kept under. */
  const FOUND = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=[^;\n]*\b(?:scrollBoxOf|scrollerOf)\(/g
  /** Files that observe such a box with no size of it in mind (another observer kind), with why. */
  const NOT_A_SIZE: Record<string, string> = {}
  /** Observers of a keeper's box handed to them, not found: each named here, with the name it observes. */
  const HANDED: Record<string, string> = { 'web/src/hooks/useHeldInWindow.ts': 'box' }

  const bare = (src: string, name: string): string[] => [...code(src).matchAll(new RegExp(`\\.observe\\(\\s*${name.replace(/\$/g, '\\$')}\\s*\\)`, 'g'))].map((m) => m[0])

  it('the keeper still writes its room inside its observer, by a function this file does not read', () => {
    const src = readFileSync(join(WEB, 'hooks/useScrollAnchor.ts'), 'utf8')
    expect(src).toMatch(/new ResizeObserver\(\(\) => keep\(box, 'mark'\)\)/)
    expect(src).toMatch(/room\.(top|bottom)\.set\(box,/)
    expect(readFileSync(join(WEB, 'hooks/scroll-anchor-rows.ts'), 'utf8')).toMatch(/box\.style\[side\] = /)
  })

  it('no observer watches the content box of a box the shared finders gave it', () => {
    const found: string[] = []
    for (const file of files(WEB)) {
      const rel = relative(ROOT, file)
      if (rel in NOT_A_SIZE) continue
      const src = readFileSync(file, 'utf8')
      if (!/new\s+ResizeObserver\s*\(/.test(src)) continue
      const names = new Set([...code(src).matchAll(FOUND)].map((m) => m[1]!))
      if (HANDED[rel]) names.add(HANDED[rel]!)
      for (const name of names) for (const call of bare(src, name)) found.push(`${rel}: ${call}`)
    }
    expect(found, "observe it as `.observe(box, { box: 'border-box' })`: the keeper's room is a padding of that box, written inside an observer's delivery").toEqual([])
  })

  it('reads the calls it judges', () => {
    expect(bare("const box = scrollBoxOf(el)\nro.observe(box)", 'box')).toEqual(['.observe(box)'])
    expect(bare("ro.observe(box, { box: 'border-box' })", 'box')).toEqual([])
    expect(bare("mo.observe(box, { childList: true })", 'box')).toEqual([])
    expect([...code("const view = on ? scrollBoxOf(el) : null").matchAll(FOUND)].map((m) => m[1])).toEqual(['view'])
  })
})

