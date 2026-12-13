/**
 * Guard: every way Walnut closes one of his cards by itself (a close with a `settled` reason: the
 * settled rule, the day-old close of a done card, the close of a completed task's cards, and any new
 * one) is found here from the source and named with what it rests on:
 *   - his having seen the answer ('seen'): it goes through settleVerdict, whose rule 3 asks the one
 *     "he reacted to this card" check (thread-settle.ts reactedOnCard, gated by threads_settle_seen_own:
 *     with it on, only his words on or about the card count);
 *   - nothing on it for him ('done'): it asks the one "nothing waits on him" check (waitsOnHim).
 * A new reason, or a new function writing such a close, fails until it is listed and goes through its check.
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
/** Top-level functions, each to the next. */
const functions = (text: string): Array<{ name: string; body: string }> =>
  text.split(/\n(?=(?:export )?(?:async )?function )/).map((body) => ({ name: /function (\w+)/.exec(body)?.[1] ?? '?', body }))

/** Each reason a close by Walnut may carry, and what it rests on. */
const REASONS: Record<string, 'seen' | 'done'> = { chat: 'seen', day: 'done', complete: 'done' }

/** Each function that writes a close by Walnut with a reason (itself, or through the two writers below), and what it rests on. */
const WRITERS: Record<string, 'seen' | 'done'> = {
  'src/core/org/thread-settle.ts settleFile': 'seen',
  'src/core/org/thread-settle.ts doneDayFile': 'done',
  'src/core/org/thread-complete-close.ts completeCloseFile': 'done',
}
/** The two functions that build such a close; only the writers above call them. */
const BUILDERS = /\b(?:settledThread|completeClosedThread)\(/

describe('every close Walnut makes by itself goes through its check', () => {
  it('every reason a close by Walnut carries is listed with what it rests on', () => {
    const model = read('src/core/org/threads-model.ts')
    const union = /export type ThreadSettled = ([^;]+);/.exec(model)?.[1] ?? ''
    expect(union.match(/'(\w+)'/g)?.map((x) => x.slice(1, -1)).sort()).toEqual(Object.keys(REASONS).sort())
  })

  it('every function that writes one is listed, and goes through the check its reason rests on', () => {
    const found: Record<string, true> = {}
    for (const rel of sources('src')) {
      const text = code(read(rel))
      if (!BUILDERS.test(text) && !/\bsettled: '/.test(text)) continue
      for (const f of functions(text)) {
        if (f.name === 'settledThread' || f.name === 'completeClosedThread') continue
        if (BUILDERS.test(f.body) || /\bclosed: \{[^}]*\bsettled: /.test(f.body)) found[`${rel} ${f.name}`] = true
      }
    }
    expect(Object.keys(found).sort()).toEqual(Object.keys(WRITERS).sort())
    for (const [key, kind] of Object.entries(WRITERS)) {
      const [rel, name] = key.split(' ')
      const body = functions(code(read(rel))).find((f) => f.name === name)!.body
      if (kind === 'seen') expect(body, key).toMatch(/\bsettleVerdict\(/)
      else expect(body, key).toMatch(/\bwaitsOnHim\(|\bcompleteCloseVerdict\(/)
    }
    // A completed task's cards: its verdict asks waitsOnHim (thread-settle-ratchet.test.ts reads the same).
    expect(read('src/core/org/thread-complete-close.ts')).toMatch(/export function completeCloseVerdict[\s\S]*?const waits = waitsOnHim\(t, file, opts\)/)
    // Only these writers build such a close.
    for (const rel of sources('src')) {
      for (const f of functions(code(read(rel)))) {
        if (!BUILDERS.test(f.body) || f.name === 'settledThread' || f.name === 'completeClosedThread') continue
        expect(WRITERS[`${rel} ${f.name}`], `${rel} ${f.name}`).toBeDefined()
      }
    }
  })

  it('the settled rule\'s seen check is the one "he reacted to this card" reader, gated by threads_settle_seen_own', () => {
    const rule = code(read('src/core/org/thread-settle.ts'))
    const verdict = functions(rule).find((f) => f.name === 'settleVerdict')!.body
    // The switch is read in the rule, and with it on, an answer not read on the card keeps it, as does an unread summary.
    expect(verdict).toMatch(/const ownOnly = settleSeenOwnNow\(\);/)
    expect(verdict).toMatch(/if \(reactedOnCard\(x\)\) continue;\n\s*if \(why\) return stay\(why\);\n\s*if \(ownOnly\) return stay\('not_seen_on_card'\);/)
    expect(verdict).toMatch(/if \(ownOnly && !\(t\.known\?\.at && t\.known\.at >= s\)\) return stay\('not_seen_on_card'\);/)
    expect(verdict).toMatch(/const waits = waitsOnHim\(t, file, opts\)/)
    // reactedOnCard reuses the card's own reading of his reaction (thread-view.ts exchangesOf `known`), never a copy.
    expect(functions(rule).find((f) => f.name === 'reactedOnCard')!.body).toMatch(/return x\.known;/)
    expect(rule).toMatch(/import \{ settleSeenOwnNow \} from '\.\/settle-seen-switch\.js';/)
    expect(read('src/core/org/settle-seen-switch.ts')).toMatch(/const seenOwnFlag = experimentCache\('threads_settle_seen_own'\);/)
    // Every settle pass reads the switch fresh; every config change sets it.
    expect(read('src/core/org/thread-settle-run.ts')).toMatch(/await settleSeenOwnOn\(\);/)
    expect(read('src/core/user-status-sync.ts')).toMatch(/setSettleSeenOwn\(experimentalEnabled\(flags, 'threads_settle_seen_own'\)\)/)
  })
})
