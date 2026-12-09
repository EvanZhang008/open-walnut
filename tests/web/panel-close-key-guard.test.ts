/**
 * The key that closes a panel, drawer, popover, reader or pane is one key: the button family's icon key
 * (`btn btn-icon`, 24 px with `btn-sm`; buttons.css) drawing ICON_CLOSE. A dialog's is the same key marked
 * `wn-dialog-close`, a card's or notice's is NoticeClose (tests/web/notice-close-guard.test.ts). Until
 * 2026-12-08 about 35 of them had a look of their own: a bare cross in a box from 6.6x14 to 24.6x26 px,
 * hand-made circles of 22, 24 and 26 px, and six different drawings of the cross, most with no fill under
 * the pointer. standard.md "The close key" holds the rule.
 *
 * The scan starts from the drawing, not from a name: every `<button>` that holds only icons and draws a
 * cross, however the cross is drawn (the two family icons, a component or a constant named for it, an svg
 * of two diagonal strokes). It fails when such a key:
 *  - draws a cross of its own (there are two crosses: ICON_CLOSE in a family icon key, ICON_CROSS at the
 *    size of the text in a chip's or row's remove);
 *  - draws ICON_CLOSE and is not `btn btn-icon`;
 *  - says it closes (a class ending in `-close` or `-dismiss`, a label that starts with Close, Hide,
 *    Dismiss or Exit) and draws ICON_CROSS;
 *  - draws ICON_CROSS inside a family icon key (the family sizes its svg; the em-sized cross is not for it).
 * And when a stylesheet gives a close key's own class, or the class of an icon key converted with it, a box
 * again (a size, padding, border, radius, fill, colour, font, ring or shadow), or sizes the svg inside it:
 * the class only places the key.
 * Keys with a look of their own are listed with why; a listed entry that no longer matches fails, so the
 * lists only shrink. Not read: an element that is not a `<button>` (a note tab's close is a span inside the
 * tab's button; none closes a panel today).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments, sourceLiterals } from '../helpers/source-literals'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIRS = ['web/src', 'plugin-store', 'examples/plugins']

/** `file:class` of a key that draws a cross and keeps a look of its own, and why. */
const ALLOWED: Record<string, string> = {
  'web/src/components/common/Lightbox.tsx:lightbox-close': 'on the image viewer\'s dark stage: white, 44 px, in its corner',
  'web/src/components/notes/NoteZoom.tsx:lightbox-close': 'the same key on the note image viewer\'s dark stage',
  'web/src/components/chat/camera/CameraDock.tsx:camera-round': 'on the camera\'s dark stage, one of its round keys',
  'web/src/components/sessions/SessionTerminalPane.tsx:session-terminal-pane-close': 'on the terminal\'s own dark surface, in its 20 px pane strip',
  'web/src/components/sessions/SessionTerminal.tsx:session-terminal-tab-close': 'a terminal tab\'s close, inside the tab',
  'web/src/components/sessions/SessionTaskbar.tsx:session-taskbar-close': 'the taskbar\'s chips are tabs of open sessions: the close inside a chip is the chip\'s, 22 px with a smaller cross',
  'web/src/components/chat/ChatInput.tsx:pill-close': 'the task pill\'s remove ("Clear task focus"), inside the pill',
  'web/src/components/sessions/ComposerThreadPill.tsx:pill-close': 'the thread pill\'s remove, inside the pill',
  'web/src/components/notes/NotesChatSwitcher.tsx:notes-chat-switcher-close': 'a row\'s remove in the chat list (delete this chat, close this session), inside the row',
  'web/src/components/dock/FocusDock.tsx:dock-task-unpin': 'a dock chip\'s unpin; in full screen the same chip key leaves it',
  'web/src/components/sessions/ThreadMapArchive.tsx:thread-map-archive': 'a thread map row\'s archive, inside the row at 10 px, out of the Tab order; it draws the thread icons\' cross',
  // Removes and clears that draw the panel cross at a size their own class gives it. A remove's cross is ICON_CROSS: owed.
  'web/src/components/topics/TopicSidePanel.tsx:topic-member-remove': 'a member row\'s remove, inside the row',
  'web/src/components/notes/NotesBookmarksGroup.tsx:notes-bookmark-remove': 'a bookmark row\'s remove, inside the row',
  'web/src/components/tasks/ViewDropdown.tsx:vd-sc-x': 'a chip\'s remove, inside the chip',
  'web/src/components/tasks/FilterOverflowMenu.tsx:fb-chip-x': 'a filter chip\'s remove, inside the chip',
  'web/src/components/tasks/ViewDropdown.tsx:vd-search-clear': 'a search input\'s clear, inside the input',
  'web/src/components/common/SearchField.tsx:wn-field-key': 'the search field\'s clear: the field\'s own key (wn-field-key)',
}

