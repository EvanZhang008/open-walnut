/**
 * The key that confirms a destructive step is the solid red confirm (standard.md, the key family:
 * `.btn-danger` is "a destructive action", the red label on the plain key; "with `.btn-primary` the
 * solid red confirm (Yes, delete)").
 *
 * 2026-12-09, the UI audit: seventeen confirms drew the solid red key ("Delete this routine?  Cancel
 * Delete") and six drew the red label on a grey key, the look of the first step, so the key that
 * really does it read weaker than in the next confirm (the user, 2026-11-23: "why they are not even
 * consistent").
 *
 * What this reads (web/src, plugin-store, examples/plugins; key-row-scan.ts): every key whose words
 * are only a dismissal, and the destructive keys that are its direct siblings (the same parent
 * element or fragment) and stand AFTER it in the source (confirm-key-order-guard.test.ts keeps a
 * confirm's dismissal first, so such a key is the one that goes ahead). It must be the solid
 * confirm: `btn-primary btn-danger`, or a Settings key's `danger-confirm`.
 * Left alone: a destructive key with no dismissal before it (the first step: a row's Delete, a
 * bar's Delete); a key nested deeper than the dismissal or in another arm of a choice; a confirm of
 * a step that destroys nothing (the blue main key); and ALLOWED, with its reason.
 * The suggestion card picks red by the op: its list of destructive ops must equal the server's.
 *
 * What it cannot see: a destructive key drawn by a component or a class of its own; a confirm whose
 * dismissal is not a dismissal word; a red submit that stands BEFORE its Cancel (the inline form of
 * settings/sections/PasswordsSection.tsx, "Remove": listed by confirm-key-order-guard.test.ts); a
 * destructive step asked through the shared confirm dialog without `danger` (it draws the blue
 * key); a class whose two arms each give one of the two names (`x ? 'btn-primary' : 'btn-danger'`
 * reads as solid); and what the scan itself cannot see (key-row-scan.ts).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { DISMISSAL, isDestructive, isSolidConfirm, keysOf } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')

/** `<file>: <destructive words> after <dismissal words>` that keeps the red label, and why. */
const ALLOWED: Record<string, string> = {
  'web/src/components/settings/sections/backup/RestorePanel.tsx: Delete it after Keep it': 'the first step, not the confirm: Delete it opens the confirm row (Cancel, then the solid Delete)',
}

const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim()

/** `{ line, words, after }` of every destructive key that follows a dismissal of its row and is not the solid confirm. */
export function findLabelConfirms(src: string): { line: number; words: string; after: string }[] {
  const out: { line: number; words: string; after: string }[] = []
  for (const k of keysOf(src)) {
    if (!DISMISSAL.test(k.words)) continue
    for (const x of k.el.parent!.kids) {
      if (x === k.el || x.innerEnd < 0 || x.innerStart < k.el.innerStart || !isDestructive(x) || isSolidConfirm(x)) continue
      out.push({ line: k.line, words: squeeze(k.text.slice(x.innerStart, x.innerEnd)), after: squeeze(k.words) })
    }
  }
  return out.sort((a, b) => a.line - b.line)
}

