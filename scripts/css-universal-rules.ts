/**
 * Lists the selectors of a set of style sheets whose subject (rightmost compound) names no id,
 * class, attribute or tag: the rules a browser tries on every element it styles
 * (web/css-subject-keys.ts says why).
 *
 *   bun scripts/css-universal-rules.ts <dir or .css file>... [--json] [--all]
 *
 * A directory is read for every .css file under it (the build: dist/web/static; the sources:
 * web/src). Prints the totals, the count per file and per shape, then each selector with its file.
 * --json prints the same as one object. --all lists the keyed selectors too.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { sheetSelectors, subjectKey } from '../web/css-subject-keys'

const args = process.argv.slice(2)
const json = args.includes('--json')
const all = args.includes('--all')
const roots = args.filter((a) => !a.startsWith('--'))
if (roots.length === 0) { console.error('usage: bun scripts/css-universal-rules.ts <dir or .css file>... [--json] [--all]'); process.exit(2) }

function cssFiles(p: string): string[] {
  if (!statSync(p).isDirectory()) return p.endsWith('.css') ? [p] : []
  return readdirSync(p).sort().flatMap((f) => (f === 'node_modules' ? [] : cssFiles(path.join(p, f))))
}

interface Row { file: string; selector: string; subject: string; shape: string; ownBucket: string; blinkBucket: string; keyed: boolean; tagOnly?: string; at: string[] }
const rows: Row[] = []
for (const root of roots) {
  const base = statSync(root).isDirectory() ? root : path.dirname(root)
  for (const file of cssFiles(root)) {
    for (const s of sheetSelectors(readFileSync(file, 'utf8'))) {
      const k = subjectKey(s.selector)
      rows.push({ file: path.relative(base, file), selector: s.selector, subject: k.subject, shape: k.shape, ownBucket: k.ownBucket, blinkBucket: k.blinkBucket, keyed: k.keyed, ...(k.tagOnly ? { tagOnly: k.tagOnly } : {}), at: s.at })
    }
  }
}

// Tried on every element by an engine that reads the subject's own simple selectors only (WebKit
// before 311212@main), and by one that also looks inside a one-argument :is()/:where() (Blink).
const universal = rows.filter((r) => r.ownBucket === 'universal')
const blinkUniversal = rows.filter((r) => r.blinkBucket === 'universal')
const count = <T>(list: T[], key: (t: T) => string): Array<[string, number]> => {
  const m = new Map<string, number>()
  for (const t of list) m.set(key(t), (m.get(key(t)) ?? 0) + 1)
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}
const summary = {
  selectors: rows.length,
  universal: universal.length,
  distinctUniversal: new Set(universal.map((r) => r.selector)).size,
  blinkUniversal: blinkUniversal.length,
  distinctBlinkUniversal: new Set(blinkUniversal.map((r) => r.selector)).size,
  byShape: count(universal, (r) => r.shape),
  byFile: count(universal, (r) => r.file),
  // Rules keyed by a tag alone are tried on every element of that tag.
  tagOnly: count(rows.filter((r) => r.tagOnly), (r) => r.tagOnly!),
}
if (json) {
  console.log(JSON.stringify({ ...summary, list: (all ? rows : universal) }, null, 1))
} else {
  console.log(`selectors ${summary.selectors}; tried on every element (the subject names no id, class, attribute or tag and is in no pseudo-class bucket): ${summary.universal} (${summary.distinctUniversal} distinct); of them also by Blink, which looks inside a one-argument :is() or :where(): ${summary.blinkUniversal} (${summary.distinctBlinkUniversal} distinct)`)
  console.log('\nby shape of the subject:')
  for (const [k, n] of summary.byShape) console.log(`  ${String(n).padStart(5)}  ${k}`)
  console.log('\nby file:')
  for (const [k, n] of summary.byFile) console.log(`  ${String(n).padStart(5)}  ${k}`)
  console.log('\nkeyed by a tag alone (tried on every element of that tag):')
  for (const [k, n] of summary.tagOnly) console.log(`  ${String(n).padStart(5)}  ${k}`)
  console.log('\nselectors:')
  for (const r of all ? rows : universal) console.log(`  ${r.file} | ${r.blinkBucket === 'universal' ? 'every engine' : `not Blink (${r.blinkBucket})`} | ${r.at.length ? r.at.join(' ') + ' ' : ''}${r.selector}`)
}