/** A stylesheet rule that sizes a close key's own class for a reason of its place: `file: selector`, and why. */
const ALLOWED_BOX: Record<string, string> = {
  'web/src/styles/globals.css: .main-page.has-mobile-session .session-panel-close': 'a phone\'s session header: the key itself is the 44 px target',
  'web/src/styles/phone-fixes.css: .app-shell-navigation .draft-session-panel .session-panel-close': 'a phone\'s draft header: the key itself is the 44 px target',
}

/** Icon keys that shared a close key's hand-made rule and became family keys with it: their classes place them too. */
const SIBLINGS = ['thread-card-expand', 'thread-half-split', 'trigger-picker-back', 'org-side-lock', 'fv-search-nav', 'engine-settings-about']

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function walk(dir: string, ext: RegExp): string[] {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) return []
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'dist') return []
    const rel = path.join(dir, e.name)
    return e.isDirectory() ? walk(rel, ext) : ext.test(e.name) ? [rel] : []
  })
}

/** A source without its comments (their apostrophes and tags never reach the scan); every index keeps its place. */
export const withoutComments = (src: string): string => blankComments(src)

type Button = { line: number; open: string; inner: string }

/** Every `<button ...>...</button>` of a source: its opening tag (through braces and strings) and what it holds.
 *  `raw` counts the tags the text has, `seen` the ones read (a self-closing one too): they differ when a tag was lost. */
export function buttons(source: string): { list: Button[]; raw: number; seen: number } {
  const src = withoutComments(source)
  const list: Button[] = []
  let seen = 0
  let at = 0
  for (;;) {
    const start = src.indexOf('<button', at)
    if (start < 0) break
    at = start + 7
    if (/[\w-]/.test(src[at] ?? '')) continue
    let depth = 0
    let quote = ''
    let i = at
    for (; i < src.length; i++) {
      const c = src[i]
      if (quote) { if (c === quote && src[i - 1] !== '\\') quote = ''; continue }
      if (c === '"' || c === '\'' || c === '`') { quote = c; continue }
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0 && src[i - 1] !== '=') break
    }
    const open = src.slice(start, i + 1)
    seen++
    if (open.endsWith('/>')) continue
    const end = src.indexOf('</button>', i)
    if (end < 0 || src.slice(i, end).includes('<button')) continue
    list.push({ line: src.slice(0, start).split('\n').length, open, inner: src.slice(i + 1, end) })
    at = end
  }
  return { list, raw: (src.match(/<button(?![\w-])/g) ?? []).length, seen }
}

