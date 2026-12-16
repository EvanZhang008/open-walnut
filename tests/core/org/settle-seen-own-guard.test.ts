/**
 * Guard: every way Walnut closes one of his cards by itself (a close with a `settled` reason: the
 * settled rule, the day-old close of a done card, the close of a completed task's cards, and any new
 * one) is found here from the source and named with what it rests on:
 *   - his having seen the answer ('seen'): it goes through settleVerdict, whose rule 3 asks the one
 *     "he reacted to this card" check (thread-settle.ts reactedOnCard, gated by threads_settle_seen_own:
 *     with it on, only his words on or about the card count);
 *   - nothing on it for him ('done'): it asks the one "nothing waits on him" check (waitsOnHim);
 *   - both, at his press ('both', the Organize key's close): it asks closeStay, which asks that no reply
 *     on it is unseen (organize/guards.ts unseenOn), waitsOnHim, and owesHim.
 * A new reason, or a new function writing such a close (a declaration or an arrow, its reason a literal
 * or a variable), fails until it is listed and goes through its check; so does a new caller of
 * settleVerdict that lets a node's own close through (DOORS: closeSettles).
 * (The wider ratchets: tests/core/org/thread-settle-ratchet.test.ts counts every close and known mark;
 * tests/core/org/node-close-doors.test.ts every door a close goes through.)
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../../..')

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...sources(rel)) } else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(rel)
  }
  return out
}
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** Code only: comment lines out, so a rule's words that name a close are no close. */
const code = (text: string): string => text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
/** A top-level function's start: a declaration, or a const bound to an arrow or a function expression (review r1 M4). */
const START = /^(?:export )?(?:(?:async )?function\*? (\w+)|(?:const|let) (\w+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|\w+\s*=>))/
/** Top-level functions, each to the next; the text before the first one is '?'. */
const functions = (text: string): Array<{ name: string; body: string }> =>
  text.split(/\n(?=(?:export )?(?:async )?function|(?:export )?(?:const|let) \w+)/).map((body) => {
    const m = START.exec(body)
    return { name: m?.[1] ?? m?.[2] ?? '?', body }
  })
/** A close by Walnut written in place: a `closed` object carrying a `settled` reason, a literal or a variable (review r1 M3). */
const WRITES_CLOSE = /\bclosed: \{[^}]*\bsettled: /

/** Each reason a close by Walnut may carry, and what it rests on. */
const REASONS: Record<string, 'seen' | 'done' | 'both'> = { chat: 'seen', day: 'done', complete: 'done', organize: 'both' }

/** Each function that writes a close by Walnut with a reason (itself, or through the two writers below), and what it rests on. */
const WRITERS: Record<string, 'seen' | 'done' | 'both'> = {
  'src/core/org/organize/close.action.ts closeFile': 'both',
  'src/core/org/thread-settle.ts settleFile': 'seen',
  'src/core/org/thread-settle.ts doneDayFile': 'done',
  'src/core/org/thread-complete-close.ts completeCloseFile': 'done',
}
/**
 * Each function that lets a node's own close through without his reaction (it writes no `settled`
 * reason: the node's close carries its own), and what it rests on (review r1 m6). Found as every
 * caller of settleVerdict but the writers above.
 */
const DOORS: Record<string, 'seen'> = {
  'src/core/org/thread-settle.ts closeSettles': 'seen',
}
/** The functions that build such a close; only the writers above call them. */
const BUILDER_NAMES = ['settledThread', 'completeClosedThread', 'organizeClosed']
const BUILDERS = new RegExp(`\\b(?:${BUILDER_NAMES.join('|')})\\(`)

/** Every function of `files` (path, code) that writes such a close, as `<path> <function>`. */
function closeWriters(files: Array<[string, string]>): string[] {
  const found = new Set<string>()
  for (const [rel, text] of files) {
    if (!BUILDERS.test(text) && !WRITES_CLOSE.test(text)) continue
    for (const f of functions(text)) {
      if (BUILDER_NAMES.includes(f.name)) continue
      if (BUILDERS.test(f.body) || WRITES_CLOSE.test(f.body)) found.add(`${rel} ${f.name}`)
    }
  }
  return [...found].sort()
}
const srcFiles = (): Array<[string, string]> => sources('src').map((rel) => [rel, code(read(rel))])

