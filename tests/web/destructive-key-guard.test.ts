/**
 * A key that deletes, removes, revokes or disconnects is red, and so is the confirm of a step that
 * throws something away (standard.md, the key family: `.btn-danger` is "a destructive action"; "The
 * confirm's key": the first step is the red label, the confirm the solid red key).
 *
 * 2026-12-10, the UI audit: of the family keys that say Delete, Remove, Revoke or Disconnect, 36 were
 * red and five the plain key (a trigger's Delete, a comment's Delete, an engine key's Remove, two
 * plugin rows); of the shared confirms whose key says Delete, Remove, Discard or Clear, two drew the
 * blue key ("Discard and Close", "Clear") beside twenty red ones (the user, 2026-11-23: "why they are
 * not even consistent").
 *
 * What this reads (web/src, plugin-store, examples/plugins):
 * 1. every family key (`<button className="btn ...">`, the Settings key; key-row-scan.ts) whose words
 *    (the tags in them taken out: a label's span, an icon) start with a destructive verb, or are a
 *    `cond ? 'A' : 'B'` with such an arm. It must be red: `btn-danger`, or a Settings key's `danger`
 *    / `danger-confirm`.
 * 2. every object or JSX confirm (`ConfirmDialog`, `ThreadConfirm`, `PhoneConfirmSheet`) whose
 *    `confirmLabel` starts with Delete, Remove, Discard, Clear, Revoke, Disconnect, Erase or
 *    Uninstall: the same object or tag must name `danger` (the phone sheet: `destructive`), and not
 *    as `false`.
 * Left alone: a link or icon key; a key in an ask card's answer row (`.ask-card-answer`: its keys are
 * grey by the standard's own row for it); a menu's row (a class of its own); and ALLOWED, with its
 * reason.
 * Not read as a first step: Discard, Reset, Clear, Leave (2026-12-10: eight of nine first-step
 * Discard keys are the plain key; not settled here).
 *
 * What it cannot see: words or a confirm label held in a variable or built by a call (the Settings
 * tag link's "Remove link"); a JSX confirm whose label is a choice of two; the browser's own
 * `window.confirm`, which has no red key; a key that is red in only one arm of its class, whatever
 * the arm; a destructive key drawn by a component or a class of its own; and what the scan itself
 * cannot see (key-row-scan.ts).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { stripComments } from './source-text-scan'
import { SETTINGS_KEY, className, has, isDestructive, keysOf } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')

/** `<file>: <words>` of a key that keeps the plain look, and why. */
const ALLOWED: Record<string, string> = {
  'web/src/components/routines/RoutineForm.tsx: Remove check': "takes a part out of the form: nothing is removed until Save, and Cancel takes it back",
  'web/src/components/passwords/AgentActivity.tsx: Revoke': 'OWED, not an exception: it should be red; the audit that made this guard never opens the vault in a browser, so it did not change a key it could not look at',
  'web/src/components/passwords/HintSettings.tsx: Remove hint': 'OWED, not an exception: it should be red; the audit that made this guard never opens the vault in a browser, so it did not change a key it could not look at',
}

const VERB = '(?:Delete|Remove|Revoke|Disconnect|Uninstall|Erase)'
/** Words that start with a destructive verb, or a choice of two with such an arm. */
const DESTRUCTIVE_WORDS = new RegExp(`^\\s*(?:${VERB}\\b|\\{[^{}?]*\\?\\s*(?:['"]${VERB}\\b[^'"]*['"]\\s*:\\s*['"][^'"]*['"]|['"][^'"]*['"]\\s*:\\s*['"]${VERB}\\b[^'"]*['"])\\s*\\})`)
const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim()
/** A key's words without the tags in them: `<span className="btn-label">Remove</span>`, `<TrashIcon /> Delete`. */
const bare = (words: string) => words.replace(/<[^<>]*>/g, ' ')

/** `{ line, words }` of every family key that says a destructive verb and is not red. */
export function findPlainDestructiveKeys(src: string): { line: number; words: string }[] {
  const out: { line: number; words: string }[] = []
  for (const k of keysOf(src, true)) {
    if (!DESTRUCTIVE_WORDS.test(bare(k.words)) || k.inAskCard) continue
    if (k.el.name !== SETTINGS_KEY) {
      const cls = className(k.el.attrs)
      if (!has(cls, 'btn') || ['btn-link', 'btn-icon'].some((c) => has(cls, c))) continue
    }
    if (!isDestructive(k.el)) out.push({ line: k.line, words: squeeze(bare(k.words)) })
  }
  return out.sort((a, b) => a.line - b.line)
}

