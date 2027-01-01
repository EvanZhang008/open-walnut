/**
 * A custom property that changes at runtime on a big box is not inherited, so the change restyles
 * the box, not every element inside it. Custom properties inherit unless registered
 * (@property { inherits: false }), and a change of an inherited one restyles the whole subtree:
 *
 *  - Home's row numbers (columnSizing.ts homeRowFloorVars, set inline on the row's boxes): a new
 *    column (Cmd+N) changing --home-columns restyled every box of every chat on Home, 57,556
 *    elements and about 600 ms of one Cmd+N's style pass on a heavy Home, where the same change not
 *    inherited took 47 ms (2026-12-10). Passed down from the row with `--x: inherit` instead, WebKit
 *    kept the columns' old --home-columns after a Cmd+N, so each reading box gets them itself.
 *  - A session sheet's numbers (fullscreen-tab.css: the class .open-walnut-fullscreen declares
 *    --fullscreen-*, useSheetInHost writes --sheet-host-*): going full screen or back restyled the
 *    whole chat once for each layout read the switch makes, about 200 ms a time, four times a
 *    click (2026-12-10, a trace of fullscreen-enter on the heavy Home fixture).
 *
 *  - The marker a chat's history animates as it enters the drawing (globals.css, session-history-drawn)
 *    moved an empty custom property: being inherited, it restyled every element of every chat drawn in
 *    the animation's first frame, and again as it ended (2026-12-24, in Chromium and in WebKit). It
 *    moves outline-offset from 0 to 0 now, which is not inherited and does not change.
 *
 * So: every custom property a script writes (style.setProperty, a style object's '--x' key), every
 * one a @keyframes moves (no exception: an animation writes it by itself, whatever its box holds) and
 * every one a full screen sheet's state declares is registered not inherited, or is listed in
 * WRITTEN_INHERITED with why it may stay inherited (a small box; read by the boxes inside it; set
 * once). A new one fails here until it is one or the other.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { homeRowFloorVars } from '../../web/src/pages/columnSizing'

const WEB_SRC = path.resolve(import.meta.dirname, '../../web/src')
const files = (fs.readdirSync(WEB_SRC, { recursive: true }) as string[]).map((f) => path.join(WEB_SRC, f))
const css = files.filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(f, 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
const mainPage = fs.readFileSync(path.join(WEB_SRC, 'pages/MainPage.tsx'), 'utf8')
const names = Object.keys(homeRowFloorVars({ columns: 3, chatShown: true, sideBars: 1, todoWidth: '300px', phone: false })!)

/** The boxes MainPage gives the numbers to, by the class their rules name. */
const READERS = ['main-page-right', 'main-page-chat', 'main-page-sessions-area', 'main-page-session-column']

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** `var(--name` exactly (not a longer name that starts the same). */
const reads = (body: string, name: string) => new RegExp(`var\\(\\s*${esc(name)}(?![\\w-])`).test(body)

/** Every rule's selectors and declarations (an @media block's rules are read too). */
function rules(): Array<{ selectors: string[]; body: string }> {
  const out: Array<{ selectors: string[]; body: string }> = []
  for (const m of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const sel = m[1]!.trim()
    if (sel.startsWith('@')) continue
    out.push({ selectors: sel.split(',').map((s) => s.trim()), body: m[2]! })
  }
  return out
}

/** Each JSX opening tag in MainPage whose className names `cls`, from `<` to its closing `>`. */
function tagsWithClass(cls: string): string[] {
  const out: string[] = []
  for (let at = mainPage.indexOf('<div'); at >= 0; at = mainPage.indexOf('<div', at + 1)) {
    let depth = 0
    let end = at
    for (; end < mainPage.length; end++) {
      const c = mainPage[end]
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0) break
    }
    const tag = mainPage.slice(at, end + 1)
    if (new RegExp(`className=\\{?[\`"]${esc(cls)}(?![\\w-])`).test(tag)) out.push(tag)
  }
  return out
}