describe("a confirm's destructive key is the solid red confirm", () => {
  it('the scan catches what it guards and passes what it does not', () => {
    // The red label after Cancel is a hit; the solid confirm passes.
    expect(findLabelConfirms('<p>Stop it?\n<button className="btn btn-sm btn-ghost">Cancel</button>\n<button className="btn btn-sm btn-danger">Stop the team</button></p>')).toEqual([{ line: 2, words: 'Stop the team', after: 'Cancel' }])
    expect(findLabelConfirms('<p>Stop it? <button className="btn btn-sm btn-ghost">Cancel</button> <button className="btn btn-sm btn-primary btn-danger">Stop the team</button></p>')).toEqual([])
    expect(findLabelConfirms("<div><button className=\"btn btn-ghost\">{cancelLabel}</button><button className={`btn btn-primary${danger ? ' btn-danger' : ''}`}>{confirmLabel}</button></div>")).toEqual([])
    // The Settings key, in a row's control.
    expect(findLabelConfirms('<SettingsRow\n  control={\n    <>\n      <SettingsButton variant="ghost">Cancel</SettingsButton>\n      <SettingsButton variant="danger">Turn off all</SettingsButton>\n    </>\n  }\n/>')).toEqual([{ line: 4, words: 'Turn off all', after: 'Cancel' }])
    expect(findLabelConfirms('<span><SettingsButton variant="ghost">Keep</SettingsButton><SettingsButton variant="danger-confirm">Remove</SettingsButton></span>')).toEqual([])
    expect(findLabelConfirms("<span><SettingsButton variant=\"ghost\">Cancel</SettingsButton><SettingsButton variant={sure ? 'danger-confirm' : 'danger'}>Remove</SettingsButton></span>")).toEqual([])
    // The first step: a destructive key before the dismissal, or with none, is not a confirm's key.
    expect(findLabelConfirms('<div><button className="btn btn-sm btn-danger">Delete</button><button className="btn btn-sm btn-ghost">Cancel</button></div>')).toEqual([])
    expect(findLabelConfirms('<div><button className="btn btn-sm">Edit</button><button className="btn btn-sm btn-danger">Delete</button></div>')).toEqual([])
    // Another parent is not the same row: a key nested deeper, the other arm of a choice in its own fragment.
    expect(findLabelConfirms('<div><div><button className="btn">Close</button></div><div><button className="btn btn-danger">Delete</button></div></div>')).toEqual([])
    expect(findLabelConfirms('<div><button className="btn">Close</button><div><button className="btn btn-danger">Delete</button></div></div>')).toEqual([])
    expect(findLabelConfirms('<div>{gone ? <button className="btn">Close</button> : <><button className="btn">Edit</button><button className="btn btn-danger">Discard</button></>}</div>')).toEqual([])
    // A confirm of a step that destroys nothing keeps the main key; red when the step is destructive.
    expect(findLabelConfirms("<span><button className=\"btn btn-sm btn-ghost\">Cancel</button><button className={`btn btn-sm btn-primary${destroys ? ' btn-danger' : ''} sug-btn`}>Confirm</button></span>")).toEqual([])
  })

  it('every destructive key that follows the dismissal of its confirm is the solid confirm', () => {
    const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const hits: string[] = []
    const used = new Set<string>()
    let solid = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      for (const k of keysOf(src)) if (DISMISSAL.test(k.words) && k.el.parent!.kids.some((x) => x !== k.el && x.innerStart > k.el.innerStart && isSolidConfirm(x))) solid++
      for (const h of findLabelConfirms(src)) {
        const key = `${relative(ROOT, f)}: ${h.words} after ${h.after}`
        if (key in ALLOWED) used.add(key)
        else hits.push(`${relative(ROOT, f)}:${h.line}: ${h.words} after ${h.after}`)
      }
    }
    expect(solid, 'the scan sees the solid confirms it guards').toBeGreaterThan(15)
    expect(hits, 'the key that confirms a destructive step is `btn btn-primary btn-danger` (a Settings key: `variant="danger-confirm"`; standard.md, the key family); the red label is the first step').toEqual([])
    expect(Object.keys(ALLOWED).filter((k) => !used.has(k)), 'an ALLOWED entry that no longer matches goes').toEqual([])
  })

  it("the suggestion card's destructive ops are the server's", () => {
    const names = (file: string, name: string) => {
      const m = new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`).exec(readFileSync(join(ROOT, file), 'utf8'))
      return m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort() : null
    }
    const server = names('src/ops/human-action-policy.ts', 'DESTRUCTIVE')
    expect(server?.length, 'the server lists its destructive ops').toBeGreaterThan(0)
    expect(names('web/src/components/chat/SuggestCard.tsx', 'DESTRUCTIVE_TOOLS'), 'a suggestion that runs a destructive op confirms with the solid red key: keep DESTRUCTIVE_TOOLS equal to DESTRUCTIVE').toEqual(server)
    // Its Confirm is asked for every powerful op (start a task, send a message): red only when the step destroys something.
    expect(readFileSync(join(ROOT, 'web/src/components/chat/SuggestCard.tsx'), 'utf8'), "the suggestion card's Confirm is the main key, red only for a destructive step").toMatch(/btn-primary\$\{[^}]*DESTRUCTIVE_TOOLS[^}]*\? ' btn-danger' : ''\}/)
  })
})