/** The class tokens a tag writes (the fixed words of a template or of a conditional too). */
export function classTokens(open: string): string[] {
  const at = open.indexOf('className=')
  if (at < 0) return []
  const rest = open.slice(at + 10)
  let text = ''
  if (rest[0] === '"') text = rest.slice(1, rest.indexOf('"', 1))
  else {
    let depth = 0
    let i = 0
    for (; i < rest.length; i++) { if (rest[i] === '{') depth++; else if (rest[i] === '}' && --depth === 0) break }
    text = rest.slice(1, i).replace(/\$\{/g, ' ').replace(/[^\w\s-]/g, ' ')
  }
  return text.split(/\s+/).filter((t) => /^[a-z][\w-]*$/.test(t) && t.includes('-') || t === 'btn')
}

/** The words a tag can say it does: every string in its aria-label and its title (both arms of a conditional). */
export function labels(open: string): string[] {
  const out: string[] = []
  for (const attr of ['aria-label', 'title']) {
    const at = open.indexOf(attr + '=')
    if (at < 0) continue
    const rest = open.slice(at + attr.length + 1)
    if (rest[0] === '"') { out.push(rest.slice(1, rest.indexOf('"', 1))); continue }
    let depth = 0
    let i = 0
    for (; i < rest.length; i++) { if (rest[i] === '{') depth++; else if (rest[i] === '}' && --depth === 0) break }
    for (const l of sourceLiterals(rest.slice(0, i))) if (l.quote !== '/') out.push(l.value)
  }
  return out
}

/** Only icons inside, no words: svgs, icon and hint components, and expressions with no text of their own. */
export function iconAlone(inner: string): boolean {
  const rest = inner
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
    .replace(/<(?:[A-Z]\w*)?(?:Icon|Hint)\b[^<>]*\/>/g, '')
    .replace(/\{[\w\s.!?:&|()]*\}/g, '')
  return rest.trim() === '' && /ICON|GLYPH|<svg|Icon\b/.test(inner)
}

/** The strokes of an svg, when it is only straight strokes: `<line>`s and paths of M, L and l. */
function strokes(svg: string): Array<[number, number]> | null {
  if (/<(circle|rect|ellipse|polyline|polygon|text|use)\b/.test(svg)) return null
  const out: Array<[number, number]> = []
  for (const m of svg.matchAll(/<line\b[^>]*>/g)) {
    const n = (k: string) => Number(new RegExp(`\\b${k}=\\{?["']?(-?[\\d.]+)`).exec(m[0])?.[1] ?? NaN)
    out.push([n('x2') - n('x1'), n('y2') - n('y1')])
  }
  for (const m of svg.matchAll(/\bd=\{?["'`]([^"'`]*)["'`]/g)) {
    if (/[^MmLl\d\s.,-]/.test(m[1])) return null
    let cmd = ''
    let x = 0
    let y = 0
    let fresh = false
    const parts = m[1].match(/[MmLl]|-?\d*\.?\d+/g) ?? []
    for (let i = 0; i < parts.length; i++) {
      if (/[MmLl]/.test(parts[i])) { cmd = parts[i]; fresh = cmd === 'M' || cmd === 'm'; continue }
      const a = Number(parts[i])
      const b = Number(parts[++i])
      const rel = cmd === 'l' || cmd === 'm'
      const nx = rel ? x + a : a
      const ny = rel ? y + b : b
      if (!fresh) out.push([nx - x, ny - y])
      // After a moveto the next pairs are linetos.
      if (fresh) { fresh = false; cmd = cmd === 'm' ? 'l' : 'L' }
      x = nx; y = ny
    }
  }
  return out
}

/** A cross that is not one of the two family icons: a component or constant named for it, or two diagonal strokes. */
export function ownCross(inner: string): boolean {
  if (/<(?:Thread)?CloseIcon\b|\bICON\.(?:close|cross)\b/.test(inner)) return true
  if (/\b(?!ICON_CLOSE\b|ICON_CROSS\b)[A-Z_]*(?:CLOSE|CROSS)[A-Z_]*\b/.test(inner)) return true
  for (const m of inner.matchAll(/<svg[\s\S]*?<\/svg>/g)) {
    const s = strokes(m[0])
    if (s && s.length === 2 && s.every(([dx, dy]) => dx !== 0 && Math.abs(dx) === Math.abs(dy)) && Math.sign(s[0][0] * s[0][1]) !== Math.sign(s[1][0] * s[1][1])) return true
  }
  return false
}

const CLOSES = /^(Close|Hide|Dismiss|Exit)\b/
const isCloseClass = (t: string) => /(^|-)(close|dismiss)$/.test(t)
const FAMILY = /^(btn|btn-[\w-]+|wn-[\w-]+)$/

type Key = { rel: string; line: number; tokens: string[]; own: string[]; close: boolean; problem: string }

/** Every icon-alone key of a source that draws a cross: whether it is a close key, and what is wrong with it. */
export function crossKeys(rel: string, src: string): { keys: Key[]; allowed: string[]; lost: number } {
  const keys: Key[] = []
  const allowed: string[] = []
  const all = buttons(src)
  for (const b of all.list) {
    if (!iconAlone(b.inner)) continue
    const hostClose = /\bICON_CLOSE\b/.test(b.inner)
    const hostCross = /\bICON_CROSS\b/.test(b.inner)
    // A plugin cannot import the host's icons: it draws the same cross in a CloseIcon of its own.
    const pluginClose = !rel.startsWith('web/src/') && /<CloseIcon\b/.test(b.inner)
    const own = !pluginClose && ownCross(b.inner)
    if (!hostClose && !hostCross && !pluginClose && !own) continue
    const tokens = classTokens(b.open)
    const mine = tokens.filter((t) => !FAMILY.test(t))
    const listed = tokens.map((t) => `${rel}:${t}`).find((k) => ALLOWED[k])
    if (listed) { allowed.push(listed); continue }
    const family = tokens.includes('btn') && tokens.includes('btn-icon')
    const says = tokens.some(isCloseClass) || labels(b.open).some((l) => CLOSES.test(l))
    const problem = own ? 'draws a cross of its own: draw ICON_CLOSE in a `btn btn-icon` (ICON_CROSS in a chip\'s remove)'
      : (hostClose || pluginClose) && !family ? 'draws ICON_CLOSE outside the family\'s icon key: write it `btn btn-icon btn-sm`'
        : hostCross && family ? 'draws ICON_CROSS inside a family icon key: draw ICON_CLOSE'
          : hostCross && says ? 'closes with the chip\'s cross: write it `btn btn-icon btn-sm` drawing ICON_CLOSE'
            : ''
    keys.push({ rel, line: b.line, tokens, own: mine, close: hostClose || pluginClose, problem })
  }
  return { keys, allowed, lost: all.raw - all.seen }
}

const BOX = /(?:^|;)\s*(width|height|min-width|min-height|max-width|max-height|inline-size|block-size|aspect-ratio|padding(?:-[a-z-]+)?|border(?:-[a-z-]+)?|background(?:-[a-z-]+)?|color|font|font-size|line-height|box-shadow|outline(?:-[a-z-]+)?)\s*:/
const SVG_BOX = /(?:^|;)\s*(width|height|stroke-width)\s*:/

/** A selector list split at its top-level commas. */
function selectors(list: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++
    else if (list[i] === ')') depth--
    else if (list[i] === ',' && depth === 0) { out.push(list.slice(from, i)); from = i + 1 }
  }
  out.push(list.slice(from))
  return out.map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)
}

/** Rules that give one of the classes a box, or size the svg inside it. */
export function boxRules(rel: string, css: string, classes: Set<string>): string[] {
  const out: string[] = []
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  for (const m of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const box = BOX.test(m[2])
    const svgBox = SVG_BOX.test(m[2])
    if (!box && !svgBox) continue
    for (const sel of selectors(m[1])) {
      // What a :has() or :not() names is not what the rule styles.
      const bare = sel.replace(/:(?:has|not)\((?:[^()]|\([^()]*\))*\)/g, '')
      const parts = bare.split(/\s*[>+~]\s*|\s+/)
      const subject = parts[parts.length - 1] ?? ''
      const names = (s: string) => [...s.matchAll(/\.([\w-]+)/g)].map((x) => x[1])
      const onKey = box && names(subject).some((c) => classes.has(c))
      const onSvg = svgBox && /^(svg|\.wn-cross)\b/.test(subject) && names(parts[parts.length - 2] ?? '').some((c) => classes.has(c))
      if (!onKey && !onSvg) continue
      const key = `${rel}: ${sel}`
      if (ALLOWED_BOX[key]) { out.push(`allowed ${key}`); continue }
      out.push(`${rel}:${plain.slice(0, m.index).split('\n').length}: ${sel} { ${m[2].trim().replace(/\s+/g, ' ').slice(0, 120)} }`)
    }
  }
  return out
}

describe('a panel\'s close key is the family\'s icon key', () => {
  const sources = DIRS.flatMap((d) => walk(d, /\.tsx$/)).map((rel) => ({ rel, src: read(rel) }))
  const scans = sources.map(({ rel, src }) => ({ rel, ...crossKeys(rel, src) }))
  const keys = scans.flatMap((s) => s.keys)

  it('the scan reads every button', () => {
    expect(scans.filter((s) => s.lost !== 0).map((s) => `${s.rel}: ${s.lost} <button> tag(s) not read`)).toEqual([])
    // 81 close keys and 18 removes drew a cross on 2026-12-08.
    expect(keys.filter((k) => k.close).length).toBeGreaterThan(70)
    expect(keys.length).toBeGreaterThan(90)
  })

  it('every key that draws a cross draws one of the two, and a close key is `btn btn-icon` drawing ICON_CLOSE', () => {
    const bad = keys.filter((k) => k.problem).map((k) => `${k.rel}:${k.line}: [${k.tokens.join(' ')}] ${k.problem}`)
    expect(bad, 'a close key: `className="btn btn-icon btn-sm <own-class>"` with {ICON_CLOSE} inside; the own class only places it').toEqual([])
  })

  it('no stylesheet gives a close key\'s own class a box', () => {
    // A key's own classes: the ones no other element of the app carries (a shared helper class is not the key's).
    const all = sources.map((s) => withoutComments(s.src)).join('\n')
    const uses = (c: string) => (all.match(new RegExp(`className=[^\\n]*(?<![\\w-])${c}(?![\\w-])`, 'g')) ?? []).length
    const closeKeys = keys.filter((k) => k.close && !k.problem)
    const count = new Map<string, number>()
    for (const k of closeKeys) for (const c of k.own) count.set(c, (count.get(c) ?? 0) + 1)
    const classes = new Set([...[...count].filter(([c, n]) => uses(c) <= n).map(([c]) => c), ...SIBLINGS])
    expect(classes.size, 'the close keys\' own classes are found').toBeGreaterThan(40)
    const found = DIRS.flatMap((d) => walk(d, /\.css$/)).flatMap((rel) => boxRules(rel, read(rel), classes))
    expect(found.filter((f) => !f.startsWith('allowed ')), 'the family draws the key (buttons.css); its own class keeps placement only (margin, position, flex)').toEqual([])
    expect(Object.keys(ALLOWED_BOX).filter((k) => !found.includes(`allowed ${k}`)), 'a listed rule that is gone or changed: take it off the list').toEqual([])
  })

  it('every listed exception is still a key with a look of its own, so the list only shrinks', () => {
    const hit = new Set(scans.flatMap((s) => s.allowed))
    expect(Object.keys(ALLOWED).filter((k) => !hit.has(k)), 'a listed key that no longer draws a cross alone: take it off the list').toEqual([])
  })

  it('the scan tells each form of the key, and leaves a remove and a text key alone', () => {
    const bad = (jsx: string, rel = 'web/src/x.tsx') => crossKeys(rel, jsx).keys.map((k) => k.problem.split(':')[0])
    // The key as the standard writes it; with a hint that shows on a condition; with the icon picked on one.
    expect(bad('<button type="button" className="btn btn-icon btn-sm foo-close" aria-label="Close">{ICON_CLOSE}</button>')).toEqual([''])
    expect(bad('<button className={`btn btn-icon foo-close${on ? " is-on" : ""}`} onClick={() => { if (a > b) close() }}>{ICONS.ICON_CLOSE}{!full && <ShortcutHint command="x" />}</button>')).toEqual([''])
    // ICON_CLOSE in a box of its own.
    expect(bad('<button className="foo-close">{ICON_CLOSE}</button>')).toEqual(['draws ICON_CLOSE outside the family\'s icon key'])
    // The chip's cross on a key that closes: by its class, by its label, by one arm of its label.
    expect(bad('<button className="foo-close" onClick={close}>{ICON_CROSS}</button>')).toEqual(['closes with the chip\'s cross'])
    expect(bad('<button className="foo-x" aria-label="Dismiss">{ICON_CROSS}</button>')).toEqual(['closes with the chip\'s cross'])
    expect(bad('<button className="foo-x" title={full ? \'Exit full screen\' : \'Unpin\'}>{ICON_CROSS}</button>')).toEqual(['closes with the chip\'s cross'])
    expect(bad('<button className="btn btn-icon btn-sm foo-x" aria-label={`Remove ${name}`}>{ICON_CROSS}</button>')).toEqual(['draws ICON_CROSS inside a family icon key'])
    // A cross of its own: a component, a constant, a path of two diagonals, two paths, two lines.
    for (const own of [
      '<ThreadCloseIcon size={12} />', '<CloseIcon />', '{CLOSE_GLYPH}', '<Icon d={ICON.close} />',
      '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" /></svg>',
      '<svg viewBox="0 0 10 10"><path d="M2 2 8 8M8 2 2 8" stroke="currentColor" /></svg>',
      '<svg viewBox="0 0 24 24" strokeWidth={2}><path d="M18 6L6 18" /><path d="M6 6l12 12" /></svg>',
      '<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>',
    ]) expect(bad(`<button className="btn btn-icon btn-sm foo-close" aria-label="Close">${own}</button>`), own).toEqual(['draws a cross of its own'])
    // A plugin draws the family's cross in a CloseIcon of its own, in the family key.
    expect(bad('<button className="btn btn-icon btn-sm p-close"><CloseIcon /></button>', 'plugin-store/p/src/web/x.tsx')).toEqual([''])
    // Not a cross: a plus, a chevron, an arrow out.
    expect(bad('<button className="foo-add"><svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" /></svg></button>')).toEqual([])
    expect(bad('<button className="foo-out"><svg viewBox="0 0 16 16"><path d="M4 12L12 4M5 4h7v7" /></svg></button>')).toEqual([])
    // A chip's remove and a key with words are other keys.
    expect(bad('<button className="chip-x" aria-label={`Remove ${name}`}>{ICON_CROSS}</button>')).toEqual([''])
    expect(bad('<button className="btn btn-sm foo-close">Close</button>')).toEqual([])
    expect(bad('<button className="foo-close">{ICON_CROSS} Close</button>')).toEqual([])
    // A comment's apostrophe or tag, and a self-closing button, lose no key.
    const src = '<div>\n  {/* the item\'s <button> */}\n  <button\n    // the wrapper\'s key\n    className="a" />\n  <button className="foo-close">{ICON_CROSS}</button>\n</div>'
    expect(buttons(src)).toMatchObject({ raw: 2, seen: 2 })
    expect(bad(src)).toEqual(['closes with the chip\'s cross'])
    // A rule that boxes the class, or sizes its svg, is found; one that places it is not.
    const classes = new Set(['foo-close'])
    expect(boxRules('a.css', '.head > .foo-close { margin-left: auto; }\n.foo-close:hover { color: red; }', classes)).toHaveLength(1)
    expect(boxRules('a.css', '.x, .foo-close { width: 22px; height: 22px; }', classes)).toHaveLength(1)
    expect(boxRules('a.css', '.foo-close:focus-visible { outline: 2px solid blue; }', classes)).toHaveLength(1)
    expect(boxRules('a.css', '.foo-close svg { width: 11px; height: 11px; }', classes)).toHaveLength(1)
    expect(boxRules('a.css', '.bar .foo-close { position: absolute; top: 4px; margin-block: -4px; opacity: 0; }', classes)).toEqual([])
    expect(boxRules('a.css', '.row:has(> .foo-close) { min-height: 34px; }\n.foo-close .tip { color: red; }', classes)).toEqual([])
    expect(boxRules('a.css', ':is(.a, .foo-close):hover { background: red; }', classes)).toHaveLength(1)
  })
})
