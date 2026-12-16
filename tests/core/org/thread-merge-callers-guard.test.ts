/**
 * Guard, the class "a merge takes words off the kept card" (src/core/org/thread-merge-carry.ts): every
 * caller of mergeThreads under src/ is listed with the carry it asks, read from the source, so a new
 * caller fails here until someone says which it is, an aliased import or a bare reference too. The
 * carry kinds:
 *  - `asks`: it passes `carry: true` (the moving card's summary always carried); `never`: `carry: false`;
 *  - `passes`: it passes its own caller's options on, or its caller's carry, conditionally (the carry its caller asked);
 *  - `default`: no carry option: carried with threads_merge_lossless on unless the merge is his own
 *    (his hand or `userWords`); two cards the node opened always carry. With none carried the kept
 *    card stays exactly as it was; only the moving card's summary is not brought.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments, literalEnd } from '../../helpers/source-literals.js'

const ROOT = path.resolve(__dirname, '../../..')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}

/** The text of a call's arguments from the `(` at `open`, strings and patterns skipped as the language reads them. */
function argsAt(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const end = literalEnd(src, i)
    if (end > 0) { i = end - 1; continue }
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

type Carry = 'asks' | 'passes' | 'never' | 'default' | 'unclear' | 'reference'
/** The carry a call's arguments ask, read exactly: a conditional pass-through is the caller's, `carry: false` asks none. */
export function carryOf(args: string): Carry {
  const a = args.trim()
  if (/\.\.\.\(\s*[\w$.]+\.carry\s*\?\s*\{\s*carry\s*:\s*true\s*\}\s*:\s*\{\s*\}\s*\)/.test(a)) return 'passes'
  const said = [...a.matchAll(/\bcarry\s*:\s*([^,}\s]+)/g)].map((m) => m[1])
  if (said.length === 1 && said[0] === 'true') return 'asks'
  if (said.length === 1 && said[0] === 'false') return 'never'
  if (said.length || /\bcarry\b/.test(a)) return 'unclear'
  // The options argument is the caller's own, passed on as it is.
  if (/,\s*opts\s*$/.test(a)) return 'passes'
  return 'default'
}

/** The names mergeThreads goes by in a file: its own, and any alias an import or a destructuring gives it. */
function namesIn(src: string): string[] {
  const out = new Set(['mergeThreads'])
  for (const m of src.matchAll(/\bmergeThreads\s+as\s+([\w$]+)/g)) out.add(m[1]!)
  for (const m of src.matchAll(/\{[^{}]*\bmergeThreads\s*:\s*([\w$]+)[^{}]*\}\s*=/g)) out.add(m[1]!)
  return [...out]
}

/** Each use of mergeThreads under `src`: a call with the carry it asks, or a bare reference (`reference`), keyed `file#n`. */
function usesIn(f: string, raw: string): Record<string, Carry> {
  const src = blankComments(raw)
  const out: Record<string, Carry> = {}
  let n = 0
  for (const name of namesIn(src)) {
    for (const m of src.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\b`, 'g'))) {
      const i = m.index!
      const before = src.slice(Math.max(0, i - 40), i)
      const after = src.slice(i + name.length)
      // Its definition, an import or export specifier, an alias declaration: not a use.
      if (/function\s+$/.test(before) || /^\s*(?:as\b|:)/.test(after) || /\bas\s+$/.test(before) || /\bimport\s*\{[^}]*$/.test(src.slice(Math.max(0, i - 400), i))) continue
      const open = /^\s*\(/.exec(after)
      out[`${f}#${++n}`] = open ? carryOf(argsAt(src, i + name.length + open[0].length - 1)) : 'reference'
    }
  }
  return out
}

/** `file#n` (its n-th call, in source order) with the carry it asks and who merges. */
const LISTED: Record<string, [Carry, string]> = {
  'src/core/org/organize/merge.action.ts#1': ['asks', 'applyMerge: his Apply of a merge Organize proposed, run dry under the lock and held to the three rules before the store makes it'],
  'src/core/org/reply-card-stop.ts#1': ['default', 'a session\'s card line merge, tried on a copy before the reply ends; his words (userWords) make it his own'],
  'src/core/org/thread-answered-check.ts#1': ['default', 'Walnut folds two messages one answer answered into one thread'],
  'src/core/org/thread-audit-merge.ts#1': ['asks', 'losesNothing: the trial of Walnut\'s own merge, which carries'],
  'src/core/org/thread-audit-rules.ts#1': ['default', 'the trial of a repeat finding\'s merge, to tell the node whether it goes through'],
  'src/core/org/thread-join-check.ts#1': ['default', 'a message filed as its own thread joins the thread it was asked into'],
  'src/core/org/thread-join-due.ts#1': ['default', 'a join remembered earlier, made once its target no longer waits'],
  'src/core/org/thread-one-reply.ts#1': ['default', 'threads one reply answered at once fold into the oldest'],
  'src/core/org/thread-tree-merge.ts#1': ['passes', 'a merge across the node\'s tree, with the options of its caller'],
  'src/core/org/threads-model.ts#1': ['default', 'a quoted message\'s one-message thread moves under the thread it quotes (no summary of its own)'],
  'src/core/org/threads-model.ts#2': ['default', 'the trial of the merge the other way before a refusal names it (thread-merge-way.ts): this merge\'s own options spread with trial set, its result never written'],
  'src/core/org/threads-model.ts#3': ['default', 'the trial of the merge that states one decision before the join refusal names it: this merge\'s own options spread with trial set, its result never written'],
  'src/core/org/threads-model.ts#4': ['default', 'splitMessageInto: the thread a split made in this write, one message and no summary'],
  'src/core/org/threads-store.ts#1': ['passes', 'the store\'s merge: carry only when its caller asked it (Walnut\'s auto merge)'],
  'src/core/sessions/status-thread-title.ts#1': ['default', 'a status answer\'s merge line'],
}

describe('every caller of mergeThreads is classed by the carry it asks', () => {
  it('lists each call under src/ with its carry', () => {
    const found: Record<string, Carry> = {}
    for (const f of walk('src')) {
      const raw = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (raw.includes('mergeThreads')) Object.assign(found, usesIn(f, raw))
    }
    const listed = Object.fromEntries(Object.entries(LISTED).map(([k, [c]]) => [k, c]))
    expect(found, 'a new or moved mergeThreads call: say which carry it asks (thread-merge-carry.ts) and list it here').toEqual(listed)
  })
})

describe('the guard reads a call exactly', () => {
  it('tells a pass-through from a carry asked, false from true, and finds an alias and a bare reference', () => {
    expect(carryOf('f, a, b, by, at, { carry: true }')).toBe('asks')
    expect(carryOf('f, a, b, by, at, { carry: false }')).toBe('never')
    expect(carryOf('f, a, b, by, at, { ...(opts.carry ? { carry: true } : {}) }')).toBe('passes')
    expect(carryOf('f, a, b, by, at, { carry: want }')).toBe('unclear')
    expect(carryOf('f, a, b, by, at, opts')).toBe('passes')
    expect(carryOf('f, a, b, by, at')).toBe('default')
    const src = "import { mergeThreads as join } from './threads-model.js';\nconst x = join(f, a, b, by, at, { carry: true });\nconst g = mergeThreads;\n"
    expect(usesIn('src/x.ts', src)).toEqual({ 'src/x.ts#1': 'reference', 'src/x.ts#2': 'asks' })
  })
})
