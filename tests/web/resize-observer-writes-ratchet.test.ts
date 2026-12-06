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
