/**
 * Reading rows of keys from TSX without a parser, for the guards on how keys stand beside each other
 * (dismissal-key-guard.test.ts, confirm-key-order-guard.test.ts): the elements of a source as a tree
 * (which keys share a parent, and in what order), the family class of a `<button>` and of the Settings
 * pages' key, the words that only dismiss, and the markup a prop holds, read as markup of the screen.
 *
 * What it cannot see: a fragment is its own group (a `<>` arm of a choice is not beside what stands
 * outside it); a key that is the root of one prop is not beside the keys of another prop of the same
 * row (`control` and `actions`); an apostrophe in the words of a prop's markup can end that prop early.
 */
import { stripComments } from './source-text-scan'
import { valueEnd } from './jsx-scan'

export const WORD = '(?:Cancel|Close|Keep|Keep it|Keep editing|Keep running|Back|Dismiss|Not now|Never mind|No thanks|Later)'
/** One side of a choice between two: a dismissal, or what the same key says once its work is done or runs on. */
export const SIDE = `(?:${WORD}|Done|Hide)`
/** The words of a key that only dismisses: one word, a choice between two, or a shared confirm's cancel label. */
export const DISMISSAL = new RegExp(`^\\s*(?:${WORD}|\\{[^{}?]*\\?\\s*['"]${SIDE}['"]\\s*:\\s*['"]${SIDE}['"]\\s*\\}|\\{\\s*cancelLabel\\s*\\})\\s*$`)

export interface El { name: string; attrs: string; innerStart: number; innerEnd: number; line: number; parent: El | null; kids: El[] }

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
export const className = (attrs: string) => {
  const at = attrs.search(/\bclassName=/)
  if (at < 0) return ''
  const from = at + 'className='.length
  return attrs.slice(from, valueEnd(attrs, from))
}
export const has = (cls: string, name: string) => new RegExp(`(^|[\\s'"\`])${name}(?=[\\s'"\`$]|$)`).test(cls)
export const under = (el: El): El[] => el.kids.flatMap((k) => [k, ...under(k)])

/** The Settings pages' key (`SettingsButton`): its `variant` picks the family class (ghost is `btn-ghost`). */
export const SETTINGS_KEY = 'SettingsButton'
/** A Settings key's variant as written: its name, `default` with none, `varies` when it is an expression. */
export const settingsVariant = (attrs: string) =>
  /(?:^|\s)variant="([\w-]+)"/.exec(attrs)?.[1] ?? (/(?:^|\s)variant=(?!\{\s*undefined\s*\})/.test(attrs) ? 'varies' : 'default')
/** A main action: the blue key or the solid red confirm, drawn as a `<button>` or as a Settings key. */
export const isMainKey = (el: El) =>
  el.name === 'button' ? has(className(el.attrs), 'btn-primary')
    : el.name === SETTINGS_KEY && /(?:^|\s)variant=(?:"(?:primary|danger-confirm)"|\{[^}]*['"](?:primary|danger-confirm)['"])/.test(el.attrs)

/** A key of a destructive step: the red label on the plain key, or the solid red confirm. */
export const isDestructive = (el: El) =>
  el.name === 'button' ? has(className(el.attrs), 'btn-danger')
    : el.name === SETTINGS_KEY && /(?:^|\s)variant=(?:"(?:danger|danger-confirm)"|\{[^}]*['"](?:danger|danger-confirm)['"])/.test(el.attrs)
/** The solid red confirm (`btn-primary btn-danger`; a Settings key's `danger-confirm`, also as one arm of an expression). */
export const isSolidConfirm = (el: El) =>
  el.name === 'button' ? has(className(el.attrs), 'btn-danger') && has(className(el.attrs), 'btn-primary')
    : el.name === SETTINGS_KEY && /(?:^|\s)variant=(?:"danger-confirm"|\{[^}]*['"]danger-confirm['"])/.test(el.attrs)

/** The `{...}` values among a tag's attributes, each with where its text starts in them: a prop may hold markup
 *  (a Settings row's `control`, a dialog's `footer`), and its keys are keys of the screen. */
export const braceValues = (attrs: string): { at: number; text: string }[] => {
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

/** A key of the screen: a `<button>` or a Settings key with words of its own, and a parent unless `keysOf` was asked for lone keys. `text` is the piece of
 *  markup it stands in (the source, or what a prop holds): positions of its element are positions in it. */
export interface Key { el: El; text: string; line: number; words: string; inAskCard: boolean; inProp: boolean }

/** Every key of a source, in the source and in the markup its props hold. `lone` also gives a key that has no
 *  parent element in its piece of markup (a prop's only element: `control={<SettingsButton>Remove</SettingsButton>}`),
 *  for a guard that reads a key on its own; its `el.parent` is null. */
export function keysOf(src: string, lone = false): Key[] {
  const out: Key[] = []
  walk(stripComments(src), 0, false, false, out, lone)
  return out
}

/** One piece of markup: the source, or the markup a prop holds (`lineBase` lines above it, `askCard` when the
 *  element that holds it is in an ask card's answer row). */
function walk(text: string, lineBase: number, askCard: boolean, inProp: boolean, out: Key[], lone: boolean): void {
  for (const el of elements(text)) {
    let inAskCard = askCard
    for (let p: El | null = el.parent; p; p = p.parent) if (p.attrs.includes('ask-card-answer')) inAskCard = true
    if (el.attrs.includes('<')) {
      const attrsAt = el.innerStart - 1 - el.attrs.length
      for (const v of braceValues(el.attrs)) {
        if (v.text.includes('<')) walk(v.text, lineBase + text.slice(0, attrsAt + v.at).split('\n').length - 1, inAskCard || el.attrs.includes('ask-card-answer'), true, out, lone)
      }
    }
    if (!(el.name === 'button' || el.name === SETTINGS_KEY) || el.innerEnd < 0 || (!el.parent && !lone)) continue
    out.push({ el, text, line: lineBase + el.line, words: text.slice(el.innerStart, el.innerEnd), inAskCard, inProp })
  }
}
