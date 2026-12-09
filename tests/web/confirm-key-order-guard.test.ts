/**
 * Where a dismissal stands beside the key that goes ahead (standard.md, the key family, "Key order"):
 * in a confirm and in a dialog's foot, the dismissal comes first and the key that goes ahead comes
 * last.
 *
 * 2026-12-09, the UI audit: every dialog foot (20) and about fourteen inline confirms ("Delete this
 * routine?  Cancel  Delete") put Cancel first; six confirms put the go-ahead key first ("Remove this
 * rule?  Remove  Keep"), so the key under the pointer after the first click was Cancel in one place
 * and the key that goes ahead in the next (the user, 2026-11-23: "why they are not even consistent").
 *
 * What this reads (web/src, plugin-store, examples/plugins; key-row-scan.ts): every key whose words
 * are only a dismissal, and the keys under the same parent element that stand BEFORE it in the
 * source: a destructive one (`btn-danger`; a Settings key's `danger` or `danger-confirm`) anywhere;
 * a main one (`btn-primary`) when the row is a dialog's foot (`wn-dialog-foot`, `app-modal-actions`,
 * the keys in it or in a fragment or span of it) or a confirm by its own name (the class of the
 * parent, or of the parent's parent, names `confirm`). Such a key before the dismissal is a hit.
 * Left alone: a row of actions on a thing that starts at the left (a message's Save and Cancel, a
 * failed send's Retry and Dismiss): the action comes first there, and no key of it is destructive.
 *
 * What it cannot see: the order CSS gives (`order`, `row-reverse`); a destructive key drawn by a
 * component or a class of its own; a confirm with a blue go-ahead key whose row is not named
 * `confirm`; and what the scan itself cannot see (key-row-scan.ts).
 * What it reads wrongly, for ALLOWED to settle: the two arms of a choice count as standing together;
 * a red key that starts a step (a bar's Delete) reads as the key that goes ahead.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { DISMISSAL, SETTINGS_KEY, className, has, isMainKey, keysOf, under, type El } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')

/** `<file>: <go-ahead words> before <dismissal words>` that stays, and why. */
const ALLOWED: Record<string, string> = {
  'web/src/components/tasks/TaskList.tsx: Delete before Cancel': "a selection bar's actions on the picked tasks (Group, Delete); Cancel leaves the selection, it does not answer Delete, which asks its own confirm",
  "web/src/components/settings/sections/PasswordsSection.tsx: {foreverTo === 'always' ? 'Turn on' : 'Remove'} before Cancel": 'kept as an inline form (its field, its submit, then Cancel, as the other inline editors of Settings), though its submit is red when it removes the key: not looked at in a browser, so not moved',
}

