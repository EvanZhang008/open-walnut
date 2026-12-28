/**
 * Every fold on a card closes the same way it opens (2026-12-21, the user: pressing "Load earlier · N"
 * on a thread card is good, but he could not fold it back; the lead: everything on a card that opens,
 * Description, Load earlier and the rest, closes the same way). The class: a DisclosureButton drawn in
 * one state only, a chevron that turns one way.
 *
 * Walks every .tsx under web/src/components/org and fails on a DisclosureButton whose
 *  - `expanded` is a literal (`{false}`, `{true}`): it can only ever say one state;
 *  - press only opens: an inline handler that sets a literal `true` and negates nothing
 *    (`() => setOpen(true)`), or a handler of the same file whose body does the same;
 *  - draw is guarded by the negation of its own `expanded` (`!open && <DisclosureButton expanded={open}`):
 *    it goes once he opens it, so nothing is left to fold back;
 * unless it is listed below with why it is not a fold (it opens another view). A plain
 * `<button aria-expanded>` is not walked: the card's folds are the shared DisclosureButton (standard.md);
 * the one plain one in this folder today, Router settings, opens a dialog.
 * The browser half: tests/e2e/browser/thread-card-formal.spec.ts (press, press again, the boxes held, focus kept).
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { blankComments } from '../helpers/source-literals.js'
import { openingTag } from '../helpers/text-box-sites.js'

const ROOT = join(__dirname, '../..')
const ORG = join(ROOT, 'web/src/components/org')

/** `file:data-testid` → why it is not a fold. */
const NOT_A_FOLD: Record<string, string> = {
  'web/src/components/org/thread-card-boxes.tsx:org-thread-earlier-answers': 'the compact card above a chat: its line opens the thread whole in another view (the Threads view, or the chat\'s Threads), where it folds by its own controls',
  'web/src/components/org/thread-reply-entries.tsx:org-thread-earlier-answers': 'the same line on the card without boxes: it opens the thread whole in another view',
  'web/src/components/org/thread-light-conversation.tsx:thread-time-line': 'the same line in the lighter list: its item has the same Show less at its head',
  'web/src/components/org/ThreadTimeList.tsx:thread-time-line': 'the one line of a read conversation: opened, its item is drawn whole with a Show less at its head (thread-time-fold) that folds it back',
}

interface Tag { file: string; at: number; tag: string; testid: string | null; expanded: string | null; onClick: string | null }

