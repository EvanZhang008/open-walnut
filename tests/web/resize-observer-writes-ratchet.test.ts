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
 * that name before it in the same file), leaves out what it hands to requestAnimationFrame, frameLater
 * or a same-file helper that waits a frame, adds the same-file functions it calls (two calls deep),
 * and fails on a new one that writes a style, a CSS variable, a class, an attribute or `hidden`. It
 * does not follow imports or functions passed in as arguments, and it counts writers per file, so a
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
  'web/src/components/org/TopThread.tsx': { count: 1, why: 'data-clipped on the observed blocks, which draws a mask and moves nothing' },
  'web/src/components/org/TopThreadRow.tsx': { count: 1, why: 'data-fit on the observed row, which shows or hides parts inside it: the row is one line tall and as wide as its column whatever it holds (min-width 0 up to the panel)' },
  'web/src/utils/strip-edges.ts': { count: 1, why: 'data-strip-more on the strip, which draws a mask and moves nothing' },
  'web/src/components/org/thread-card-boxes-sight.ts': { count: 1, why: 'data-more on the compact card\'s boxes, which draws their end fade and moves nothing' },
  'web/src/components/sessions/cut-cue.ts': { count: 1, why: 'data-cut on the observed rows, which only shows a chevron inside them' },
  'web/src/components/common/useShiftClickGuard.ts': { count: 1, why: 'data-settling, which changes opacity only' },
  'web/src/components/org/thread-focus.ts': { count: 1, why: 'a scroll margin and a scroll into view, no size' },
  'web/src/hooks/useSheetInHost.ts': { count: 1, why: 'variables on the sheet, an absolutely placed box inside the observed host' },
  'web/src/components/org/ThreadListBar.tsx': { count: 1, why: 'data-narrow on the row, from the width of a mark inside it that has no height: the write changes the row\'s height and never the mark\'s size; the row\'s height is read from a second mark one box deeper, delivered in the same pass, and the view is watched by its border box' },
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
  if (name === 'requestAnimationFrame' || name === 'frameLater') return true
  const def = definition(src, name, before)
  return !!def && /^[^=]*=\s*(?:\([^)]*\)|[\w$]+)\s*(?::[^=]*)?=>[\s\S]*requestAnimationFrame\(/.test(def) && /\bfn\b|\bcb\b|\bwork\b|\bthen\b/.test(def.slice(0, def.indexOf('=>')))
}

/** `body` without what it hands to something that waits a frame: that part runs after the delivery. */
function undeferred(src: string, body: string, before: number): string {
  let out = ''
  let i = 0
  const re = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g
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
    expect(writersIn("const ro = new ResizeObserver(() => { for (const p of parts) p.hidden = true })")).toBe(1)
    // Each hook's own `read`: the one before the observer, not the file's first.
    expect(writersIn("const read = () => { el.style.height = '1px' }\nconst later = frameLater(read)\nconst ro = new ResizeObserver(later)\nconst read = () => setOpen(true)\nconst ro2 = new ResizeObserver(read)")).toBe(0)
    expect(writersIn("const read = () => setOpen(true)\nconst ro = new ResizeObserver(read)\nconst read = () => { box.classList.add('x') }\nconst ro2 = new ResizeObserver(read)")).toBe(1)
  })
})
