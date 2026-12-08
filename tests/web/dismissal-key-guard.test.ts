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
 * element. It must carry `btn-ghost`.
 * Left alone: a dismissal with no main action beside it (the plain grey key, as every other text
 * action); a key in an ask card's answer row (`.ask-card-answer`: its keys are grey by the
 * standard's own row for it); a link, an icon or a full-width key; and ALLOWED, with its reason.
 * A key that throws work away or picks something (Discard, Hide event, Only this one) is an action,
 * not a dismissal: it is not read here.
 *
 * What it cannot see: a key that is quiet in only some states passes whatever its condition is, so
 * the condition is the author's to get right; a fragment is its own group (a `<>` arm of a choice is
 * not beside what stands outside it); a main key drawn by a component of its own is not a `<button>`.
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

/** `{ line, words }` of every grey dismissal that stands beside a main action. */
export function findGreyDismissals(src: string): { line: number; words: string }[] {
  const text = stripComments(src)
  const out: { line: number; words: string }[] = []
  for (const el of elements(src)) {
    if (el.name !== 'button' || el.innerEnd < 0 || !el.parent) continue
    const words = text.slice(el.innerStart, el.innerEnd)
    if (!DISMISSAL.test(words)) continue
    const cls = className(el.attrs)
    if (!has(cls, 'btn') || ['btn-ghost', 'btn-link', 'btn-icon', 'btn-block'].some((c) => has(cls, c))) continue
    let inAskCard = false
    for (let p: El | null = el.parent; p; p = p.parent) if (p.attrs.includes('ask-card-answer')) inAskCard = true
    if (inAskCard) continue
    const main = under(el.parent).some((k) => k !== el && k.name === 'button' && has(className(k.attrs), 'btn-primary'))
    if (main) out.push({ line: el.line, words: words.replace(/\s+/g, ' ').trim() })
  }
  return out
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
    // A tag in the words of its parent, an escaped quote in a value, a void tag: the row stays whole.
    expect(findGreyDismissals('<div><button className="btn btn-primary">Next<span aria-hidden="true">›</span></button><button className="btn">Back</button></div>').length).toBe(1)
    expect(findGreyDismissals("<div><button title={'the phone\\'s own'} className=\"btn\">Cancel</button><input type=\"text\"><button className=\"btn btn-primary\">Save</button></div>").length).toBe(1)
  })

  it('every dismissal beside a main action carries btn-ghost', () => {
    const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const rel = (f: string) => relative(ROOT, f)
    let dismissals = 0
    const hits: string[] = []
    const used = new Set<string>()
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      dismissals += [...stripComments(src).matchAll(new RegExp(`>\\s*${WORD}\\s*</button>`, 'g'))].length
      for (const h of findGreyDismissals(src)) {
        const key = `${rel(f)}: ${h.words}`
        if (key in ALLOWED) used.add(key)
        else hits.push(`${rel(f)}:${h.line}: ${h.words}`)
      }
    }
    expect(dismissals, 'the scan sees the dismissals it guards').toBeGreaterThan(80)
    expect(hits, 'a Cancel, Close, Back or Dismiss beside a main action is `btn btn-ghost` (standard.md, the key family); a grey one reads as a second action').toEqual([])
    expect(Object.keys(ALLOWED).filter((k) => !used.has(k)), 'an ALLOWED entry that no longer matches goes').toEqual([])
  })
})
