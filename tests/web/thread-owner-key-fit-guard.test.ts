/**
 * A card head's "From <task below>" (PoppedThreadCard.tsx, org-thread-from): the task's name is a key
 * (org-thread-owner) that opens the task. Where the line has no room, the name gives way letter by
 * letter inside its own key, never whole. An ellipsis on the line itself replaced the key entirely
 * ("From ..."), and WebKit then drew no pointer target for it: a key that looked live and took no
 * press (2026-12-20, thread-reply-stays.spec.ts "his Acknowledge of one box" red in WebKit only;
 * Chromium still hit the key under the ellipsis).
 *
 * So, read from every style sheet:
 *  - the key itself cuts (min-width 0, overflow hidden, an ellipsis, one line), on every card head,
 *    not only in one list;
 *  - the head's from line lays its pieces out as a flex row, so the key is a flex item that can
 *    shrink; no rule turns that line back into an inline line (display other than flex, or a
 *    text-align, which only an inline line reads);
 *  - the key is still the line's direct child in the card, so the selector reaches it.
 */
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scanCss, walk, type Decl } from './css-scan'

const WEB = join(__dirname, '../../web/src')
const decls: Decl[] = walk(join(WEB, 'styles'), ['.css']).flatMap((f) => scanCss(relative(WEB, f), readFileSync(f, 'utf8')))

/** Declarations of `prop` in rules whose selector list has one selector matching `re`. */
const on = (re: RegExp, prop: string) => decls.filter((d) => d.prop === prop && d.selectors.some((s) => re.test(s)))
/** The key in a card head's from line, on every card (a selector scoped to one list does not count). */
const KEY = /^\.ask-card-title > \.org-thread-from > \.org-thread-link$/
/** The from line of a card head, any rule (scoped or not). */
const LINE_ANY = /\.ask-card-title(?::has\([^)]*\))? > \.org-thread-from$/

describe('the task-below key on a card head gives way inside itself, never whole', () => {
  it('the key itself cuts: min-width 0, overflow hidden, an ellipsis, one line', () => {
    const want: Record<string, string> = { 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }
    const got = Object.fromEntries(Object.keys(want).map((p) => [p, on(KEY, p).map((d) => d.value).at(-1)]))
    expect(got).toEqual(want)
  })

  it('the head\'s from line is a flex row, and no rule makes it an inline line again', () => {
    const shows = on(LINE_ANY, 'display')
    expect(shows.length, 'a rule gives the from line its display').toBeGreaterThan(0)
    const notFlex = shows.filter((d) => !/^(inline-)?flex$/.test(d.value)).map((d) => `${d.file}:${d.line} display: ${d.value}`)
    const aligned = on(LINE_ANY, 'text-align').map((d) => `${d.file}:${d.line} text-align: ${d.value}`)
    expect([...notFlex, ...aligned]).toEqual([])
    expect(on(LINE_ANY, 'justify-content').map((d) => d.value), 'its pieces at its right end').toContain('flex-end')
  })

  it('the key is the line\'s direct child in the card, so the rule reaches it', () => {
    const src = readFileSync(join(WEB, 'components/org/PoppedThreadCard.tsx'), 'utf8')
    const line = /<span className="org-thread-from"[^>]*>([\s\S]*?)<\/span>\s*\n\s*(?:<ThreadIdMark|\);)/.exec(src)?.[1] ?? ''
    // Every owner key of the line (the live one and the name of a task gone) is a plain .org-thread-link of the line.
    const keys = [...line.matchAll(/<(button|span)[^>]*data-testid="org-thread-owner"[^>]*>/g)].map((m) => m[0])
    expect(keys.length).toBe(2)
    expect(keys.filter((k) => !/className="org-thread-link(?: is-gone)?"/.test(k))).toEqual([])
  })
})
