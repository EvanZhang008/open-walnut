/**
 * What runs after each `await` in a piece of code, up to a check that the link is still up: the
 * scanner behind the channel's two ratchets (tests/core/session-channel/leader-open-after-await-ratchet.test.ts
 * and host-alive-after-await-ratchet.test.ts). It reads lines, with comments and strings blanked; it
 * does not parse the language. What it takes for a check, a guard and an effect is the caller's.
 *
 * From each wait it walks the lines that can run after it, to the end of the function the wait is in:
 *   - the rest of the wait's own line after a `;`, or after the `if (...)` condition the wait sits in;
 *   - a check line (`if (!open) return`) ends the walk, unless it sits in a block opened after the wait
 *     (it does not cover what follows that block);
 *   - a guard line (`if (reader.alive && ...)`) covers its own statement or block, which is skipped;
 *   - an `else` that belongs to the `if` the wait is inside is skipped (it never runs after the wait);
 *   - a `catch` of the `try` the wait is inside is skipped too, though it runs exactly when the wait
 *     throws, the link perhaps gone then: what a catch may do is the caller's to hold (the host
 *     ratchet holds each catch of HostChannel to failing its own reader, a log, or nothing);
 *   - any other `else`, and every `finally`, is walked;
 *   - the body of a function nested inside is skipped (its waits are walked on their own);
 *   - the first effect found is the finding; a line with the next wait ends the walk after its effects
 *     are checked (an apply awaited right after a turn counts).
 * A loop's way back to its header is not followed.
 */

/** `text` with comments and string contents blanked, newlines kept (offsets and lines stay). */
export function codeOf(text: string): string {
  const out = text.split('')
  const blank = (i: number) => { if (out[i] !== '\n') out[i] = ' ' }
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') blank(i++); continue }
    if (c === '/' && n === '*') { const end = text.indexOf('*/', i + 2); const stop = end < 0 ? text.length : end + 2; while (i < stop) blank(i++); continue }
    if (c === '\'' || c === '"' || c === '`') {
      i++
      while (i < text.length && text[i] !== c) { if (text[i] === '\\') blank(i++); if (c !== '`' || text[i] !== '\n') blank(i++); else i++ }
      i++
      continue
    }
    i++
  }
  return out.join('')
}

/** The block opened by the `{` at `open`: its end offset (after the `}`). */
export function blockEnd(code: string, open: number): number {
  let d = 0
  for (let j = open; j < code.length; j++) {
    if (code[j] === '{') d++
    else if (code[j] === '}' && --d === 0) return j + 1
  }
  throw new Error(`no end of the block at ${open}`)
}

export interface ScanRules {
  /** What must not run once the link is gone. */
  effects: RegExp[]
  /** A line that stops the work once the link is gone (`if (!open) return`). */
  checks: RegExp[]
  /** A line whose statement or block runs only while the link is up (`if (reader.alive && ...)`). */
  guards?: RegExp[]
  /** Calls whose answer says the link is up: `const x = await this.f(...)` then `if (!x) return` is a check. */
  aliveCalls?: string[]
}

export interface Wait { line: number; text: string; fn: string; effect: string | null }

/** A function body: its `{` offset, its first and last line, and the line that opens it. */
interface Body { open: number; first: number; last: number; head: string }

const AWAIT = /(?<![.\w])await\b/

export class AfterAwaitScan {
  readonly code: string
  private readonly lines: string[]
  private readonly codeLines: string[]
  /** Brace depth at the start of each line (index 0 is line 1). */
  private readonly depthAt: number[]

  constructor(readonly text: string) {
    this.code = codeOf(text)
    this.lines = text.split('\n')
    this.codeLines = this.code.split('\n')
    this.depthAt = []
    let d = 0
    for (const l of this.codeLines) {
      this.depthAt.push(d)
      for (const ch of l) { if (ch === '{') d++; else if (ch === '}') d-- }
    }
  }

  lineOf(pos: number): number { return this.code.slice(0, pos).split('\n').length }

  /** The body opened at `open` (a `{` offset). */
  body(open: number): Body {
    const first = this.lineOf(open)
    return { open, first, last: this.lineOf(blockEnd(this.code, open) - 1), head: this.lines[first - 1]!.trim() }
  }

  /** The bodies of the functions in [from, to) whose opening line matches `re`, each opened at the last `{` of that line. */
  bodiesOn(from: number, to: number, re: RegExp): Body[] {
    const out: Body[] = []
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
    for (const m of this.code.slice(from, to).matchAll(g)) {
      const at = from + m.index
      const eol = this.code.indexOf('\n', at)
      const open = this.code.lastIndexOf('{', eol < 0 ? this.code.length : eol)
      if (open < at) throw new Error(`no body opens on the line of ${JSON.stringify(m[0])} at ${this.lineOf(at)}`)
      out.push(this.body(open))
    }
    return out
  }

  /** Lines in [first, last] with an `await` that are in none of `bodies`. */
  waitsOutside(first: number, last: number, bodies: Body[]): string[] {
    const out: string[] = []
    for (let l = first; l <= last; l++) {
      if (AWAIT.test(this.codeLines[l - 1]!) && !bodies.some((b) => l > b.first && l <= b.last)) out.push(`${l}: ${this.lines[l - 1]!.trim()}`)
    }
    return out
  }

