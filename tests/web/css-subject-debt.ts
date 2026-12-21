/**
 * What the two lists of rules a browser tries on every element are read with
 * (css-subject-keys.test.ts: a subject with no key; css-crowd-tag-subjects.test.ts: a subject keyed
 * by a tag most of a page is made of): the selectors of web/src's style sheets as the build ships
 * them, and the baseline a record run writes, which only ever loses entries.
 */
import fs from 'node:fs'
import path from 'node:path'
import { declaresNamespace, keySubject, sheetSelectors } from '../../web/css-subject-keys'
import { walk } from './css-scan'

const WEB = path.resolve(__dirname, '../../web')
const SRC = path.join(WEB, 'src')

/** highlights.css is never linked: utils/highlight-rules.ts installs a family's rules while one of its names is registered (highlight-rules-guard.test.ts). */
export const RUNTIME_SHEETS = new Set(['styles/highlights.css'])

/** The build takes list subjects apart only while vite.config.ts hands its style sheets to keyedSubjects, and checks that it did. */
const CONFIG = fs.readFileSync(path.join(WEB, 'vite.config.ts'), 'utf8')
export const BUILD_REWRITES = /const keyedSheets = keyedSubjects\(\{\s*under:\s*path\.resolve\(__dirname,\s*'src'\),\s*real:\s*fs\.realpathSync\s*\}\)/.test(CONFIG)
  && /css:\s*\{\s*postcss:\s*\{\s*plugins:\s*\[keyedSheets\b/.test(CONFIG) && /\bplugins:\s*\[.*\bkeyedSubjectsReach\(keyedSheets,/.test(CONFIG)

export interface Shipped { file: string; source: string; selector: string }
/**
 * Every selector of web/src's style sheets with the selector it was written as: `rewrite` as the
 * build's plugin makes it (a sheet that declares a namespace is left as written), else as written.
 */
export function shipped(rewrite: boolean): Shipped[] {
  const out: Shipped[] = []
  for (const file of walk(SRC, ['.css']).sort()) {
    const rel = path.relative(SRC, file)
    const css = fs.readFileSync(file, 'utf8')
    const taken = rewrite && !declaresNamespace(css)
    for (const s of sheetSelectors(css)) for (const selector of taken ? keySubject(s.selector) : [s.selector.trim()]) out.push({ file: rel, source: s.selector.trim(), selector })
  }
  return out
}

/** The selectors owed, sheet by sheet. */
export type Debt = Record<string, string[]>

/** `list` with one of each entry of `other` taken out: what `list` holds that `other` does not (entries counted, not just named). */
export function without(list: string[], other: string[]): string[] {
  const left = [...other]
  return list.filter((entry) => { const at = left.indexOf(entry); if (at < 0) return true; left.splice(at, 1); return false })
}

/**
 * The baseline a record run writes. An entry that is gone from the sheets leaves it. An entry the
 * sheets hold and the baseline does not stays out, so a record run cannot be the way a new
 * universal selector gets in unseen; `add` (CSS_UNIVERSAL_RECORD_ADD=1, said on purpose, with the
 * names printed) puts those in too.
 */
export function recorded(baseline: Debt, debt: Debt, add: boolean): { next: Debt; added: string[]; dropped: string[] } {
  const next: Debt = {}
  const added: string[] = []
  const dropped: string[] = []
  for (const file of [...new Set([...Object.keys(baseline), ...Object.keys(debt)])].sort((a, b) => a.localeCompare(b))) {
    const was = baseline[file] ?? []
    const now = debt[file] ?? []
    const fresh = without(now, was)
    added.push(...fresh.map((selector) => `${file}: ${selector}`))
    dropped.push(...without(was, now).map((selector) => `${file}: ${selector}`))
    const kept = (add ? now : without(now, fresh)).slice().sort()
    if (kept.length) next[file] = kept
  }
  return { next, added, dropped }
}