describe("Home row's numbers", () => {
  it('are each registered as not inherited', () => {
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      const reg = new RegExp(`@property\\s+${esc(name)}\\s*\\{[^}]*inherits:\\s*false`)
      expect(reg.test(css), `${name} is set inline on Home's row: register it with @property { inherits: false } (globals.css, "Floors")`).toBe(true)
    }
  })

  it('are read only on the boxes MainPage sets them on, never passed down', () => {
    for (const r of rules()) {
      for (const name of names) {
        expect(new RegExp(`${esc(name)}\\s*:\\s*inherit\\b`).test(r.body), `${r.selectors.join(', ')} passes ${name} down: WebKit keeps the old value; set it on the box`).toBe(false)
        if (!reads(r.body, name)) continue
        for (const sel of r.selectors) {
          const box = sel.split(/\s*>\s*|\s+/).pop()!.replace(/:not\([^)]*\)/g, '').replace(/^\./, '')
          expect(READERS, `${sel} reads ${name}: set it on that box in MainPage (homeRowFloor) and list it here`).toContain(box)
        }
      }
    }
  })

  it('are set by MainPage on every box of those classes', () => {
    // colStyle carries them in both of its forms.
    expect(mainPage).toMatch(/const colStyle: React\.CSSProperties = colCount >= 2\s*\?\s*\{ \.\.\.homeRowFloor,[^\n]*\n\s*:\s*\{ \.\.\.homeRowFloor \};/)
    for (const cls of READERS) {
      const tags = tagsWithClass(cls)
      expect(tags.length, `MainPage draws a .${cls}`).toBeGreaterThan(0)
      for (const tag of tags) {
        // A phone-parked column (one pane at a time) has no floors: homeRowFloorVars gives none there.
        if (tag.includes('data-phone-parked')) continue
        expect(/homeRowFloor|colStyle/.test(tag), `this .${cls} gets no floor numbers:\n${tag.slice(0, 300)}`).toBe(true)
      }
    }
  })

  it('are read by no script', () => {
    for (const f of files.filter((x) => /\.(ts|tsx)$/.test(x) && !x.endsWith(`${path.sep}columnSizing.ts`))) {
      const src = fs.readFileSync(f, 'utf8')
      for (const name of names) expect(src.includes(name), `${path.relative(WEB_SRC, f)} names ${name}`).toBe(false)
    }
  })
})

