/**
 * A back key of words draws one mark: the left chevron, seated in `wn-dir-mark` before the words
 * (standard.md: "A direction beside words is the chevron in `wn-dir-mark` (`is-lead` when it comes
 * before the words, a back key)"; a direction is ICON_CHEVRON_LEFT, disclosure-mark-guard.test.ts).
 *
 * 2026-12-18, the UI audit: the keys that leave a page or a pane for its list drew their mark four
 * ways. Six seated the chevron in `wn-dir-mark` (Apps, Letters, Back to inbox, Back to <file>, a
 * repository's Back, the jump rows); two dropped the bare svg beside a span of words (the Threads
 * bar's Threads and Results); two drew an arrow (the thread page's All threads); five had no mark
 * (a board card's Back, Back to tasks, Back to diff, the Time page's Back, a plugin page's link).
 * The user, 2026-11-23: "everything should be one".
 *
 * What this reads (web/src, plugin-store, examples/plugins; comments removed): every `<button>` and
 * `<a>`.
 * 1. None opens with ICON_ARROW_LEFT as its mark: back is the chevron.
 * 2. One that draws ICON_CHEVRON_LEFT beside words seats it in a `wn-dir-mark` span.
 * 3. One whose words say "Back to ..." and that is not the main key (`btn-primary`) holds the mark.
 * 4. One named a back key by its class (`...-back`, `...-back-btn`) that has words holds the mark.
 * A key is reported once, by the first rule it breaks.
 * The mark is a `wn-dir-mark` span, or a plugin's own `<DirectionMark dir="left" />` (a plugin
 * cannot import the host's icons; disclosure-mark-guard keeps that copy the host's).
 * Left alone: a key with no words (an icon key: its label says where it goes); a step back in a
 * form whose word is only "Back" (a dismissal beside the key that goes on: dismissal-key-guard);
 * and ALLOWED, with its reason. The list only gets shorter.
 *
 * What it cannot see: words held in a variable or built by a call; a back key that is neither
 * named so by its class nor says "Back to" (a test id alone names many keys that take something
 * back: Take it back, Split back); a key a component draws (BackToApps is read where it is written).
 *
 * And it is one key (2026-12-20, the UI audit): with the mark in place the back keys of words still
 * came in three looks. Apps and a thread page's All threads were blue words (`btn-link`), the
 * Threads bar's Threads and Results and a repository's Back grey words (`btn-ghost`), Letters and
 * Back to tasks grey capsules (the plain `btn`). The icon keys that go back were the quiet key
 * already.
 * 5. A key that holds the lead mark and words is the quiet key (`btn btn-ghost`, never `btn-link`),
 *    outside `KEEPS_ITS_ROW`, with its reason: a key that stands in a row of plain keys and is one
 *    of them, and the jump rows (rows of a menu).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { stripComments } from './source-text-scan'
import { className, elements, has } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')

/** `<file>: <rule>` that stays, and why. */
const ALLOWED: Record<string, string> = {
  'web/src/components/notes/slash-commands/NoteLinkPanel.tsx: arrow': "not moved yet: the Notes editor's link panel, an icon key (no spec reaches it without a note open)",
  'web/src/components/notes/slash-commands/TaskSearchPanel.tsx: arrow': "not moved yet: the Notes editor's task search panel, an icon key",
  'web/src/components/sessions/ThreadStackHeader.tsx: bare chevron': "the question page's back key, a capsule of its own with a long press and a context menu (words-key-family-guard lists it)",
  'web/src/components/sessions/ThreadReviewSidebar.tsx: bare chevron': 'not a back key: the folded review bar, whose chevron says which way it opens',
  'web/src/pages/NotesPage.tsx: bare chevron': "the phone's way from a note back to the tree, drawn only on a phone (its own 44 px key)",
  'web/src/popout/ExtAskChrome.tsx: bare chevron': "the browser extension's task page head, which seats the chevron in a span of its own",
  'web/src/components/settings/SettingsPaneBack.tsx: bare chevron': 'never drawn today: no Settings pane names a parent',
  'web/src/components/passwords/LockScreens.tsx: back to': "not moved yet: the lock screen's link under its form (Back to unlock)",
  'web/src/apps/mail/AddAccountDialog.tsx: named back': "not moved yet: the add-account form's key back to the provider choice, whose words name the action (change provider)",
  'examples/plugins/walnut-demo/src/web.tsx: back to': "an example page's one link back to its app, drawn as the plain key",
  'web/src/components/sessions/VoiceElsewhereCard.tsx: back to': "the voice card's way back beside Turn off voice: the two plain keys of the design the user chose (2026-12-27), a notice's actions, not a page's back key",
}

