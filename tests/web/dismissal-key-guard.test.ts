/**
 * A dismissal beside a main action is a quiet key: `.btn.btn-ghost` (standard.md, the key family:
 * "a dismissal beside a main action (Cancel, Close, Keep, Back, Dismiss, Not now)").
 *
 * 2026-12-08, the UI audit: of the Cancel / Close / Back / Dismiss keys that stand beside a blue (or
 * red confirm) key, 26 were the quiet key and 28 the grey filled key, so the same confirm read two
 * ways from one dialog to the next (the user, 2026-11-23: "why they are not even consistent").
 *
 * What this reads (web/src, plugin-store, examples/plugins; comments removed): every `<button>`
 * whose words are only a dismissal word (or a `cond ? 'Cancel' : 'Close'` of two, or a shared
 * confirm's `{cancelLabel}`), drawn as a family key, with a `.btn-primary` key under the same parent
 * element. It must carry `btn-ghost`. The Settings pages' key (`SettingsButton`) is read the same
 * way: a dismissal with no `variant` beside a `primary` or `danger-confirm` key must be `ghost`
 * (2026-12-09: seven Settings rows kept the grey Cancel, because their keys stand inside a row's
 * `control` prop, which the scan did not open). Markup a prop holds is read as markup of the screen.
 * Left alone: a dismissal with no main action beside it (the plain grey key, as every other text
 * action); a key in an ask card's answer row (`.ask-card-answer`: its keys are grey by the
 * standard's own row for it); a link, an icon or a full-width key; and ALLOWED, with its reason.
 * A key that throws work away or picks something (Discard, Hide event, Only this one) is an action,
 * not a dismissal: it is not read here.
 *
 * What it cannot see: a key that is quiet in only some states passes whatever its condition is, so
 * the condition is the author's to get right; a fragment is its own group (a `<>` arm of a choice is
 * not beside what stands outside it); a main key drawn by a component other than `SettingsButton` is
 * not read; a key that is the root of one prop is not beside the keys of another prop of the same row
 * (`control` and `actions`); an apostrophe in the words of a prop's markup can end that prop early.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { stripComments } from './source-text-scan'
import { valueEnd } from './jsx-scan'

const ROOT = join(__dirname, '..', '..')

const WORD = '(?:Cancel|Close|Keep|Keep it|Keep editing|Keep running|Back|Dismiss|Not now|Never mind|No thanks|Later)'
/** One side of a choice between two: a dismissal, or what the same key says once its work is done or runs on. */
const SIDE = `(?:${WORD}|Done|Hide)`
/** The words of a key that only dismisses: one word, a choice between two, or a shared confirm's cancel label. */
const DISMISSAL = new RegExp(`^\\s*(?:${WORD}|\\{[^{}?]*\\?\\s*['"]${SIDE}['"]\\s*:\\s*['"]${SIDE}['"]\\s*\\}|\\{\\s*cancelLabel\\s*\\})\\s*$`)

/** `<file>: <words>` of a dismissal that stays grey beside a main action, and why. */
const ALLOWED: Record<string, string> = {
  'web/src/components/sessions/PromptCards.tsx: Dismiss': "a prompt card's answer keys are one family (.permission-request-btn): Dismiss stands with Deny, which is an answer",
  'web/src/apps/mail/compose/SendStatusCard.tsx: Close': 'the only key of its state: the main action is in another arm of the same choice',
  'web/src/components/common/PhoneConfirmSheet.tsx: {cancelLabel}': "a phone sheet's two keys share its width in halves, each a filled 44 px target, as the full-width keys are",
}

interface El { name: string; attrs: string; innerStart: number; innerEnd: number; line: number; parent: El | null; kids: El[] }

const VOID = new Set(['input', 'img', 'br', 'hr', 'path', 'circle', 'line', 'rect', 'polyline', 'polygon', 'ellipse', 'use', 'stop', 'col', 'source'])

