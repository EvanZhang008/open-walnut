/**
 * An effect with no deps array runs after every commit of its component. A state setter it
 * calls with nothing in front of it draws the component again, even when the value is the one
 * the state already holds: React skips such an update up front only while the component has no
 * other update pending, and right after a commit it often still has one, so it renders the
 * component to find out (every other commit, measured). On 2026-11-29 the task panel's
 * `setOverrideRowDrawn((was) => (was === drawn ? was : drawn))` turned 20 agent status writes
 * into 30 task panel draws (app-responsiveness-budget.spec.ts allows 22).
 *
 * The members are found from the source: every `useEffect(() => { ... })` and
 * `useLayoutEffect(() => { ... })` in web/src with no deps array, and in it every call of a
 * setter the same file takes from `useState` or `useReducer`. A call is fine behind a check
 * (`if (held !== next) setHeld(next)`), inside a callback, or after an early `return` of the
 * effect; a call that starts a statement of the effect body itself, with no return before it,
 * is an offender.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../../web/src')

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
  })
}

/** The text with comments and quoted strings blanked (same length, newlines kept). */
function blank(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    const two = text.slice(i, i + 2)
    let end = -1
    if (two === '//') end = text.indexOf('\n', i)
    else if (two === '/*') end = text.indexOf('*/', i + 2) + 2
    else if (c === '"' || c === "'") {
      let j = i + 1
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1
      end = j + 1
    }
    if (end <= i) { out += c; i += 1; continue }
    out += text.slice(i, end).replace(/[^\n]/g, ' ')
    i = end
  }
  return out
}

const EFFECT = /\buse(?:Layout)?Effect\(\s*\(\)\s*=>\s*\{/g
const SETTER = /const\s*\[\s*\w*\s*,\s*(\w+)\s*\]\s*=\s*(?:React\.)?use(?:State|Reducer)\b/g

/** Every unguarded setter call in an every-commit effect, as `<line>: <setter>`. */
function unguardedSetters(source: string): string[] {
  // Most files hold no state or no effect: skip them before the slow blanking pass.
  if (!/\buse(?:State|Reducer)\b/.test(source) || !/Effect\(\s*\(\)\s*=>\s*\{/.test(source)) return []
  const text = blank(source)
  const setters = new Set([...text.matchAll(SETTER)].map((m) => m[1]!))
  if (setters.size === 0) return []
  const out: string[] = []
  for (const m of text.matchAll(EFFECT)) {
    const open = m.index! + m[0].length - 1
    // Walk the body once: brace and paren depth, the statement starts at depth 0, returns.
    let braces = 0
    let parens = 0
    let close = -1
    let returned = false
    const found: number[] = []
    let stmtStart = true
    for (let j = open; j < text.length; j += 1) {
      const c = text[j]!
      if (c === '{') { braces += 1; if (braces === 1) stmtStart = true; continue }
      if (c === '}') { braces -= 1; if (braces === 0) { close = j; break } if (braces === 1 && parens === 0) stmtStart = true; continue }
      if (c === '(' || c === '[') { parens += 1; stmtStart = false; continue }
      if (c === ')' || c === ']') { parens -= 1; continue }
      if (/\s/.test(c)) continue
      if (braces === 1 && parens === 0) {
        if (c === ';') { stmtStart = true; continue }
        const word = /^\w+/.exec(text.slice(j))?.[0]
        if (word === 'return') returned = true
        if (stmtStart && word && setters.has(word) && /^\s*\(/.test(text.slice(j + word.length)) && !returned) found.push(j)
        if (word) j += word.length - 1
      } else if (braces > 1 && parens === 0 && /^return\b/.test(text.slice(j))) {
        // A return inside an `if { ... }` block of the effect itself is an early return too.
        returned = true
      }
      stmtStart = false
    }
    if (close < 0) continue
    // A deps array (`}, [a, b])`) means it runs only when those change.
    if (!/^\s*\)/.test(text.slice(close + 1))) continue
    for (const at of found) out.push(`${text.slice(0, at).split('\n').length}: ${/^\w+/.exec(text.slice(at))![0]}`)
  }
  return out
}

describe('effects that run after every commit', () => {
  it('never call a state setter without a check in front of it', () => {
    const offenders = files(ROOT).flatMap((f) => unguardedSetters(fs.readFileSync(f, 'utf8'))
      .map((w) => `${path.relative(ROOT, f)}:${w}`))
    expect(offenders).toEqual([])
  })

  it('finds the every-commit effects of the task panel (the file this was written for)', () => {
    const text = blank(fs.readFileSync(path.join(ROOT, 'components/tasks/TodoPanel.tsx'), 'utf8'))
    expect([...text.matchAll(EFFECT)].length).toBeGreaterThan(5)
    expect(text).toMatch(/setOverrideRowDrawn/)
  })

  it('catches the shape it was written for, and not a checked call, a callback, a guard or a deps array', () => {
    const src = (body: string, deps = '') => [
      'function Panel() {',
      '  const [held, setHeld] = useState(false);',
      '  const [, dispatch] = useReducer(reduce, 0);',
      `  useLayoutEffect(() => {${body}}${deps});`,
      '}',
    ].join('\n')
    expect(unguardedSetters(src('\n    const next = read();\n    setHeld((was) => (was === next ? was : next));\n  '))).toEqual(['6: setHeld'])
    expect(unguardedSetters(src(' dispatch({ type: "x" }); '))).toEqual(['4: dispatch'])
    expect(unguardedSetters(src(' const next = read(); if (held !== next) setHeld(next); '))).toEqual([])
    expect(unguardedSetters(src(' const f = requestAnimationFrame(() => setHeld(true)); return () => cancelAnimationFrame(f); '))).toEqual([])
    expect(unguardedSetters(src(' if (!ready) return; setHeld(true); '))).toEqual([])
    expect(unguardedSetters(src(' if (!ready) { return; } setHeld(true); '))).toEqual([])
    expect(unguardedSetters(src(' setHeld(true); ', ', [ready]'))).toEqual([])
    // A string or comment that reads like a call is not one.
    expect(unguardedSetters(src(' log("setHeld(true)"); // setHeld(false)\n'))).toEqual([])
  })
})