/** The end (exclusive) of the `{...}` that opens at `i`, braces balanced (an attribute's value, a handler's body). */
function braceEnd(src: string, i: number): number {
  let depth = 0
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}' && --depth === 0) return j + 1
  }
  return src.length
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}=`).exec(tag)
  if (!m) return null
  const at = m.index + m[0].length
  if (tag[at] === '"') return tag.slice(at + 1, tag.indexOf('"', at + 1))
  if (tag[at] === '{') return tag.slice(at + 1, braceEnd(tag, at) - 1).trim()
  return null
}

/** Every DisclosureButton of a source whose comments are blanked (blankComments: same offsets). */
function disclosureTags(file: string, src: string): Tag[] {
  const out: Tag[] = []
  for (let i = src.indexOf('<DisclosureButton'); i >= 0; i = src.indexOf('<DisclosureButton', i + 1)) {
    const tag = openingTag(src, i)
    out.push({ file, at: i, tag, testid: attr(tag, 'data-testid'), expanded: attr(tag, 'expanded'), onClick: attr(tag, 'onClick') })
  }
  return out
}

/** `open` of `expanded={open}` or `expanded={!folded}`, as a pattern; none for anything else. */
const stateOf = (expanded: string | null): string | null => (expanded && /^!?[\w.]+$/.test(expanded) ? expanded.replace(/^!/, '').replace(/\./g, '\\.') : null)

/**
 * Sets a literal `true` and never turns the state it shows back: no `!open` of its own state, no
 * `(v) => !v`, no `false` set beside it. A guard clause's `!` (`if (!ready) return`) is no way back.
 */
function onlyOpens(code: string, expanded: string | null): boolean {
  if (!/\b[\w.]+\(\s*true\s*\)/.test(code) || /\b[\w.]+\(\s*false\s*\)/.test(code)) return false
  const v = stateOf(expanded)
  if (v && new RegExp(`!\\s*${v}\\b`).test(code)) return false
  return !/\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*!\s*\1\b/.test(code)
}

/** The body of `const name = (...) => ...` or `function name(...) {...}` in the file. */
function handlerBody(src: string, name: string): string | null {
  const m = new RegExp(`(?:const\\s+${name}\\s*=[^=;]*?=>|function\\s+${name}\\s*\\([^)]*\\)[^{]*)\\s*`).exec(src)
  if (!m) return null
  const at = m.index + m[0].length
  if (src[at] === '{') return src.slice(at, braceEnd(src, at))
  const nl = src.indexOf('\n', at)
  return src.slice(at, nl < 0 ? undefined : nl)
}

/** What is wrong with one DisclosureButton (`src` with its comments blanked), or nothing. */
function oneWay(t: Tag, src: string): string | null {
  if (t.expanded === 'false' || t.expanded === 'true') return `expanded={${t.expanded}} is a literal: it says one state only`
  if (t.onClick) {
    const inline = /=>/.test(t.onClick) || /^\w+\(/.test(t.onClick)
    const code = inline ? t.onClick : /^[A-Za-z_$][\w$]*$/.test(t.onClick) ? handlerBody(src, t.onClick) : null
    if (code && onlyOpens(code, t.expanded)) return `its press only opens (${t.onClick})`
  }
  const v = stateOf(t.expanded)
  if (!v) return null
  const before = src.slice(Math.max(0, t.at - 400), t.at)
  const negated = t.expanded!.startsWith('!')
  // `{x && !open && (<div>…<DisclosureButton expanded={open}`: the last such condition still open at
  // the tag (no sibling expression closed after it), gone once open (`folded &&` for `expanded={!folded}`).
  const conds = [...before.matchAll(/\{([^{}]*?)&&\s*[(<]/g)].filter((m) => !/\)\s*\}|\/>\s*\}|<\/[\w.]*>\s*\}/.test(before.slice(m.index! + m[0].length)))
  const last = (conds.length ? conds[conds.length - 1]![1]! : '').trim()
  const hides = negated ? new RegExp(`(?<![!\\w.])${v}\\s*(&&|$)`) : new RegExp(`!${v}\\s*(&&|$)`)
  if (hides.test(last)) return `drawn only while folded ({${last} && ...}): once open nothing folds it back`
  // `{open ? null : <DisclosureButton expanded={open}` and `{!open ? <DisclosureButton expanded={open}`.
  const tail = before.trimEnd()
  const hidden = new RegExp(`\\{\\s*${negated ? '!\\s*' : ''}${v}\\s*\\?\\s*(?:null|false|undefined)\\s*:\\s*\\(?$`)
  const shown = new RegExp(`\\{\\s*${negated ? '' : '!\\s*'}${v}\\s*\\?\\s*\\(?$`)
  if (hidden.test(tail) || shown.test(tail)) return 'drawn only while folded (a ternary): once open nothing folds it back'
  return null
}

function tsxUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tsxUnder(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []))
}

describe('every fold on a card in web/src/components/org closes as it opens', () => {
  const files = tsxUnder(ORG).map((p) => ({ file: relative(ROOT, p), raw: blankComments(readFileSync(p, 'utf8')) }))
  const tags = files.flatMap(({ file, raw }) => disclosureTags(file, raw).map((t) => ({ t, raw })))

  it('walks the DisclosureButtons it guards (the walk is not empty)', () => {
    expect(tags.length).toBeGreaterThan(10)
    expect(tags.some(({ t }) => t.testid === 'org-thread-history' && t.file.endsWith('thread-card-boxes.tsx'))).toBe(true)
  })

  it('no DisclosureButton opens one way, unless it opens another view', () => {
    const bad = tags.flatMap(({ t, raw }) => {
      const why = oneWay(t, raw)
      return why && !NOT_A_FOLD[`${t.file}:${t.testid}`] ? [`${t.file} ${t.testid ?? '(no testid)'}: ${why}`] : []
    })
    expect(bad, 'a fold he opens must close by the same control (2026-12-21: Load earlier could not be folded back)').toEqual([])
  })

  it('every listed exception is still drawn and still one way (no stale entries)', () => {
    for (const key of Object.keys(NOT_A_FOLD)) {
      const hit = tags.find(({ t }) => `${t.file}:${t.testid}` === key)
      expect(hit, `${key} is listed but not drawn`).toBeTruthy()
      expect(oneWay(hit!.t, hit!.raw), `${key} folds both ways now: drop it from the list`).not.toBeNull()
    }
  })

  it('catches each shape of a one-way fold (invented snippets)', () => {
    const check = (raw: string) => disclosureTags('x.tsx', raw).map((t) => oneWay(t, raw))
    // A guard clause's `!` is no way back; a ternary draw that hides it once open is one way too.
    expect(check(`return <DisclosureButton expanded={open} onClick={() => { if (!ready) return; setOpen(true) }}>More</DisclosureButton>`)[0]).toMatch(/only opens/)
    expect(check(`return (<>\n      {open ? null : <DisclosureButton expanded={open} onClick={() => setOpen(!open)}>More</DisclosureButton>}</>)`)[0]).toMatch(/only while folded/)
    expect(check(`return (<>\n      {!open ? (\n        <DisclosureButton expanded={open} onClick={() => setOpen(!open)}>More</DisclosureButton>\n      ) : null}</>)`)[0]).toMatch(/only while folded/)
    // A sibling closed before it says nothing of its own draw; a `>` inside a quoted title ends no tag.
    expect(check(`return (<>\n      {rows && !open && <span>Hidden</span>}\n      <DisclosureButton expanded={open} onClick={() => setOpen((v) => !v)}>More</DisclosureButton></>)`)).toEqual([null])
    expect(check(`return <DisclosureButton title="a > b" expanded={false} onClick={go}>More</DisclosureButton>`)[0]).toMatch(/literal/)
    // The shape that shipped: drawn only while folded, a literal state, a press that only opens.
    expect(check(`const load = () => { keep.current = 1; setOpen(true); };\n  return (<>\n      {rows && !open && (\n        <DisclosureButton expanded={false} onClick={load}>Load earlier</DisclosureButton>\n      )}</>)`)[0]).toMatch(/literal/)
    expect(check(`const load = () => { keep.current = 1; setOpen(true); };\n  return <DisclosureButton expanded={open} onClick={load}>More</DisclosureButton>`)[0]).toMatch(/only opens/)
    expect(check(`return <DisclosureButton expanded={open} onClick={() => setOpen(true)}>More</DisclosureButton>`)[0]).toMatch(/only opens/)
    expect(check(`return (<>\n      {rows && !open && (\n        <DisclosureButton expanded={open} onClick={() => setOpen(!open)}>More</DisclosureButton>\n      )}</>)`)[0]).toMatch(/only while folded/)
    // Folds both ways: none of them.
    expect(check(`return (<>\n      {rows && (\n        <DisclosureButton expanded={open} onClick={() => setOpen(!open)}>More</DisclosureButton>\n      )}</>)`)).toEqual([null])
    expect(check(`const toggle = () => { setOpen(!open); };\n  return <DisclosureButton expanded={open} onClick={toggle}>More</DisclosureButton>`)).toEqual([null])
    expect(check(`return <DisclosureButton expanded={!folded} onClick={() => setFolded(!folded)}>Brief</DisclosureButton>`)).toEqual([null])
  })
})