/** The elements of a TSX source as a tree: enough of JSX to say which elements share a parent. */
export function elements(src: string): El[] {
  const text = stripComments(src)
  const all: El[] = []
  const stack: El[] = []
  const re = /<(\/?)([A-Za-z][\w.]*)?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const at = m.index
    const name = m[2] ?? ''
    const after = text[re.lastIndex] ?? ''
    if (name ? !/[\s>/]/.test(after) : after !== '>') continue
    // The tag ends at the first `>` outside its attribute values (a string or a balanced `{...}`).
    let j = re.lastIndex
    while (j < text.length && text[j] !== '>') {
      const c = text[j]!
      j = c === '"' || c === "'" || c === '{' ? valueEnd(text, j) : j + 1
    }
    // Right after a word: `useState<T>(` and `Array<Item>` are generics, `Next<span>` is a tag in the words
    // of its parent. Only the tag is closed later (or closes itself).
    const glued = !m[1] && at > 0 && /[\w)\]]/.test(text[at - 1]!)
    if (glued && !(text[j - 1] === '/' || VOID.has(name) || text.indexOf(`</${name}>`, j) >= 0)) continue
    if (m[1]) {
      let i = stack.length - 1
      while (i >= 0 && stack[i]!.name !== name) i--
      if (i >= 0) { stack[i]!.innerEnd = at; stack.length = i }
    } else {
      const parent = stack[stack.length - 1] ?? null
      const el: El = { name, attrs: text.slice(re.lastIndex, j), innerStart: j + 1, innerEnd: -1, line: text.slice(0, at).split('\n').length, parent, kids: [] }
      all.push(el)
      parent?.kids.push(el)
      if (text[j - 1] !== '/' && !VOID.has(name)) stack.push(el)
    }
    re.lastIndex = j + 1
  }
  return all
}

/** The whole `className` value of a tag, as written (its quotes or braces included). */
const className = (attrs: string) => {
  const at = attrs.search(/\bclassName=/)
  if (at < 0) return ''
  const from = at + 'className='.length
  return attrs.slice(from, valueEnd(attrs, from))
}
const has = (cls: string, name: string) => new RegExp(`(^|[\\s'"\`])${name}(?=[\\s'"\`$]|$)`).test(cls)
const under = (el: El): El[] => el.kids.flatMap((k) => [k, ...under(k)])

/** The Settings pages' key (`SettingsButton`): its `variant` picks the family class (ghost is `btn-ghost`). */
const SETTINGS_KEY = 'SettingsButton'
/** A Settings key's variant as written: its name, `default` with none, `varies` when it is an expression. */
const settingsVariant = (attrs: string) =>
  /(?:^|\s)variant="([\w-]+)"/.exec(attrs)?.[1] ?? (/(?:^|\s)variant=(?!\{\s*undefined\s*\})/.test(attrs) ? 'varies' : 'default')
