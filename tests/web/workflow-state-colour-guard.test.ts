/**
 * A workflow draws a state in one colour wherever it draws it: done is the success green, failed
 * the warning, running the accent (the card's counts and meter, the task dots, the stage icons
 * and the stage meter).
 *
 * 2026-12-26, the UI audit: the card's small meter filled its done part with the accent, beside
 * a count that writes "running" in the accent, over task dots and a stage meter that draw done in
 * green.
 *
 * What this reads (web/src style sheets; css-scan.ts): every rule whose last class is a
 * workflow's (`wf-`) and ends in a state's name (`-done`, `--done`, `-failed`, `-error`,
 * `-running`), and the colour or fill it sets.
 *
 * What it cannot see: a state drawn by a class with another name (`wf-gnode-completed` greys a
 * finished node's name), and a colour a script sets.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walk, scanCss, type Decl } from './css-scan'

const ROOT = join(__dirname, '..', '..')
const WEB = join(ROOT, 'web', 'src')

const STATE = /\.wf-[a-z0-9-]*?-{1,2}(done|failed|error|running)$/
/** The token a state is drawn in; on a fill of that token the words take its `--on-` colour. */
const TOKEN: Record<string, string> = { done: '--success', failed: '--warning', error: '--warning', running: '--accent' }

export function stateColourFaults(decls: Decl[]): string[] {
  const out: string[] = []
  for (const d of decls) {
    if (!/^(color|background|background-color)$/.test(d.prop)) continue
    for (const s of d.selectors) {
      const state = STATE.exec(s)?.[1]
      if (!state) continue
      const token = TOKEN[state]!
      const onFill = d.prop === 'color' && d.value === `var(--on-${token.slice(2)})`
      if (!d.value.includes(`var(${token})`) && !onFill) out.push(`${d.file}:${d.line}: ${s} { ${d.prop}: ${d.value} } is not ${token}`)
    }
  }
  return out
}

describe('a workflow draws a state in one colour', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    const read = (css: string) => stateColourFaults(scanCss('x.css', css))
    expect(read('.wf-card-meter-done { background: var(--accent); }')).toHaveLength(1)
    expect(read('.wf-card-meter-done { background: var(--success); }')).toEqual([])
    expect(read('.wf-stage-icon--failed { color: var(--on-warning); background: var(--warning); }')).toEqual([])
    expect(read('.wf-task-dot-running { color: var(--success); }')).toHaveLength(1)
    expect(read('.wf-stage-meter-running { background: repeating-linear-gradient(-45deg, var(--accent) 0 4px, color-mix(in srgb, var(--accent) 55%, var(--bg)) 4px 8px); }')).toEqual([])
    // No colour set, another family's class: not read.
    expect(read('.wf-card-count-done { min-width: 0; } .task-row-done { color: var(--fg-muted); }')).toEqual([])
  })

  it('no workflow rule in web/src draws a state in another colour', () => {
    const decls = walk(WEB, ['.css']).flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
    const seen = decls.filter((d) => /^(color|background|background-color)$/.test(d.prop) && d.selectors.some((s) => STATE.test(s)))
    expect(seen.length, 'the scan sees the rules it guards').toBeGreaterThanOrEqual(10)
    expect(stateColourFaults(decls), 'done is --success, failed --warning, running --accent').toEqual([])
  })
})
