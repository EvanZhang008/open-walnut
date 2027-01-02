/**
 * Two rules of the Threads sweep (experiment threads_sweep) that a later edit could undo without any
 * behaviour test noticing at once:
 *
 *  1. The sweep's jump is its own list's. `askThreadFocus` (web/src/components/org/thread-focus.ts)
 *     is a request EVERY view of the node takes: the card above a chat switches to the thread and
 *     rings it, the Org page opens its side panel, another list of the node scrolls. No file of the
 *     sweep may call it or read its asks; the list hands the sweep its own reveal instead.
 *  2. The number beside an option is counted over the options the number keys press: one room per
 *     option inside the keys' own selector (SWEEP_OPTION). It is a span AskOptions draws with the
 *     switch on, because the option's own pseudo-elements are taken: `::before` is its line of why
 *     (ask-card.css) and `::after` says "Recommended" (inline-answer.css).
 *
 * The sweep's files are found by name, so a new one is held to the same rules.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SWEEP_OPTION } from '../../web/src/components/org/thread-sweep-frame'
import { callsNamed } from '../helpers/source-calls'

const ORG = join(__dirname, '../../web/src/components/org')
const STYLES = join(__dirname, '../../web/src/styles')
const sweepFiles = readdirSync(ORG).filter((f) => /^(thread-sweep|ThreadSweep|useThreadSweep)/.test(f))
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('the sweep jumps in its own list only', () => {
  it('finds the sweep\'s files', () => {
    expect(sweepFiles).toEqual(expect.arrayContaining(['ThreadSweepBar.tsx', 'thread-sweep-frame.tsx', 'thread-sweep-page-model.ts', 'thread-sweep-stuck.ts', 'useThreadSweep.ts']))
  })

  it('none of them asks every view of the node for a thread, or takes such an ask', () => {
    const global = /\b(askThreadFocus|useFocusedThread|takeThreadFocus|threadFocusAsk|useThreadFocusTick)\b/
    const hits = sweepFiles.filter((f) => global.test(code(readFileSync(join(ORG, f), 'utf8'))))
    expect(hits).toEqual([])
  })

  it('the jump reveals through the list and scrolls its own root', () => {
    const hook = code(readFileSync(join(ORG, 'useThreadSweep.ts'), 'utf8'))
    expect(hook).toMatch(/\breveal\(t, id\)/)
    expect(hook).toMatch(/scrollCardToTop\(root\.current, id, true\)/)
    const list = readFileSync(join(ORG, 'OrgThreads.tsx'), 'utf8')
    // The whole call: what else it is given may hold braces of its own.
    const calls = callsNamed(list, ['useThreadSweep'], 'OrgThreads.tsx')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(/\breveal: \(t, stop\) => showCard\(t, undefined, stop\)/)
    // What every view is asked for goes through that same reveal, in the list's own root. What else the call is given (the card an id names now) is its own matter.
    const asked = callsNamed(list, ['useFocusedThread'], 'OrgThreads.tsx')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/^useFocusedThread\(owner\?\.id, all, rootRef, showCard[,)]/)
  })
})

describe('the numbers beside the options', () => {
  const css = code(readFileSync(join(STYLES, 'thread-sweep.css'), 'utf8'))
  const row = readFileSync(join(ORG, 'ask-options.tsx'), 'utf8')

  it('are the places of the options the number keys press', () => {
    // `.light-option`: the same keys on the lighter card (light-options.tsx); a row of a tick list has a box, no number, and no number presses it.
    expect(SWEEP_OPTION).toBe('.org-answer-options > :is(.btn, .light-option:not(.is-tick))')
    expect(css).toContain(':is(.org-thread, .thread-time-item)[data-sweep-room] .org-answer-options .org-answer-option-n::before { content: attr(data-n); }')
    // The options AskOptions draws are exactly that selector's, each with one room for its number, only with the switch on.
    expect(row).toMatch(/<div className=\{`org-answer-options[^>]*>\s*\{ordered\.map\(\(o, i\) => \(\s*<button[\s\S]*?className=\{light \? `light-option[^\n]*? : `btn btn-sm/)
    expect(row.match(/org-answer-option-n/g)).toHaveLength(1)
    expect(row).toMatch(/\{sweep && <span className="org-answer-option-n" data-n=\{i \+ 1\} aria-hidden="true" \/>\}/)
  })

  it('show only on the card that has the sweep\'s focus', () => {
    expect(readFileSync(join(STYLES, 'inline-answer.css'), 'utf8')).toMatch(/\.org-answer-option-n \{ display: none; \}/)
    const shown = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1]!.trim()).filter((sel) => sel.includes('.org-answer-option-n'))
    expect(shown.length).toBeGreaterThan(0)
    for (const sel of shown) expect(sel).toMatch(/^:is\(\.org-thread, \.thread-time-item\)\[data-sweep-(?:at|room)\]/)
    // Seen only with the focus; their room is the card's own until the sweep jumps on (thread-sweep-frame.tsx SWEEP_ROOM), so no press moves a card (2026-12-20 and 2026-12-23).
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1]!.trim(), body: m[2]! }))
    for (const r of rules.filter((x) => x.sel.includes('.org-answer-option-n') && /visibility:\s*visible/.test(x.body))) expect(r.sel.startsWith(':is(.org-thread, .thread-time-item)[data-sweep-at]:focus ')).toBe(true)
    expect(rules.find((r) => r.sel === ':is(.org-thread, .thread-time-item)[data-sweep-room] .org-answer-options .org-answer-option-n')?.body).toMatch(/visibility:\s*hidden/)
  })

  it('the sweep\'s own lines and numbers take their room by the card\'s own mark, never by the focus or the mark that leaves with it', () => {
    // A rule that takes room by :focus drops it at the press of a key elsewhere (the focus leaves at
    // pointerdown) and moves every row below in the middle of that press, so the release meets no key.
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1]!.trim(), body: m[2]! }))
    const roomByFocus = rules.filter((r) => /:focus|data-sweep-at/.test(r.sel) && /(^|[;{\s])(display|content|flex(-[a-z]+)?|grid(-[a-z]+)?|(margin|padding|border|inset)(-[a-z]+)*|(min-|max-)?(height|width)|line-height|font(-size)?|(row-|column-)?gap|position|top|bottom)\s*:/.test(r.body))
    expect(roomByFocus.map((r) => r.sel)).toEqual([])
  })

  it('cannot move to the option\'s own pseudo-elements: both are taken', () => {
    // The day one of these rules goes, the span can go too (the fixes brief of 2026-12-15, N1).
    expect(readFileSync(join(__dirname, '../../web/src/components/actions/ask-card.css'), 'utf8')).toMatch(/\.org-answer-options \.btn\[data-detail\]::before \{\s*content: attr\(data-detail\)/)
    expect(readFileSync(join(STYLES, 'inline-answer.css'), 'utf8')).toMatch(/\.org-answer-options \.btn\[data-recommended\]::after \{ content: 'Recommended'/)
  })
})