  /** Each wait in `bodies` and the first effect that can run after it before a check (null: none). */
  waits(bodies: Body[], rules: ScanRules): Wait[] {
    const out: Wait[] = []
    for (const b of bodies) {
      const inner = bodies.filter((o) => o !== b && o.first >= b.first && o.last <= b.last && (o.first > b.first || o.last < b.last))
      const inInner = (l: number) => inner.some((o) => l > o.first && l <= o.last)
      for (let l = b.first; l <= b.last; l++) {
        const c = this.codeLines[l - 1]!
        if (l === b.first ? !AWAIT.test(c.slice(c.lastIndexOf('{') + 1)) : !AWAIT.test(c) || inInner(l)) continue
        out.push({ line: l, text: this.lines[l - 1]!.trim(), fn: b.head, effect: this.after(l, b.last, rules, inInner) })
      }
    }
    return out
  }

  private effectOn(l: number, part: string, rules: ScanRules): string | null {
    return rules.effects.some((re) => re.test(part)) ? `${l}: ${this.lines[l - 1]!.trim()}` : null
  }

  /** The first effect after the wait on line `w`, to line `last`, before a check (null: none). */
  private after(w: number, last: number, rules: ScanRules, inInner: (l: number) => boolean): string | null {
    const own = this.codeLines[w - 1]!
    if (rules.checks.some((re) => re.test(own))) return null
    const rest = restAfterWait(own)
    if (rest && this.effectOn(w, rest, rules)) return this.effectOn(w, rest, rules)
    const checks = [...rules.checks]
    const named = own.match(/(?:const|let)\s+(\w+)\s*=\s*await\s+(?:this\.)?(\w+)\(/)
    if (named && rules.aliveCalls?.includes(named[2]!)) checks.push(new RegExp(`if \\(!${named[1]}\\) return\\b`))
    const base = this.depthAt[w - 1]!
    const ownIf = /^\s*if \(/.test(own)
    let low = base
    let lastWasWait = true
    let guarded = false
    for (let k = w + 1; k <= last; k++) {
      if (inInner(k)) continue
      const c = this.codeLines[k - 1]!
      if (c.trim() === '') continue
      const lead = (c.match(/^\s*(\}\s*)*/)?.[0].match(/\}/g) ?? []).length
      const depth = this.depthAt[k - 1]! - lead
      const branch = /^\s*(\}\s*)?(else|catch)\b/.exec(c)
      // An else or catch of the if or try the wait is inside (its `}` closes the wait's block, or the
      // wait was the if's own one-line branch just before it): the else never runs after the wait;
      // the catch runs when it throws, and is held by the caller (header).
      // (The else of a guard runs when the link may be gone: walked.)
      if (branch && !(guarded && branch[2] === 'else') && (depth < low || (lastWasWait && ownIf && depth === base))) {
        // A one-line branch with no block: only its line.
        if (/\{\s*$/.test(c)) k = this.lineOf(blockEnd(this.code, this.code.lastIndexOf('{', this.offsetOf(k + 1) - 1)) - 1)
        lastWasWait = false
        continue
      }
      guarded = false
      low = Math.min(low, depth)
      if (checks.some((re) => re.test(c)) && depth <= low) return null
      if (rules.guards?.some((re) => re.test(c))) {
        // Its statement, or its block, runs only while the link is up.
        if (/\{\s*$/.test(c)) k = this.lineOf(blockEnd(this.code, this.code.lastIndexOf('{', this.offsetOf(k + 1) - 1)) - 1)
        guarded = true
        lastWasWait = false
        continue
      }
      const effect = this.effectOn(k, c, rules)
      if (effect) return effect
      if (AWAIT.test(c)) return null
      lastWasWait = false
    }
    return null
  }

  /** Offset of the start of line `l`. */
  private offsetOf(l: number): number {
    let at = 0
    for (let i = 1; i < l; i++) at = this.code.indexOf('\n', at) + 1
    return at
  }
}

/**
 * What runs after the wait on its own line: after a `;` that ends the wait's statement, or the
 * statement of the `if (...)` whose condition the wait sits in. Null: nothing.
 */
function restAfterWait(line: string): string | null {
  const at = line.search(AWAIT)
  let d = 0
  for (let j = at; j < line.length; j++) {
    const ch = line[j]
    if (ch === '(' || ch === '[' || ch === '{') d++
    else if (ch === ')' || ch === ']' || ch === '}') {
      d--
      // The wait's condition closed: what follows is the if's statement.
      if (d < 0 && /^\s*if \(/.test(line) && line.slice(0, at).lastIndexOf('if (') >= 0 && closesIf(line, j)) return line.slice(j + 1)
    } else if (ch === ';' && d <= 0) return line.slice(j + 1)
  }
  return null
}

/** Does the `)` at `j` close the line's leading `if (`? */
function closesIf(line: string, j: number): boolean {
  const start = line.indexOf('if (') + 3
  let d = 0
  for (let i = start; i <= j; i++) {
    if (line[i] === '(') d++
    else if (line[i] === ')' && --d === 0) return i === j
  }
  return false
}
