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
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '../..')
const WEB = join(ROOT, 'web/src')

/** Files whose callbacks write inside the delivery without changing any watched box's size, with how many. */
const SELF_ONLY: Record<string, { count: number; why: string }> = {
  'web/src/hooks/useRoomAbove.ts': { count: 1, why: 'a variable on the composer box that only its popovers read, as their max-height' },
  'web/src/components/org/TopThread.tsx': { count: 1, why: 'data-clipped on the observed blocks, which draws a mask and moves nothing' },
  'web/src/utils/strip-edges.ts': { count: 1, why: 'data-strip-more on the strip, which draws a mask and moves nothing' },
  'web/src/components/org/thread-card-boxes-sight.ts': { count: 1, why: 'data-more on the compact card\'s boxes, which draws their end fade and moves nothing' },
  'web/src/components/sessions/cut-cue.ts': { count: 1, why: 'data-cut on the observed rows, which only shows a chevron inside them' },
  'web/src/components/common/useShiftClickGuard.ts': { count: 1, why: 'data-settling, which changes opacity only' },
  'web/src/components/org/thread-focus.ts': { count: 1, why: 'a scroll margin and a scroll into view, no size' },
  'web/src/hooks/useSheetInHost.ts': { count: 1, why: 'variables on the sheet, an absolutely placed box inside the observed host' },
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

/** A file's code without its comments (roughly: a `//` after a quote or a colon is kept). */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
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

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p)
  }
  return out
}

/** The text from `start` to the bracket that closes the one at `open` (skipping strings and comments roughly). */
function balanced(src: string, open: number): string {
  const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' }
  const stack: string[] = []
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      for (i++; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++
      continue
    }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); if (i < 0) break; i++; continue }
    if (pairs[c]) stack.push(pairs[c])
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return src.slice(open, i + 1) }
  }
  return src.slice(open)
}

/** The nearest match of `re` before `before` (a hook's own `apply`, not another hook's), else the first. */
function nearest(re: RegExp, src: string, before: number): RegExpExecArray | null {
  const g = new RegExp(re.source, 'g')
  let best: RegExpExecArray | null = null
  let first: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = g.exec(src))) {
    first ??= m
    if (m.index < before) best = m
  }
  return best ?? first
}

/** The source of the function a callback names, defined in the same file (the one nearest before `before`). */
function definition(src: string, name: string, before = src.length): string | null {
  const decl = nearest(new RegExp(`function\\s+${name}\\s*\\(`), src, before)
  const bound = nearest(new RegExp(`(?:const|let|var)\\s+${name}\\s*(?::[^=]+)?=\\s*(?:async\\s+)?`), src, before)
  // Of the two kinds of definition, the one nearest before the observer; else the earlier one.
  const rank = (m: RegExpExecArray | null) => (m ? (m.index < before ? m.index : -1 - (src.length - m.index)) : -Infinity)
  if (decl && rank(decl) > rank(bound)) {
    const params = balanced(src, decl.index + decl[0].length - 1)
    const open = src.indexOf('{', decl.index + decl[0].length - 1 + params.length)
    return open < 0 ? null : src.slice(decl.index, open) + balanced(src, open)
  }
  const m = bound
  if (!m) return null
  let at = m.index + m[0].length
  if (src[at] === '(') {
    // An arrow's parameters, then its body; or a call (`frameLater(apply)`, `useCallback(...)`).
    const params = balanced(src, at)
    const arrow = /^\s*(?::[^=]*?)?=>\s*/.exec(src.slice(at + params.length))
    if (!arrow) return src.slice(m.index, at) + params
    at += params.length + arrow[0].length
  } else {
    const ident = /^[A-Za-z_$][\w$.]*\s*/.exec(src.slice(at))
    if (!ident) return null
    at += ident[0].length
    const arrow = /^=>\s*/.exec(src.slice(at))
    if (arrow) at += arrow[0].length
    else if (src[at] === '(') return src.slice(m.index, at) + balanced(src, at)
    else return null
  }
  if (src[at] === '{' || src[at] === '(') return src.slice(m.index, at) + balanced(src, at)
  const stop = src.indexOf('\n', at)
  return src.slice(m.index, stop < 0 ? undefined : stop)
}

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
function withCalls(src: string, body: string, before: number, depth = 2): string {
  const own = undeferred(src, body, before)
  if (depth === 0) return own
  let out = own
  const seen = new Set<string>()
  for (const m of own.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[1]
    if (seen.has(name) || /^(if|for|while|switch|return|function|catch|typeof|new)$/.test(name)) continue
    seen.add(name)
    const def = definition(src, name, before)
    if (def && !own.includes(def)) out += '\n' + withCalls(src, def, before, depth - 1)
  }
  return out
}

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

/** The arguments of a call, split at its top-level commas (`args` without its parentheses). */
function topLevelArgs(args: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < args.length; i++) {
    const c = args[i]
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < args.length && args[i] !== c; i++) if (args[i] === '\\') i++
      continue
    }
    if (c === '/' && args[i + 1] === '/') { while (i < args.length && args[i] !== '\n') i++; continue }
    if (c === '/' && args[i + 1] === '*') { i = args.indexOf('*/', i + 2); if (i < 0) break; i++; continue }
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (c === ',' && depth === 0) { out.push(args.slice(from, i)); from = i + 1 }
  }
  const last = args.slice(from)
  if (last.trim()) out.push(last)
  return out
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