describe('every close Walnut makes by itself goes through its check', () => {
  it('every reason a close by Walnut carries is listed with what it rests on', () => {
    const model = read('src/core/org/threads-model.ts')
    const union = /export type ThreadSettled = ([^;]+);/.exec(model)?.[1] ?? ''
    expect(union.match(/'(\w+)'/g)?.map((x) => x.slice(1, -1)).sort()).toEqual(Object.keys(REASONS).sort())
  })

  it('every function that writes one is listed, and goes through the check its reason rests on', () => {
    expect(closeWriters(srcFiles())).toEqual(Object.keys(WRITERS).sort())
    for (const [key, kind] of Object.entries(WRITERS)) {
      const [rel, name] = key.split(' ')
      const body = functions(code(read(rel))).find((f) => f.name === name)!.body
      if (kind === 'seen') expect(body, key).toMatch(/\bsettleVerdict\(/)
      else if (kind === 'both') expect(body, key).toMatch(/\bcloseStay\(/)
      else expect(body, key).toMatch(/\bwaitsOnHim\(|\bcompleteCloseVerdict\(/)
    }
    // A completed task's cards: its verdict asks waitsOnHim (thread-settle-ratchet.test.ts reads the same).
    expect(read('src/core/org/thread-complete-close.ts')).toMatch(/export function completeCloseVerdict[\s\S]*?const waits = waitsOnHim\(t, file, opts\)/)
    // The Organize key's close: its verdict asks that nothing on the card is unseen, waitsOnHim, and owesHim.
    const stay = functions(code(read('src/core/org/organize/close.action.ts'))).find((f) => f.name === 'closeStay')!.body
    for (const check of [/\bunseenOn\(/, /\bwaitsOnHim\(/, /\bowesHim\(/]) expect(stay, 'closeStay').toMatch(check)
    // Only these writers build such a close.
    for (const rel of sources('src')) {
      for (const f of functions(code(read(rel)))) {
        if (!BUILDERS.test(f.body) || BUILDER_NAMES.includes(f.name)) continue
        expect(WRITERS[`${rel} ${f.name}`], `${rel} ${f.name}`).toBeDefined()
      }
    }
  })

  it('a new close written with its reason in a variable, in a file that builds none, is found (review r1 M3)', () => {
    const late = code(['/** A new close. */', 'export function settleLate(t: OrgThread, at: string, why: ThreadSettled): OrgThread {',
      "  return { ...t, closed: { how: 'acked', at, by: 'agent', settled: why } };", '}'].join('\n'))
    expect(closeWriters([...srcFiles(), ['src/core/org/thread-settle-late.ts', late]])).toContain('src/core/org/thread-settle-late.ts settleLate')
  })

  it('a new close written as an arrow function after a listed writer is its own function, not the writer\'s body (review r1 M4)', () => {
    const rel = 'src/core/org/thread-settle.ts'
    const late = `${code(read(rel))}\nexport const settleLate = (t: OrgThread, at: string): OrgThread => settledThread(t, at, at, 'day');\n`
    const found = closeWriters([[rel, late]])
    expect(found).toContain(`${rel} settleLate`)
    expect(found).not.toEqual(Object.keys(WRITERS).filter((k) => k.startsWith(rel)).sort())
    // Nor does a builder call outside any function hide: it is found under '?' and is listed nowhere.
    expect(closeWriters([[rel, `${code(read(rel))}\nexport const LATE = [settledThread(x, a, a)];\n`]])).toContain(`${rel} ?`)
  })

  it('every door that lets a node\'s own close through on the settled rule is listed, and goes through it', () => {
    const found: Record<string, true> = {}
    for (const rel of sources('src')) {
      const text = code(read(rel))
      if (!/\bsettleVerdict\(/.test(text)) continue
      for (const f of functions(text)) {
        if (f.name === 'settleVerdict' || WRITERS[`${rel} ${f.name}`]) continue
        if (/\bsettleVerdict\(/.test(f.body)) found[`${rel} ${f.name}`] = true
      }
    }
    expect(Object.keys(found).sort()).toEqual(Object.keys(DOORS).sort())
    // closeSettles: the settled switch, then the rule's verdict on the card itself (its rule 3 the gated seen check).
    const door = functions(code(read('src/core/org/thread-settle.ts'))).find((f) => f.name === 'closeSettles')!.body
    expect(door).toMatch(/return settleNow\(\) && settleVerdict\(t, file, \{[^}]*\}\)\.closes;/)
    // The node's own close asks it before its reaction check (threads-model.ts patch close).
    expect(code(read('src/core/org/threads-model.ts'))).toMatch(/!closeSettles\(file, cur, at\)\) checkClose\(/)
  })

  it('the settled rule\'s seen check is the one "he reacted to this card" reader, gated by threads_settle_seen_own', () => {
    const rule = code(read('src/core/org/thread-settle.ts'))
    const verdict = functions(rule).find((f) => f.name === 'settleVerdict')!.body
    // The switch is read in the rule, and with it on, an answer not read on the card keeps it, as does an unread summary.
    expect(verdict).toMatch(/const ownOnly = settleSeenOwnNow\(\);/)
    expect(verdict).toMatch(/if \(reactedOnCard\(x, presentAt\(\[\.\.\.his, \.\.\.x\.messages\], seenFrom\(a\), awayMs\)\)\) continue;\n\s*if \(why\) return stay\(why\);\n\s*if \(ownOnly\) return stay\('not_seen_on_card'\);/)
    // A summary the node wrote in reply to his act (actsOnly, QA r31) in that turn is no news; any other needs his mark.
    expect(verdict).toMatch(/if \(ownOnly && !actTurn && !\(t\.known\?\.at && t\.known\.at >= s\)\) return stay\('not_seen_on_card'\);/)
    expect(verdict).toMatch(/const waits = waitsOnHim\(t, file, opts\)/)
    // reactedOnCard reuses the card's own reading of his reaction (thread-view.ts exchangesOf `known`), never a copy.
    // His act on the card (a thanks, its mark: threads-model.ts actMarked) reads as his reaction too where the reply
    // under it holds nothing new for him, with the switch on (QA r31; review r31 r1, B3).
    expect(functions(rule).find((f) => f.name === 'reactedOnCard')!.body).toMatch(/return x\.known \|\| actAnswered\(x, present\);/)
    expect(functions(rule).find((f) => f.name === 'actsOnly')!.body).toMatch(/return x\.messages\.length > 0 && x\.messages\.every\(actMarked\);/)
    expect(rule).toMatch(/import \{ settleSeenOwnNow \} from '\.\/settle-seen-switch\.js';/)
    expect(read('src/core/org/settle-seen-switch.ts')).toMatch(/const seenOwnFlag = experimentCache\('threads_settle_seen_own'\);/)
    // Every settle pass reads the switch fresh; every config change sets it.
    expect(read('src/core/org/thread-settle-run.ts')).toMatch(/await settleSeenOwnOn\(\);/)
    expect(read('src/core/user-status-sync.ts')).toMatch(/setSettleSeenOwn\(experimentalEnabled\(flags, 'threads_settle_seen_own'\)\)/)
  })
})