/** Files whose back key of words keeps the look of the row it stands in, and why. */
const KEEPS_ITS_ROW: Record<string, string> = {
  'web/src/components/inbox/InboxPane.tsx': 'one key of the list head that says Archived or Back to inbox: a plain key among the plain keys of that line',
  'web/src/components/common/FileContentView.tsx': "a notice's one action (Back to <file>): the plain key every notice's action is",
  'web/src/components/sessions/SessionDiffView.tsx': 'beside Open in Files in the read-only file bar: two plain keys of one line',
  'web/src/components/sessions/SessionPinnedToc.tsx': 'Back to where I was: a row of the outline menu (class 71)',
  'web/src/components/sessions/ThreadMap.tsx': 'Back to where I was: a row of the question map (class 71)',
}

const MARK = /wn-dir-mark|<DirectionMark dir="left"/
/** The lead mark of a back key: the left chevron seated before the words, or a plugin's own copy. */
const LEAD_MARK = /<span\b[^>]*\bclassName="[^"]*\bwn-dir-mark\b[^"]*"[^>]*>\s*\{(?:ICONS\.)?ICON_CHEVRON_LEFT\}\s*<\/span>|<DirectionMark dir="left"[^>]*\/>/
const SEATED = /<span className="wn-dir-mark[^"]*"[^>]*>[\s\S]*?<\/span>/g
const BACK_NAME = /(?:^|-)back(?:-btn|-key)?$/
const text = (inner: string) => inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
/** Words of its own: a letter outside every `{...}`, or an expression that is not only an icon. */
const hasWords = (inner: string) => {
  const flat = text(inner)
  if (/[A-Za-z]/.test(flat.replace(/\{[^{}]*\}/g, ''))) return true
  return [...flat.matchAll(/\{([^{}]*)\}/g)].some((m) => !/^\s*(?:ICONS\.)?ICON_\w+\s*$/.test(m[1]!) && !/ICON_CHEVRON_(?:LEFT|RIGHT)\s*:\s*(?:ICONS\.)?ICON_CHEVRON/.test(m[1]!))
}
const names = (attrs: string) => className(attrs).replace(/[{}'"`$]/g, ' ').split(/\s+/).filter(Boolean)
/** The arrow as the key's own mark: the first thing in it, bare or in a span. */
const ARROW_MARK = /^\s*(?:<span[^>]*>\s*)?\{(?:ICONS\.)?ICON_ARROW_LEFT\}/

/** `{ line, rule, words }` of every back key that draws its mark another way. */
export function findBackKeys(source: string): { line: number; rule: string; words: string }[] {
  const src = stripComments(source)
  const out: { line: number; rule: string; words: string }[] = []
  for (const el of elements(src)) {
    if ((el.name !== 'button' && el.name !== 'a') || el.innerEnd < 0) continue
    const inner = src.slice(el.innerStart, el.innerEnd)
    const said = text(inner)
    const say = (rule: string) => out.push({ line: el.line, rule, words: said.slice(0, 60) })
    const rest = inner.replace(SEATED, ' ')
    if (ARROW_MARK.test(inner)) say('arrow')
    else if (/ICON_CHEVRON_LEFT/.test(rest) && hasWords(rest)) say('bare chevron')
    else if (MARK.test(inner)) continue
    else if (/(?:^|[\s?:('"`{])Back to /.test(said) && !has(className(el.attrs), 'btn-primary')) say('back to')
    else if (names(el.attrs).some((n) => BACK_NAME.test(n)) && hasWords(inner)) say('named back')
  }
  return out
}

/** `{ line, classes, words }` of every key that holds the lead mark and words and is not the quiet key. */
export function findLoudBackKeys(source: string): { line: number; classes: string; words: string }[] {
  const src = stripComments(source)
  const out: { line: number; classes: string; words: string }[] = []
  for (const el of elements(src)) {
    if ((el.name !== 'button' && el.name !== 'a') || el.innerEnd < 0) continue
    const inner = src.slice(el.innerStart, el.innerEnd)
    if (!LEAD_MARK.test(inner) || !hasWords(inner.replace(LEAD_MARK, ' '))) continue
    const cls = className(el.attrs)
    if (has(cls, 'btn') && has(cls, 'btn-ghost') && !has(cls, 'btn-link')) continue
    out.push({ line: el.line, classes: names(el.attrs).join(' '), words: text(inner).slice(0, 60) })
  }
  return out
}

describe('a back key of words draws the lead chevron', () => {
  const files = keyFiles().filter((file) => /Back|ICON_(?:CHEVRON|ARROW)_LEFT|back/.test(readFileSync(file, 'utf8')))
  const found = files.flatMap((file) => findBackKeys(readFileSync(file, 'utf8')).map((k) => ({ ...k, file: relative(ROOT, file), key: `${relative(ROOT, file)}: ${k.rule}` })))

  it('no back key draws its mark another way', () => {
    const grew = found.filter((k) => !ALLOWED[k.key]).map((k) => `${k.file}:${k.line} (${k.rule}) "${k.words}"`)
    expect(grew, `A back key of words takes <span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span> before its words (.claude/skills/walnut-ui-requirements/standard.md, "A direction beside words"):\n${grew.join('\n')}`).toEqual([])
  })

  it('the allowed list holds only what is still there', () => {
    const live = new Set(found.map((k) => k.key))
    expect(Object.keys(ALLOWED).filter((key) => !live.has(key)), 'Fixed: take it off ALLOWED').toEqual([])
  })

  it('finds an arrow, a bare chevron, a Back to with no mark and a named back key with no mark', () => {
    const rules = (src: string) => findBackKeys(src).map((k) => k.rule)
    expect(rules('<div><button className="btn btn-link"><span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_LEFT}</span> All threads</button></div>')).toEqual(['arrow'])
    expect(rules('<div><button className="btn btn-ghost btn-sm x-back">{ICON_CHEVRON_LEFT}<span>Threads</span></button></div>')).toEqual(['bare chevron'])
    expect(rules('<div><button className="btn btn-sm" onClick={close}>Back to diff</button></div>')).toEqual(['back to'])
    expect(rules('<div><button className="btn btn-link kanban-detail-back" data-testid="kanban-detail-back">Back</button></div>')).toEqual(['named back'])
    expect(rules('<div><button className="btn hib-row-btn hib-back-btn">Letters</button></div>')).toEqual(['named back'])
    // A key that only holds an arrow somewhere in its row (a file moved from another) is not a back key.
    expect(rules('<div><button className="tree-row">{name} <span className="renamed-from"><span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_LEFT}</span> old</span></button></div>')).toEqual([])
    // Nor is a key a test id calls back (it takes something back).
    expect(rules('<div><button className="btn btn-sm" data-testid="organize-split-back">Split back</button></div>')).toEqual([])
  })

  it('a back key of words is the quiet key', () => {
    const loud = files
      .map((file) => ({ file, rel: relative(ROOT, file).split('\\').join('/') }))
      .filter(({ rel }) => !(rel in KEEPS_ITS_ROW))
      .flatMap(({ file, rel }) => findLoudBackKeys(readFileSync(file, 'utf8')).map((k) => `${rel}:${k.line} [${k.classes}] "${k.words}"`))
    expect(loud, `A key that goes back to the list a page or pane came from is the quiet key: <button className="btn btn-ghost btn-sm ..."> with the lead chevron before its words (.claude/skills/walnut-ui-requirements/standard.md, the \`.btn-ghost\` row):\n${loud.join('\n')}`).toEqual([])
  })

  it('the files whose back key keeps its row only get fewer', () => {
    const stale = Object.keys(KEEPS_ITS_ROW).filter((rel) => {
      const file = files.find((f) => relative(ROOT, f).split('\\').join('/') === rel)
      return !file || findLoudBackKeys(readFileSync(file, 'utf8')).length === 0
    })
    expect(stale, 'These files hold no back key of words that is not the quiet key: take them off KEEPS_ITS_ROW').toEqual([])
    // An exact count: an entry that leaves lowers it by hand, so a new one cannot take its place.
    expect(Object.keys(KEEPS_ITS_ROW).length).toBe(5)
  })

  it('finds a link, a plain and a hand-made back key of words, and passes the quiet one and an icon key', () => {
    const loud = (src: string) => findLoudBackKeys(src).map((k) => k.classes)
    const mark = '<span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>'
    expect(loud(`<div><button className="btn btn-link apps-back">${mark}Apps</button></div>`)).toEqual(['btn btn-link apps-back'])
    expect(loud(`<div><button className="btn btn-sm hib-row-btn hib-back-btn">${mark}Letters</button></div>`)).toEqual(['btn btn-sm hib-row-btn hib-back-btn'])
    expect(loud(`<div><button className="jump-back-row">${mark}Back to where I was</button></div>`)).toEqual(['jump-back-row'])
    expect(loud(`<div><button className="btn btn-ghost btn-link x-back">${mark}Back</button></div>`)).toEqual(['btn btn-ghost btn-link x-back'])
    // The mark is read however its span's classes are written.
    expect(loud('<div><button className="btn btn-link"><span aria-hidden="true" className="x wn-dir-mark">{ICONS.ICON_CHEVRON_LEFT}</span>Back</button></div>')).toEqual(['btn btn-link'])
    expect(loud('<div><button className="btn" data-testid="time-task-back"><DirectionMark dir="left" />Back</button></div>')).toEqual(['btn'])
    expect(loud(`<div><button className="btn btn-ghost btn-sm apps-back">${mark}Apps</button></div>`)).toEqual([])
    expect(loud(`<div><button className="btn btn-ghost">${mark}Back</button></div>`)).toEqual([])
    expect(loud('<div><button className="btn btn-ghost"><DirectionMark dir="left" />Back</button></div>')).toEqual([])
    // An icon key holds no words: its label says where it goes.
    expect(loud('<div><button className="btn btn-icon btn-sm" aria-label="Back to the org">{ICON_CHEVRON_LEFT}</button></div>')).toEqual([])
  })

  it('passes the seated chevron, a plugin mark, an icon key, a form step back and a main key', () => {
    const rules = (src: string) => findBackKeys(src).map((k) => k.rule)
    expect(rules('<div><button className="btn btn-link apps-back"><span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>Apps</button></div>')).toEqual([])
    expect(rules('<div><button className="btn btn-sm">{archived ? <><span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>Back to inbox</> : \'Archived\'}</button></div>')).toEqual([])
    expect(rules('<div><button className="btn btn-ghost" data-testid="time-task-back"><DirectionMark dir="left" />Back</button></div>')).toEqual([])
    expect(rules('<div><button className="btn btn-icon btn-sm fb-back" aria-label="Back to all filters">{ICON_CHEVRON_LEFT}</button></div>')).toEqual([])
    expect(rules('<div><button className="btn btn-sm btn-ghost" onClick={back}>Back</button><button className="btn btn-sm btn-primary">Next</button></div>')).toEqual([])
    expect(rules('<div><button className="btn btn-primary" onClick={go}>Back to inbox</button></div>')).toEqual([])
  })
})
