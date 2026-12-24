/**
 * Under the pointer a quiet key's words turn `--fg` (standard.md, "Tokens", the accent row: "under
 * the pointer a key's words or icon turn `--fg`").
 *
 * 2026-12-24, the UI audit: 145 hover rules turn their words `--fg`. Eleven keys whose words rest in
 * `--fg-muted` went only as far as `--fg-secondary` (a tool run's toggle, a chat's context and route
 * toggles, a permission request's input toggle, a provenance chip's copy, the date picker's ghost
 * trigger, a change card's hide row, the mail page's sync line and twist): half the step, so the key
 * under the pointer read no darker than the plain words beside it.
 *
 * This reads every rule whose last compound ends in `:hover` and whose colour is `--fg-secondary`. It
 * fails when the same element's words rest in `--fg-muted`. The rules not moved yet are listed; a
 * listed rule that no longer breaks fails, so the list only shrinks.
 *
 * What it cannot see: a hover drawn by a parent's rule (`.row:hover .x`), and a resting colour the
 * element inherits or gets from another selector.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

/** `file: selector` of a rule still stopping at the half step, and why it is not moved. */
const NOT_MOVED: Record<string, string> = {
  'styles/org-threads.css: .org-thread-grip:hover': 'a thread row\'s drag grip: not moved yet',
}

const lastCompound = (selector: string) => selector.trim().split(/\s*[>+~]\s*|\s+/).pop() ?? ''
const colourOf = (decls: Decl[]) => {
  const d = decls.filter((x) => x.prop === 'color').pop()
  return d ? d.value.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim() : undefined
}
const atRest = (selector: string) => selector.replace(/:hover/g, '').replace(/:not\([^()]*(\([^()]*\))?[^()]*\)/g, '').replace(/:focus-visible|:active|:enabled/g, '').trim()

export function halfStepHovers(): string[] {
  const rules: { rel: string; decls: Decl[] }[] = []
  for (const file of walk(WEB_SRC, ['.css']).sort()) {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    const byRule = new Map<string, Decl[]>()
    for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) byRule.set(d.selectors.join(', '), [...(byRule.get(d.selectors.join(', ')) ?? []), d])
    for (const decls of byRule.values()) rules.push({ rel, decls })
  }
  // The colour each element's words rest in, by its whole selector.
  const rest = new Map<string, string>()
  for (const { decls } of rules) {
    const colour = colourOf(decls)
    if (!colour) continue
    for (const s of decls[0]!.selectors) if (!s.includes(':hover') && !rest.has(s.trim())) rest.set(s.trim(), colour)
  }
  const out: string[] = []
  for (const { rel, decls } of rules) {
    const hovers = decls[0]!.selectors.filter((s) => /:hover[^\s>+~]*$/.test(s.trim()) && !lastCompound(s).includes('::'))
    if (!hovers.length || colourOf(decls) !== 'var(--fg-secondary)') continue
    if (!hovers.some((s) => rest.get(atRest(s)) === 'var(--fg-muted)')) continue
    out.push(`${rel}: ${hovers.map((s) => s.trim()).join(', ')}`)
  }
  return out
}

describe('under the pointer a quiet key\'s words turn --fg', () => {
  const found = halfStepHovers()

  it('no key resting in --fg-muted stops at --fg-secondary under the pointer', () => {
    expect(found.filter((k) => !(k in NOT_MOVED)), 'Turn the words var(--fg) under the pointer').toEqual([])
  })

  it.each(Object.keys(NOT_MOVED))('%s still stops at the half step', (key) => {
    expect(found, `${key} turns --fg now, or is gone: take it off the list`).toContain(key)
  })

  it('reads a hover\'s element at rest', () => {
    expect(atRest('.tool-run-toggle:hover:not(:disabled)')).toBe('.tool-run-toggle')
    expect(atRest('.provenance-details > summary:hover')).toBe('.provenance-details > summary')
    expect(lastCompound('.change-card .change-card-hide-row:hover')).toBe('.change-card-hide-row:hover')
  })
})
