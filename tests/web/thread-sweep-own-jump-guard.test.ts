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
    expect(hook).toMatch(/\breveal\(t\)/)
    expect(hook).toMatch(/scrollCardToTop\(root\.current, id\)/)
    const list = readFileSync(join(ORG, 'OrgThreads.tsx'), 'utf8')
    expect(list).toMatch(/useThreadSweep\(\{[^}]*\breveal: showCard\b/)
    expect(list).toMatch(/useFocusedThread\(owner\?\.id, all, rootRef, showCard\)/)
  })
})

describe('the numbers beside the options', () => {
  const css = code(readFileSync(join(STYLES, 'thread-sweep.css'), 'utf8'))
  const row = readFileSync(join(ORG, 'OrgInlineAnswer.tsx'), 'utf8')

  it('are counted over the options the number keys press', () => {
    expect(SWEEP_OPTION).toBe('.org-answer-options > .btn')
    expect(css).toContain('.org-thread[data-sweep-at]:focus .org-answer-options .org-answer-option-n::before { counter-increment: sweep-option; content: counter(sweep-option); }')
    // The options AskOptions draws are exactly that selector's, each with one room for its number, only with the switch on.
    expect(row).toMatch(/<div className="org-answer-options"[^>]*>\s*\{ordered\.map\(\(o\) => \(\s*<button[\s\S]*?className=\{`btn btn-sm/)
    expect(row.match(/org-answer-option-n/g)).toHaveLength(1)
    expect(row).toMatch(/\{sweep && <span className="org-answer-option-n" aria-hidden="true" \/>\}/)
  })

  it('show only on the card that has the sweep\'s focus', () => {
    expect(readFileSync(join(STYLES, 'inline-answer.css'), 'utf8')).toMatch(/\.org-answer-option-n \{ display: none; \}/)
    const shown = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1]!.trim()).filter((sel) => sel.includes('.org-answer-option-n'))
    expect(shown.length).toBeGreaterThan(0)
    for (const sel of shown) expect(sel.startsWith('.org-thread[data-sweep-at]:focus ')).toBe(true)
  })

  it('cannot move to the option\'s own pseudo-elements: both are taken', () => {
    // The day one of these rules goes, the span can go too (the fixes brief of 2026-12-15, N1).
    expect(readFileSync(join(__dirname, '../../web/src/components/actions/ask-card.css'), 'utf8')).toMatch(/\.org-answer-options \.btn\[data-detail\]::before \{\s*content: attr\(data-detail\)/)
    expect(readFileSync(join(STYLES, 'inline-answer.css'), 'utf8')).toMatch(/\.org-answer-options \.btn\[data-recommended\]::after \{ content: 'Recommended'/)
  })
})