/** A main action: the blue key or the solid red confirm, drawn as a `<button>` or as a Settings key. */
const isMainKey = (el: El) =>
  el.name === 'button' ? has(className(el.attrs), 'btn-primary')
    : el.name === SETTINGS_KEY && /(?:^|\s)variant=(?:"(?:primary|danger-confirm)"|\{[^}]*['"](?:primary|danger-confirm)['"])/.test(el.attrs)

/** The `{...}` values among a tag's attributes, each with where its text starts in them: a prop may hold markup
 *  (a Settings row's `control`, a dialog's `footer`), and its keys are keys of the screen. */
const braceValues = (attrs: string): { at: number; text: string }[] => {
  const out: { at: number; text: string }[] = []
  let j = 0
  while (j < attrs.length) {
    const c = attrs[j]!
    if (c === '"' || c === "'") j = valueEnd(attrs, j)
    else if (c === '{') { const end = valueEnd(attrs, j); out.push({ at: j + 1, text: attrs.slice(j + 1, end - 1) }); j = end }
    else j++
  }
  return out
}

/** `{ line, words }` of every grey dismissal that stands beside a main action. */
export function findGreyDismissals(src: string, seen?: Seen): { line: number; words: string }[] {
  const out: { line: number; words: string }[] = []
  scanMarkup(stripComments(src), 0, false, out, seen, false)
  return out.sort((x, y) => x.line - y.line)
}

/** What the scan read on its two later paths: dismissals drawn by the Settings key, and dismissals inside a prop. */
interface Seen { settingsKeys: number; inProps: number }

/** One piece of markup: the source, or the markup a prop holds (`lineBase` lines above it, `askCard` when the
 *  element that holds it is in an ask card's answer row). */
function scanMarkup(text: string, lineBase: number, askCard: boolean, out: { line: number; words: string }[], seen: Seen | undefined, inProp: boolean): void {
  for (const el of elements(text)) {
    let inAskCard = askCard
    for (let p: El | null = el.parent; p; p = p.parent) if (p.attrs.includes('ask-card-answer')) inAskCard = true
    if (el.attrs.includes('<')) {
      const attrsAt = el.innerStart - 1 - el.attrs.length
      for (const v of braceValues(el.attrs)) {
        if (v.text.includes('<')) scanMarkup(v.text, lineBase + text.slice(0, attrsAt + v.at).split('\n').length - 1, inAskCard || el.attrs.includes('ask-card-answer'), out, seen, true)
      }
    }
    if (!(el.name === 'button' || el.name === SETTINGS_KEY) || el.innerEnd < 0 || !el.parent) continue
    const words = text.slice(el.innerStart, el.innerEnd)
    if (!DISMISSAL.test(words)) continue
    if (seen) { if (el.name === SETTINGS_KEY) seen.settingsKeys++; if (inProp) seen.inProps++ }
    if (el.name === SETTINGS_KEY) {
      // `text` is the link key, "only for a link inside a sentence" (SettingsButton.tsx): not a row's Cancel.
      if (!['default', 'text'].includes(settingsVariant(el.attrs))) continue
    } else {
      const cls = className(el.attrs)
      if (!has(cls, 'btn') || ['btn-ghost', 'btn-link', 'btn-icon', 'btn-block'].some((c) => has(cls, c))) continue
    }
    if (inAskCard) continue
    if (under(el.parent).some((k) => k !== el && isMainKey(k))) out.push({ line: lineBase + el.line, words: words.replace(/\s+/g, ' ').trim() })
  }
}

describe('a dismissal beside a main action is the quiet key', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    const row = (cancel: string, extra = '') => `<div className="x-actions">\n  <button type="button" className="${cancel}" onClick={() => { a > b; close() }}>Cancel</button>\n  <button className="btn btn-primary"${extra}>Save</button>\n</div>`
    expect(findGreyDismissals(row('btn btn-sm'))).toEqual([{ line: 2, words: 'Cancel' }])
    expect(findGreyDismissals(row('btn')).length).toBe(1)
    expect(findGreyDismissals(`<footer><button className="btn" onClick={onClose}>{dirty ? 'Cancel' : 'Close'}</button><button className={\`btn\${strong ? ' btn-primary' : ''}\`}>Next</button></footer>`).length).toBe(1)
    expect(findGreyDismissals('<>\n<span>Delete it?</span>\n<button className="btn btn-sm">Cancel</button>\n<button className="btn btn-sm btn-primary btn-danger">Delete</button>\n</>').map((h) => h.line)).toEqual([3])
    // The quiet key, and a class that turns quiet when the main action is there.
    expect(findGreyDismissals(row('btn btn-sm btn-ghost'))).toEqual([])
    expect(findGreyDismissals("<div><button className={`btn${retry ? ' btn-ghost' : ''}`}>Dismiss</button>{retry && <button className=\"btn btn-primary\">Retry</button>}</div>")).toEqual([])
    // No main action beside it: the plain key stays. Another parent is not beside.
    expect(findGreyDismissals('<div><button className="btn">Close</button></div>')).toEqual([])
    expect(findGreyDismissals('<div><div><button className="btn">Dismiss</button></div><div><button className="btn btn-primary">Retry</button></div></div>')).toEqual([])
    // Not a dismissal, an ask card's row, a link, a key outside the family.
    expect(findGreyDismissals('<div><button className="btn">Save draft</button><button className="btn btn-primary">Send</button></div>')).toEqual([])
    expect(findGreyDismissals('<div className="ask-card-answer"><button className="btn btn-primary">Acknowledge</button><button className="btn">Close</button></div>')).toEqual([])
    expect(findGreyDismissals('<div><button className="btn-link">Cancel</button><button className="x-cancel">Cancel</button><button className="btn btn-primary">Save</button></div>')).toEqual([])
    expect(findGreyDismissals('<div><button className="btn btn-icon">Close</button><button className="btn btn-block">Cancel</button><button className="btn btn-primary">Save</button></div>')).toEqual([])
    // A class that only contains the quiet key's name is not the quiet key; a test id is not a main key.
    expect(findGreyDismissals('<div><button className="btn btn-ghost-x">Cancel</button><button className="btn btn-primary">Save</button></div>').length).toBe(1)
    expect(findGreyDismissals('<div><button className="btn">Cancel</button><button className="btn" data-testid="x-btn-primary">Save</button></div>')).toEqual([])
    // What the same key says once its work is done or runs on; a shared confirm's cancel label.
    expect(findGreyDismissals("<div><button className=\"btn\">{ok ? 'Done' : 'Close'}</button><button className=\"btn btn-primary\">Go</button></div>").length).toBe(1)
    expect(findGreyDismissals("<div><button className=\"btn\">{busy ? 'Hide' : 'Cancel'}</button><button className=\"btn btn-primary\">Go</button></div>").length).toBe(1)
    expect(findGreyDismissals('<div><button className="btn">{cancelLabel}</button><button className={`btn btn-primary${danger ? \' btn-danger\' : \'\'}`}>{confirmLabel}</button></div>').length).toBe(1)
    expect(findGreyDismissals('<div><button className="btn">Keep editing</button><button className="btn btn-primary">Discard</button></div>').length).toBe(1)
    expect(findGreyDismissals('<div><button className="btn">Discard</button><button className="btn">Keep mine</button><button className="btn btn-primary">Send</button></div>')).toEqual([])
    // A comment is not markup. A generic is not a tag: read as one, it would take the Cancel away from its row.
    expect(findGreyDismissals('return <div>{/* <button className="btn">Cancel</button> */}<button className="btn btn-primary">Save</button></div>')).toEqual([])
    expect(findGreyDismissals('const [a] = useState<Foo>(x); if (a<b) {}\nreturn <div>{rows.map<El>((r) => <button className="btn">Cancel</button>)}<button className="btn btn-primary">Save</button></div>').length).toBe(1)
    // The Settings pages' key: grey with no variant, quiet as `ghost`; its main action is `primary` or `danger-confirm`.
    expect(findGreyDismissals('<span>\n<SettingsButton onClick={close}>Cancel</SettingsButton>\n<SettingsButton variant="danger-confirm">Remove</SettingsButton>\n</span>')).toEqual([{ line: 2, words: 'Cancel' }])
    expect(findGreyDismissals('<span><SettingsButton variant="ghost">Cancel</SettingsButton><SettingsButton variant="primary">Save</SettingsButton></span>')).toEqual([])
    expect(findGreyDismissals("<span><SettingsButton variant={quiet ? 'ghost' : 'default'}>Cancel</SettingsButton><SettingsButton variant=\"primary\">Save</SettingsButton></span>")).toEqual([])
    expect(findGreyDismissals('<span><SettingsButton>Cancel</SettingsButton><SettingsButton variant="danger">Turn off</SettingsButton><SettingsButton>Test</SettingsButton></span>')).toEqual([])
    expect(findGreyDismissals('<span><SettingsButton variant={undefined}>Cancel</SettingsButton><SettingsButton variant={ok ? "primary" : undefined}>Save</SettingsButton></span>').length).toBe(1)
    expect(findGreyDismissals('<span><SettingsButton variant="text">Cancel</SettingsButton><SettingsButton variant="primary">Install</SettingsButton></span>').length).toBe(1)
    expect(findGreyDismissals('<span><SettingsButton data-variant="ghost">Cancel</SettingsButton><SettingsButton variant="primary">Save</SettingsButton></span>').length).toBe(1)
    // Markup a prop holds (a Settings row's control) is markup of the screen, at its own line.
    expect(findGreyDismissals('<SettingsRow\n  label="Key"\n  control={\n    <>\n      <SettingsButton>Cancel</SettingsButton>\n      <SettingsButton variant="primary">Save</SettingsButton>\n    </>\n  }\n/>')).toEqual([{ line: 5, words: 'Cancel' }])
    expect(findGreyDismissals('<Dialog footer={<div><button className="btn">Close</button><button className="btn btn-primary">Send</button></div>} />').length).toBe(1)
    expect(findGreyDismissals('<Row className="ask-card-answer" control={<><button className="btn">Close</button><button className="btn btn-primary">Send</button></>} />')).toEqual([])
    // A tag in the words of its parent, an escaped quote in a value, a void tag: the row stays whole.
    expect(findGreyDismissals('<div><button className="btn btn-primary">Next<span aria-hidden="true">›</span></button><button className="btn">Back</button></div>').length).toBe(1)
    expect(findGreyDismissals("<div><button title={'the phone\\'s own'} className=\"btn\">Cancel</button><input type=\"text\"><button className=\"btn btn-primary\">Save</button></div>").length).toBe(1)
  })

  it('every dismissal beside a main action carries btn-ghost', () => {
    const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const rel = (f: string) => relative(ROOT, f)
    let dismissals = 0
    const seen: Seen = { settingsKeys: 0, inProps: 0 }
    const hits: string[] = []
    const used = new Set<string>()
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      dismissals += [...stripComments(src).matchAll(new RegExp(`>\\s*${WORD}\\s*</button>`, 'g'))].length
      for (const h of findGreyDismissals(src, seen)) {
        const key = `${rel(f)}: ${h.words}`
        if (key in ALLOWED) used.add(key)
        else hits.push(`${rel(f)}:${h.line}: ${h.words}`)
      }
    }
    expect(dismissals, 'the scan sees the dismissals it guards').toBeGreaterThan(80)
    // The two later paths read real screens: a renamed Settings key or a prop the scan no longer opens fails here.
    expect(seen.settingsKeys, 'the scan reads the Settings key').toBeGreaterThan(20)
    expect(seen.inProps, 'the scan opens markup held by a prop').toBeGreaterThan(20)
    expect(hits, 'a Cancel, Close, Back or Dismiss beside a main action is `btn btn-ghost` (a Settings key: `variant="ghost"`; standard.md, the key family); a grey one reads as a second action').toEqual([])
    expect(Object.keys(ALLOWED).filter((k) => !used.has(k)), 'an ALLOWED entry that no longer matches goes').toEqual([])
  })
})