const CONFIRM_VERB = '(?:Delete|Remove|Discard|Clear|Revoke|Disconnect|Erase|Uninstall)'
const LABEL = new RegExp(`confirmLabel(?::\\s*(?:[^,\\n'"\`]*\\?\\s*)?|=\\{?)['"\`]${CONFIRM_VERB}\\b`, 'g')

/** `{ line, label, red }` of every confirm whose key says a destructive verb: an object (`confirmLabel: 'Delete'`) or a JSX confirm. */
export function findDestructiveConfirms(source: string): { line: number; label: string; red: boolean }[] {
  const src = stripComments(source)
  const out: { line: number; label: string; red: boolean }[] = []
  for (const m of src.matchAll(LABEL)) {
    const at = m.index!
    const jsx = !m[0].startsWith('confirmLabel:')
    let from = at
    let to = at
    if (jsx) {
      from = src.lastIndexOf('<', at)
      // The tag's end: a `>` outside braces.
      for (let depth = 0; to < src.length; to++) {
        if (src[to] === '{') depth++
        else if (src[to] === '}') depth--
        else if (src[to] === '>' && depth === 0 && src[to - 1] !== '=') break
      }
      if (!/^<(?:ConfirmDialog|ThreadConfirm|PhoneConfirmSheet)\b/.test(src.slice(from, from + 24))) continue
    } else {
      // The object that holds the label: back to its `{`, on to its `}`.
      for (let depth = 0; from >= 0; from--) {
        if (src[from] === '}') depth++
        else if (src[from] === '{' && depth-- === 0) break
      }
      for (let depth = 0; to < src.length; to++) {
        if (src[to] === '{') depth++
        else if (src[to] === '}' && depth-- === 0) break
      }
    }
    const body = src.slice(Math.max(0, from), to + 1)
    out.push({ line: src.slice(0, at).split('\n').length, label: squeeze(src.slice(at, src.indexOf('\n', at))).slice(0, 60), red: /\b(?:danger|destructive)\b(?!\s*[:=]\s*\{?\s*false\b)/.test(body) })
  }
  return out
}

describe('a destructive key is red', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    // The plain key that deletes is a hit; the red label and the solid confirm pass.
    expect(findPlainDestructiveKeys('<div>\n<button className="btn btn-sm" onClick={ask}>Delete</button>\n</div>')).toEqual([{ line: 2, words: 'Delete' }])
    expect(findPlainDestructiveKeys('<div><button className="btn btn-sm btn-ghost">Remove it</button></div>').length).toBe(1)
    expect(findPlainDestructiveKeys('<div><button className="btn btn-sm btn-danger">Delete</button><button className="btn btn-primary btn-danger">Disconnect</button></div>')).toEqual([])
    expect(findPlainDestructiveKeys("<div><button className=\"btn\">{busy ? 'Deleting…' : 'Delete project'}</button></div>").length).toBe(1)
    expect(findPlainDestructiveKeys("<div><button className={sure ? 'btn btn-primary btn-danger' : 'btn btn-danger'}>{sure ? 'Really delete?' : 'Delete'}</button></div>")).toEqual([])
    // Words inside a label's span, or after an icon.
    expect(findPlainDestructiveKeys("<div><button className=\"btn btn-sm\"><span className=\"btn-label\">{own ? 'Remove' : 'Reset to default'}</span></button></div>")).toEqual([{ line: 1, words: "{own ? 'Remove' : 'Reset to default'}" }])
    expect(findPlainDestructiveKeys('<div><button className="btn"><TrashIcon size={14} /> Delete</button></div>').length).toBe(1)
    expect(findPlainDestructiveKeys("<div><button className={`btn btn-sm${own ? ' btn-danger' : ''}`}><span className=\"btn-label\">{own ? 'Remove' : 'Reset to default'}</span></button></div>")).toEqual([])
    // The Settings key.
    expect(findPlainDestructiveKeys('<Row control={<SettingsButton onClick={go}>Remove</SettingsButton>} />')).toEqual([{ line: 1, words: 'Remove' }])
    expect(findPlainDestructiveKeys('<Row control={<SettingsButton variant="danger">Remove</SettingsButton>} />')).toEqual([])
    // Not a destructive verb, a link, an ask card's row, a key outside the family.
    expect(findPlainDestructiveKeys('<div><button className="btn">Discard</button><button className="btn">Reset</button><button className="btn">Removed items</button></div>')).toEqual([])
    expect(findPlainDestructiveKeys('<div><button className="btn-link">Delete</button><button className="menu-row">Delete</button></div>')).toEqual([])
    expect(findPlainDestructiveKeys('<div className="ask-card-answer"><button className="btn btn-sm">Delete</button></div>')).toEqual([])

    // A shared confirm: the object or the tag names `danger`.
    expect(findDestructiveConfirms("await confirm({ title: 'Close it?', confirmLabel: 'Discard and Close', cancelLabel: 'Keep Open' })").map((c) => c.red)).toEqual([false])
    expect(findDestructiveConfirms("await confirm({ title: `Delete ${name}?`, confirmLabel: 'Delete', danger: true })").map((c) => c.red)).toEqual([true])
    expect(findDestructiveConfirms("return gone ? { title: 'Clear it?', confirmLabel: 'Clear' } : { title: 'Set it?', confirmLabel: 'Set', danger: true }").map((c) => c.red)).toEqual([false])
    expect(findDestructiveConfirms("confirm({ title: 'Clear it?', confirmLabel: 'Clear', danger: false })").map((c) => c.red)).toEqual([false])
    expect(findDestructiveConfirms('<ConfirmDialog confirmLabel="Discard" danger={false} />').map((c) => c.red)).toEqual([false])
    expect(findDestructiveConfirms("confirm({ title: t, confirmLabel: 'Delete', danger: kind === 'delete' })").map((c) => c.red)).toEqual([true])
    expect(findDestructiveConfirms("confirm({ title: t, confirmLabel: remote ? 'Delete here + remote' : 'Delete project', danger: true })").map((c) => c.red)).toEqual([true])
    expect(findDestructiveConfirms('<ConfirmDialog open title="Discard?" confirmLabel="Discard changes" onConfirm={() => { go() }} />').map((c) => c.red)).toEqual([false])
    expect(findDestructiveConfirms('<ThreadConfirm title="Remove?" confirmLabel="Remove" danger onConfirm={go} />').map((c) => c.red)).toEqual([true])
    expect(findDestructiveConfirms('<PhoneConfirmSheet open confirmLabel="Remove device" destructive />').map((c) => c.red)).toEqual([true])
    // Not a destructive label; a label of another component.
    expect(findDestructiveConfirms("confirm({ title: 'Move?', confirmLabel: 'Move' })")).toEqual([])
    expect(findDestructiveConfirms('<InlineConfirmButton label="Delete" confirmLabel="Delete rule?" />')).toEqual([])
  })

  it('every key that deletes, removes, revokes or disconnects is red', () => {
    const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const hits: string[] = []
    const used = new Set<string>()
    let red = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      for (const k of keysOf(src, true)) if (DESTRUCTIVE_WORDS.test(bare(k.words)) && isDestructive(k.el)) red++
      for (const h of findPlainDestructiveKeys(src)) {
        const key = `${relative(ROOT, f)}: ${h.words}`
        if (key in ALLOWED) used.add(key)
        else hits.push(`${relative(ROOT, f)}:${h.line}: ${h.words}`)
      }
    }
    expect(red, 'the scan sees the red keys it guards').toBeGreaterThan(25)
    expect(hits, 'a key that deletes, removes, revokes or disconnects is `btn-danger` (a Settings key: `variant="danger"`; standard.md, the key family)').toEqual([])
    expect(Object.keys(ALLOWED).filter((k) => !used.has(k)), 'an ALLOWED entry that no longer matches goes').toEqual([])
  })

  it('every shared confirm whose key discards, deletes, removes or clears is the red confirm', () => {
    const files = keyFiles(['.tsx', '.ts']).filter((f) => !/\.test\.|\.spec\./.test(f))
    const hits: string[] = []
    let red = 0
    for (const f of files) {
      for (const c of findDestructiveConfirms(readFileSync(f, 'utf8'))) {
        if (c.red) red++
        else hits.push(`${relative(ROOT, f)}:${c.line}: ${c.label}`)
      }
    }
    expect(red, 'the scan sees the red confirms it guards').toBeGreaterThan(15)
    expect(hits, 'a confirm whose key discards, deletes, removes or clears passes `danger: true` (a JSX confirm: `danger`; the phone sheet: `destructive`), so its key is the solid red confirm').toEqual([])
  })
})