/** Every `--name` a script writes: a setProperty literal, a '--x' key, or a name in a list a setProperty file holds. */
function namesWrittenByScripts(): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const add = (name: string, file: string) => { const at = out.get(name) ?? []; if (!at.includes(file)) at.push(file); out.set(name, at) }
  for (const f of files.filter((x) => /\.(ts|tsx)$/.test(x))) {
    const src = fs.readFileSync(f, 'utf8')
    const rel = path.relative(WEB_SRC, f)
    for (const m of src.matchAll(/setProperty\(\s*['"`](--[a-z][\w-]*)['"`]/g)) add(m[1]!, rel)
    for (const m of src.matchAll(/\[?\s*['"](--[a-z][\w-]*)['"](?:\s+as\s+string)?\s*\]?\s*:/g)) add(m[1]!, rel)
    // A name kept in a constant or a list and written through a variable (useSheetInHost's VARS),
    // a name constant (REVIEW_WIDTH_VAR), or a name handed to a hook that writes it (useHeightVar).
    if (/\.setProperty\(\s*[A-Za-z_]/.test(src)) for (const m of src.matchAll(/['"`](--[a-z][\w-]*)['"`]/g)) add(m[1]!, rel)
    // A name built from a template (`--plugin-box-${side}`): its known endings.
    for (const m of src.matchAll(/setProperty\(\s*`(--[a-z][\w-]*)\$\{/g)) add(`${m[1]!}*`, rel)
    for (const m of src.matchAll(/_VAR\s*=\s*['"`](--[a-z][\w-]*)['"`]/g)) add(m[1]!, rel)
    for (const m of src.matchAll(/use(?:HeightVar|RoomAbove)\([^)]*?['"`](--[a-z][\w-]*)['"`]/g)) add(m[1]!, rel)
  }
  return out
}

/** Every `--name` a rule of a full screen sheet's own state declares (the class, the sheet's data marks, or the review column's state on the history). */
function namesSheetStatesDeclare(): Set<string> {
  const out = new Set<string>()
  for (const r of rules()) {
    if (!r.selectors.some((sel) => /\.open-walnut-fullscreen(?![\w-])[^\s>~+]*$|\[data-sheet-[\w-]+\][^\s>~+]*$|\[data-review-sidebar[^\]]*\][^\s>~+]*$/.test(sel.replace(/:has\([^)]*\)/g, '')))) continue
    for (const m of r.body.matchAll(/(?:^|;|\s)(--[a-z][\w-]*)\s*:/g)) out.add(m[1]!)
  }
  return out
}

const registered = (name: string) => new RegExp(`@property\\s+${esc(name)}\\s*\\{[^}]*inherits:\\s*false`).test(css)

/**
 * Written at runtime and left inherited, with why (2026-12-10, a read of every write: the box it is
 * written on, how often it changes, and who reads it). "inside": boxes inside the written one read
 * it, which a registered property would not reach; such a write on a big box restyles it all.
 */
const LEAF = 'a small box (a chip, a dot, a row, a popover, one card)'
const ONCE = 'set once (at boot or mount) or only on a window resize'
const BAR = 'inside: the few lines of the bar over a Threads list stand by it (thread-list-bar.css); it changes when the bar gains or loses a line'
const WRITTEN_INHERITED: Record<string, string> = {
  '--ack-line': 'one decision above a chat: its last row and the key in it read it', '--ack-end': 'one decision above a chat: its last row reads it', '--ack-row-end': 'one decision above a chat: its last row reads it',
  '--one-end': 'the one card above a chat at its least room; the rows held at its end read it',
  '--one-lead': 'the first of those held rows, one row of keys or choices: the ground drawn over it (a pseudo-element) reads it',
  '--one-title': 'the title or question of the one card above a chat at its least room: the whole lines it keeps, a leaf of words',
  '--one-ask': 'the same for its question, where that is no title',
  '--line-kept': 'the head of a thread\'s card: its line, one child of it, reads how many lines it keeps',
  '--line-gone': 'the head of a thread\'s card or the title of a Request: a name, its line and a time; the line in it reads it too (thread-keys-below.css)',
  '--ask-card-floor': LEAF, '--drawing-scale': LEAF, '--corner-stack-rail': LEAF, '--corner-stack-lift': LEAF,
  '--rail-clip-top': 'the engine rail of an open model picker: a few names', '--rail-shown-height': 'the same rail',
  '--nfc-scrim-left': LEAF, '--layer-release-h': 'one turn row of a chat', '--md-code-why-h': LEAF, '--wrap-shift': LEAF,
  '--scan-delay': 'a live line and its ::after (a pseudo-element needs it inherited)', '--live-hue': LEAF,
  '--peek-height': LEAF, '--peek-top': LEAF, '--peek-left': LEAF, '--peek-width': LEAF, '--peek-background': LEAF,
  '--peek-display': LEAF, '--peek-border': LEAF, '--peek-padding': LEAF, '--peek-text-height': LEAF, '--peek-down-max': LEAF,
  '--cal-chip-tint': LEAF, '--cal-title-lines': LEAF, '--cal-chip-lines': LEAF, '--timer-from': LEAF,
  '--rail-pill-from': LEAF, '--status-tone': LEAF, '--i': LEAF, '--menu-max-height': LEAF, '--quote-menu-room': LEAF,
  '--sps-status-w': LEAF, '--session-server-chip-cut': LEAF, '--thread-hue': LEAF, '--map-depth': LEAF, '--sliver-bar': LEAF,
  '--depth': LEAF, '--level': LEAF, '--title-band': 'the chat header row', '--title-line': 'the chat header row',
  '--voice-level': LEAF, '--folder-depth': LEAF, '--board-depth': LEAF, '--composer-popover-room': 'the composer; read by its palette inside',
  '--draft-v6-rl-rows': ONCE, '--va-cols': ONCE, '--scale-round-x': ONCE, '--scale-round-y': ONCE, '--wn-scrollbar-h': ONCE,
  '--phone-status-h': ONCE, '--settings-gutter': ONCE, '--cal-hour-px': ONCE, '--cal-slot-px': ONCE,
  '--tree-deepest': 'the Tree of a task\'s Threads: read by the rows inside it, and written anew only when its deepest level changes',
  '--wn-keyboard-inset': 'the root on a phone (the keyboard): read throughout the page',
  '--phone-voice-h': 'the root on a phone (the row of the card that says voice is on, under the top bar): every page and layer starts below it; written when that card comes or goes',
  '--corner-stack-spacer': "inside: read by boxes' ::after, which WebKit gives no non-inherited property",
  '--session-top-room-inside': 'inside: the strip above a chat, the summary of an ask card there and a question opened whole read it; written as a fit tries its sizes only while one of them is drawn',
  // The three below stop at the history's rows and at a view beside the chat (globals.css, tests/web/panel-vars-stop-at-rows.test.ts).
  '--sp-top-h': 'inside: the history, the thread stack and the scroll track read it',
  '--sp-top-room': "inside: a phone's history reads it, on the chat body; written when a top that goes leaves room above the first row, and taken away once he scrolled past it",
  '--sp-header-h': 'inside: the history, the tree bar and the strip read it',
  '--hib-doc-frame': "inside: the letter's frame", '--dc-top': 'inside: the comment chips', '--sheet-chat-margin': 'inside: the history; once a drag',
  '--review-visible-h': 'the review bar slot; read by its bar',
  '--thread-map-w': 'inside: the thread map',
  '--thread-map-overlay-min': 'inside: the thread map overlay', '--thread-map-overlay-max': 'inside: the thread map overlay',
  '--total-scale-factor': 'inside: the text of a PDF page', '--cols': 'inside: the columns of a picker',
  '--tp-cols': 'inside: the rows of the tasks table',
  '--plugin-box-*': "inside: a plugin's dialogs and their ::backdrop read where its box is",
  '--keys-foot': LEAF, '--keys-row': LEAF, '--keys-width': LEAF, '--keys-held': LEAF, '--pin-room': LEAF, '--list-bar': 'inside: the cards of a Threads list read how tall its bar is (it changes when the bar gains or loses a line)',
  '--thread-head': 'inside one card: how tall its pinned name is, read by the names of its Requests; written anew only when that name gains or loses a line',
  '--bar-pad': BAR, '--bar-gap': BAR, '--bar-head': BAR, '--bar-keys': BAR,
  '--org-list-w': 'inside: the Org list and side strip (a drag only)', '--org-side-w': 'inside: the Org list and side strip (a drag only)',
}

describe('custom properties that change at runtime', () => {
  it('every one a script writes is registered not inherited, or listed with why it may stay inherited', () => {
    const written = namesWrittenByScripts()
    expect(written.size).toBeGreaterThan(20)
    for (const [name, at] of written) {
      if (registered(name)) continue
      expect(WRITTEN_INHERITED[name], `${name} is written by ${at.join(', ')} and inherited: every element under the box it is written on restyles when it changes. Register it (@property ${name} { syntax: '*'; inherits: false; }) and set it on each box whose rule reads it, or list it in WRITTEN_INHERITED with why`).toBeDefined()
    }
  })

  it('every one a @keyframes moves is registered not inherited', () => {
    /** Each custom property a @keyframes block sets, with the block's name. */
    const movedIn = (sheet: string) => [...sheet.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)]
      .flatMap((k) => [...k[2]!.matchAll(/(?:^|[{;\s])(--[a-z][\w-]*)\s*:/g)].map((m) => [m[1]!, k[1]!] as const))
    expect(movedIn('@keyframes a { from { --x: 0; } to { top: 0; --y: var(--z); } } .b { --w: 1 }'), 'what the scan reads').toEqual([['--x', 'a'], ['--y', 'a']])
    for (const [name, by] of movedIn(css)) expect(registered(name), `${name} is moved by @keyframes ${by} and inherited: every element under the animated box restyles as it runs. Move a property that is not inherited, or register it (@property ${name} { ... inherits: false; })`).toBe(true)
  })

  it("every one a full screen sheet's state declares is registered not inherited", () => {
    const declared = namesSheetStatesDeclare()
    for (const name of ['--fullscreen-gutter', '--fullscreen-area', '--fullscreen-side']) expect(declared, `the sheet's rules declare ${name}`).toContain(name)
    for (const name of declared) expect(registered(name), `${name} is declared by a full screen sheet's state: going full screen restyles the whole chat inside it. Register it in fullscreen-tab.css`).toBe(true)
  })

  it('the list holds no name a script no longer writes, nor one that is registered', () => {
    const written = namesWrittenByScripts()
    for (const name of Object.keys(WRITTEN_INHERITED)) {
      expect(written.has(name), `${name} is listed but no script writes it: take it off the list`).toBe(true)
      expect(registered(name), `${name} is registered: take it off the list`).toBe(false)
    }
  })
})