/** A key that goes ahead with a destructive step: the red label or the solid red confirm. */
const isDestructive = (el: El) =>
  el.name === 'button' ? has(className(el.attrs), 'btn-danger')
    : el.name === SETTINGS_KEY && /(?:^|\s)variant=(?:"(?:danger|danger-confirm)"|\{[^}]*['"](?:danger|danger-confirm)['"])/.test(el.attrs)
const FOOT = /(?:^|[\s'"`])(?:wn-dialog-foot|app-modal-actions)(?=[\s'"`]|$)/
/** A dialog's foot: the parent itself, or the foot a fragment or span of keys stands in. */
const isFoot = (el: El) => FOOT.test(className(el.attrs)) || ((el.name === '' || el.name === 'span') && !!el.parent && FOOT.test(className(el.parent.attrs)))
/** A confirm by its own name: the parent's class, or its parent's, names `confirm` (`quick-sort-confirm`, `sug-confirm`). */
const isNamedConfirm = (el: El) => /confirm/i.test(className(el.attrs)) || (!!el.parent && /confirm/i.test(className(el.parent.attrs)))
const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim()

/** `{ line, words, ahead }` of every dismissal that a go-ahead key of its row stands before. */
export function findGoAheadFirst(src: string): { line: number; words: string; ahead: string }[] {
  const out: { line: number; words: string; ahead: string }[] = []
  for (const k of keysOf(src)) {
    if (!DISMISSAL.test(k.words)) continue
    const parent = k.el.parent!
    const first = under(parent).find((x) => x !== k.el && x.innerStart < k.el.innerStart && x.innerEnd >= 0
      && (isDestructive(x) || ((isFoot(parent) || isNamedConfirm(parent)) && isMainKey(x))))
    if (first) out.push({ line: k.line, words: squeeze(k.words), ahead: squeeze(k.text.slice(first.innerStart, first.innerEnd)) })
  }
  return out.sort((x, y) => x.line - y.line)
}

describe('a dismissal comes before the key that goes ahead', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    // A destructive confirm: the red key first is a hit, Cancel first passes.
    expect(findGoAheadFirst('<>\n<span>Remove this rule?</span>\n<button className="btn btn-sm btn-primary btn-danger">Remove</button>\n<button className="btn btn-sm btn-ghost">Keep</button>\n</>')).toEqual([{ line: 4, words: 'Keep', ahead: 'Remove' }])
    expect(findGoAheadFirst('<><span>Delete it?</span><button className="btn btn-sm btn-ghost">Cancel</button><button className="btn btn-sm btn-primary btn-danger">Delete</button></>')).toEqual([])
    expect(findGoAheadFirst('<p>Stop it? <button className="btn btn-sm btn-danger">Stop the team</button> <button className="btn btn-sm btn-ghost">Cancel</button></p>').length).toBe(1)
    expect(findGoAheadFirst("<div><button className={`btn btn-primary${danger ? ' btn-danger' : ''}`}>{confirmLabel}</button><button className=\"btn btn-ghost\">{cancelLabel}</button></div>").length).toBe(1)
    // The Settings key, in a row's control.
    expect(findGoAheadFirst('<SettingsRow\n  control={\n    <>\n      <SettingsButton variant="danger">Turn off all</SettingsButton>\n      <SettingsButton>Cancel</SettingsButton>\n    </>\n  }\n/>')).toEqual([{ line: 5, words: 'Cancel', ahead: 'Turn off all' }])
    expect(findGoAheadFirst('<span><SettingsButton variant="ghost">Cancel</SettingsButton><SettingsButton variant="danger-confirm">Remove</SettingsButton></span>')).toEqual([])
    expect(findGoAheadFirst("<span><SettingsButton variant={sure ? 'danger-confirm' : 'danger'}>Remove</SettingsButton><SettingsButton variant=\"ghost\">Keep</SettingsButton></span>").length).toBe(1)
    // A dialog's foot: the main key last. Outside a foot a main key may come first (a row of actions).
    expect(findGoAheadFirst('<footer className="app-modal-actions wn-dialog-foot"><button className="btn btn-primary">Save</button><button className="btn btn-ghost">Cancel</button></footer>')).toEqual([{ line: 1, words: 'Cancel', ahead: 'Save' }])
    expect(findGoAheadFirst('<footer className="wn-dialog-foot"><button className="btn btn-ghost">Cancel</button><button className="btn btn-primary">Save</button></footer>')).toEqual([])
    expect(findGoAheadFirst('<div className="session-msg-edit-actions"><button className="btn btn-sm btn-primary">Save</button><button className="btn btn-sm btn-ghost">Cancel</button></div>')).toEqual([])
    // The foot's keys in a fragment or a span of it; the other arm of a choice outside that group is not beside them.
    expect(findGoAheadFirst('<div className="app-modal-actions wn-dialog-foot">{done ? <button className="btn btn-primary">Done</button> : <><button className="btn btn-primary">Confirm</button><button className="btn btn-ghost">Cancel</button></>}</div>')).toEqual([{ line: 1, words: 'Cancel', ahead: 'Confirm' }])
    expect(findGoAheadFirst('<div className="wn-dialog-foot">{done ? <button className="btn btn-primary">Done</button> : <><button className="btn btn-ghost">Cancel</button><button className="btn btn-primary">Confirm</button></>}</div>')).toEqual([])
    expect(findGoAheadFirst('<footer className="wn-dialog-foot"><span className="fr-actions"><button className="btn btn-primary">Next</button><button className="btn btn-ghost">Back</button></span></footer>').length).toBe(1)
    // A confirm by its name, whatever the colour of its go-ahead key.
    expect(findGoAheadFirst('<span className="answered-for-confirm"><button className={`${cls} btn-primary`}>Back to Needs you</button><button className={`${cls} btn-ghost`}>Keep</button></span>')).toEqual([{ line: 1, words: 'Keep', ahead: 'Back to Needs you' }])
    expect(findGoAheadFirst('<div className="sug-confirm"><span className="sug-confirm-buttons"><button className="btn btn-ghost">Cancel</button><button className="btn btn-primary">Confirm</button></span></div>')).toEqual([])
    expect(findGoAheadFirst('<div className="x-row" data-testid="x-confirm"><button className="btn btn-primary">Save</button><button className="btn btn-ghost">Cancel</button></div>')).toEqual([])
    // Another parent is not the same row; a key that is not a dismissal is not read.
    expect(findGoAheadFirst('<div><div><button className="btn btn-danger">Delete</button></div><div><button className="btn">Close</button></div></div>')).toEqual([])
    expect(findGoAheadFirst('<div><button className="btn btn-danger">Delete</button><button className="btn">Edit</button></div>')).toEqual([])
  })

  it('no go-ahead key stands before the dismissal of its confirm or dialog foot', () => {
    const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const hits: string[] = []
    const used = new Set<string>()
    let confirms = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      // What it guards, counted its own way: a dismissal that shares a parent with a destructive key, either order.
      for (const k of keysOf(src)) if (DISMISSAL.test(k.words) && under(k.el.parent!).some((x) => x !== k.el && isDestructive(x))) confirms++
      for (const h of findGoAheadFirst(src)) {
        const key = `${relative(ROOT, f)}: ${h.ahead} before ${h.words}`
        if (key in ALLOWED) used.add(key)
        else hits.push(`${relative(ROOT, f)}:${h.line}: ${h.ahead} before ${h.words}`)
      }
    }
    expect(confirms, 'the scan sees the confirms it guards').toBeGreaterThan(12)
    expect(hits, 'in a confirm and in a dialog foot the dismissal comes first and the key that goes ahead last (standard.md, the key family, "Key order")').toEqual([])
    expect(Object.keys(ALLOWED).filter((k) => !used.has(k)), 'an ALLOWED entry that no longer matches goes').toEqual([])
  })
})
