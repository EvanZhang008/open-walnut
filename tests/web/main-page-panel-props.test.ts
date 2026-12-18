/**
 * What the home page hands each chat panel holds through a draw of the page.
 *
 * The home page draws for much that is no chat's: a toast (it reads the whole notifications
 * value), a task picked, the task panel shown or hidden. Its chat panels are memos, so they stay
 * out of that draw as long as every prop is the value it was. One prop that is a new function or
 * object on each draw (`onClose={(id) => close(id)}`, `style={phone ? { flex: 1 } : undefined}`)
 * runs the body of every chat on Home for every toast, and the draw tests cannot see it: they
 * mount panels under a stand-in for the page (tests/web/helpers/panel-rig.ts). So the page's own
 * source is held here:
 *  - the props it hands a panel are the ones listed, each a name or a plain test of names: no
 *    value holds an object, a list or a function written in place, at any depth;
 *  - every name those props read is listed with how the page makes it, and so is every name that
 *    one depends on, to the end: a handler by a hook that keeps its identity until a dependency
 *    listed changes (useLeanCallback, useCallback), a plain value by its expression, the rest by
 *    the hook that hands it to the page. One more dependency anywhere on the way is one more
 *    reason for a handler to be new, and it shows here as a line that changed.
 * A name another hook hands the page is where the reading ends (`from useX()`): what that hook
 * keeps is its own to hold. The two whose values go to a panel as they are (the column close, the
 * toasts' `notify`) are read on in their own files below.
 * The mounted check is the browser's: tests/e2e/browser/click-draws-heavy.spec.ts draws the real
 * page (a task link, a session opened from the taskbar) and reads no body run in any chat on Home.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB = path.resolve('web/src')
const read = (file: string) => fs.readFileSync(path.join(WEB, file), 'utf-8')
const page = read('pages/MainPage.tsx')

/** The index after the string, template or comment that starts at `i`; `i` itself when none starts there. */
function past(src: string, i: number): number {
  const c = src[i]
  if (c === '/' && src[i + 1] === '/') { const end = src.indexOf('\n', i); return end < 0 ? src.length : end }
  if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); return end < 0 ? src.length : end + 2 }
  if (c === '\'' || c === '"') {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') { j++; continue }
      if (src[j] === c) return j + 1
      // No string: an apostrophe in a text.
      if (src[j] === '\n') return i
    }
    return i
  }
  if (c === '`') {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') { j++; continue }
      if (src[j] === '`') return j + 1
      if (src[j] === '$' && src[j + 1] === '{') { const end = closeOf(src, j + 1); if (end < 0) return src.length; j = end }
    }
    return src.length
  }
  return i
}

/** Where the bracket that opens at `open` closes; -1 when it does not. */
function closeOf(src: string, open: number): number {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const next = past(src, i)
    if (next > i) { i = next - 1; continue }
    if ('([{'.includes(src[i]!)) depth++
    else if (')]}'.includes(src[i]!) && --depth === 0) return i
  }
  return -1
}

/** `text` cut at its own commas (those inside no bracket, string or comment), each part trimmed, the empty ones left out. */
function parts(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const next = past(text, i)
    if (next > i) { i = next - 1; continue }
    if ('([{'.includes(text[i]!)) depth++
    else if (')]}'.includes(text[i]!)) depth--
    else if (text[i] === ',' && depth === 0) { out.push(text.slice(from, i)); from = i + 1 }
  }
  out.push(text.slice(from))
  return out.map((part) => part.trim()).filter(Boolean)
}

const TAG = '<SessionPanel key={keptChatKey(keptChat, sid)}'

/** The props of the `<SessionPanel ... />` the page draws for a column, as written: to the `/>` that is inside no brace. */
function panelProps(text: string): string {
  const start = text.indexOf(TAG)
  expect(start, 'the home page draws its chat panels as <SessionPanel key={keptChatKey(keptChat, sid)} ...>').toBeGreaterThan(-1)
  const from = start + '<SessionPanel'.length
  for (let i = from; i < text.length; i++) {
    if (text[i] === '{') { i = closeOf(text, i); if (i < 0) break; continue }
    if (text[i] === '"') { i = text.indexOf('"', i + 1); if (i < 0) break; continue }
    if (text[i] === '/' && text[i + 1] === '>') return text.slice(from, i)
    if (text[i] === '>') break
  }
  throw new Error('the chat panel\'s tag is not read to its end: it is written another way than <SessionPanel ... />')
}

/** Each prop with the expression it is given, whole (braces inside it too). A spread is kept as written, under `...`. */
function propsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < tag.length; i++) {
    if (/\s/.test(tag[i]!)) continue
    if (tag[i] === '{') {
      const end = closeOf(tag, i)
      if (end < 0) throw new Error(`a brace of the tag does not close: ${tag.slice(i, i + 60)}`)
      out[`...${Object.keys(out).filter((k) => k.startsWith('...')).length || ''}`] = tag.slice(i, end + 1)
      i = end
      continue
    }
    const name = /^[\w-]+/.exec(tag.slice(i))?.[0]
    if (!name) throw new Error(`not a prop: ${tag.slice(i, i + 60)}`)
    i += name.length
    if (tag[i] !== '=') { out[name] = 'true'; i--; continue }
    i++
    if (tag[i] === '{') {
      const end = closeOf(tag, i)
      if (end < 0) throw new Error(`the value of ${name} does not close`)
      out[name] = tag.slice(i + 1, end).trim()
      i = end
    } else if (tag[i] === '"') {
      const end = tag.indexOf('"', i + 1)
      out[name] = tag.slice(i, end + 1)
      i = end
    } else throw new Error(`the value of ${name} is neither {…} nor "…"`)
  }
  return out
}

/** An object, a list or a function written in place: new on every draw. */
const IN_PLACE = /[{[]|=>|\bfunction\b|\bnew\b/

/** The props whose value holds something written in place (the spreads aside: `spreadGives` reads those). */
const writtenInPlace = (props: Record<string, string>) => Object.entries(props).filter(([name, value]) => !name.startsWith('...') && IN_PLACE.test(value)).map(([name]) => name)

/** What a spread of the form `{...(test ? { prop: name } : {})}` gives: the prop and the name; null for any other form. */
function spreadGives(spread: string): { test: string; prop: string; name: string } | null {
  const m = /^\{\.\.\.\(([^?{}[\]]+)\? \{ (\w+): (\w+) \} : \{\}\)\}$/.exec(spread)
  return m ? { test: m[1]!.trim(), prop: m[2]!, name: m[3]! } : null
}

/** The props, as they stood on 2026-12-18. */
const PROPS: Record<string, string> = {
  key: 'keptChatKey(keptChat, sid)',
  sessionId: 'sid',
  viewPlace: '"home-column"',
  locked: 'slot.locked',
  onToggleLock: 'handleToggleLockSession',
  onMinimize: 'phoneLayout ? undefined : handleMinimizeSession',
  onTaskCompleted: 'columnComplete.onTaskCompleted',
  onClose: 'handleClosePanel',
  '...': '{...(restoredColumnIdsRef.current.has(sid) ? { onRestoredGone: handleRestoredGone } : {})}',
  onLocateTask: 'handleLocateTaskById',
  onOpenTaskDetail: 'handleOpenTaskDetailById',
  onSessionClick: 'handleSessionClick',
  onSessionReplaced: 'handleSessionReplaced',
  onOpenForkDraft: 'handleOpenForkDraft',
  phoneLayer: 'phoneLayout && idx === mobileActiveIdx',
  phoneDeepLinkBaseUrl: 'phoneDeepLinkBase',
}

/** The hooks whose value keeps its identity until a dependency listed changes. */
const KEEPS = new Set(['useLeanCallback', 'useCallback', 'useMemo'])
const WORDS = new Set(['undefined', 'null', 'true', 'false', 'void', 'typeof', 'in', 'of', 'as', 'new', 'await', 'async', 'function', 'return'])

/** The names an expression reads: no member after a dot, no key of an object, no word of the language, nothing inside a string. */
function namesIn(expr: string): string[] {
  const bare = expr.replace(/"[^"\n]*"|'[^'\n]*'/g, '""')
  const out = new Set<string>()
  for (const m of bare.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)) {
    const before = bare.slice(0, m.index).trimEnd().slice(-1)
    const after = bare.slice(m.index + m[0].length).trimStart()[0]
    if ((before === '{' || before === ',') && after === ':') continue
    if (!WORDS.has(m[0])) out.add(m[0])
  }
  return [...out]
}

/**
 * How a component makes a name, read at the component's own indent:
 *  - `useLeanCallback [a, b]`: a hook that keeps its identity until a dependency listed changes;
 *  - `= a.b`: a plain value, by its expression;
 *  - `from useX()`: another hook's value (`from useX() {}` a member of the object it returns,
 *    `from useX() [1]` the second of its list);
 *  - a prop of the component, an import, a function made anew on each draw;
 *  - 'not the component\'s own': a loop's name, a name of the language.
 */
function madeBy(text: string, name: string): string {
  const call = new RegExp(`\\n  const ${name} = (use\\w+)(?:<[^>\\n]*>)?\\(`).exec(text)
  if (call) {
    const hook = call[1]!
    if (!KEEPS.has(hook)) return `from ${hook}()`
    const open = call.index + call[0].length - 1
    const end = closeOf(text, open)
    const deps = end < 0 ? undefined : parts(text.slice(open + 1, end)).at(-1)
    return deps && /^\[[\s\S]*\]$/.test(deps) ? `${hook} [${parts(deps.slice(1, -1)).join(', ')}]` : `${hook} with no dependency list read`
  }
  for (const m of text.matchAll(/\n  const (?:\{([^}]*)\}|\[([^\]]*)\]) = (use\w+)(?:<[^>\n]*>)?\(/g)) {
    const names = (m[1] ?? m[2])!.split(',').map((part) => part.split(':').pop()!.split('=')[0]!.trim())
    const at = names.indexOf(name)
    if (at >= 0) return `from ${m[3]}() ${m[1] !== undefined ? '{}' : `[${at}]`}`
  }
  const plain = new RegExp(`\\n  const ${name}(?:: [^=\\n]+)? = ([^\\n]*)`).exec(text)
  if (plain) return `= ${plain[1]!.replace(/;$/, '')}`
  if (new RegExp(`\\n  (?:async )?function ${name}\\(`).test(text)) return 'a function made anew on each draw'
  const params = /\nexport (?:default )?function \w+\(\{([^}]*)\}/.exec(text)?.[1] ?? ''
  if (params.split(',').some((part) => part.split(/[=:]/)[0]!.trim() === name)) return 'a prop of the component'
  if (new RegExp(`\\nimport [^;]*\\b${name}\\b[^;]*from `).test(text)) return 'an import'
  return 'not the component\'s own'
}

/** Every name reached from `start`, with how it is made: a hook's dependencies and a plain value's names are read on. */
function reached(text: string, start: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  const todo = [...start]
  while (todo.length > 0) {
    const name = todo.shift()!
    if (name in out) continue
    const how = madeBy(text, name)
    out[name] = how
    const hook = /^(use\w+) \[(.*)\]$/s.exec(how)
    if (hook) todo.push(...parts(hook[2]!).flatMap(namesIn))
    else if (how.startsWith('= ')) todo.push(...namesIn(how.slice(2)))
  }
  return out
}

/** Every name the panel's props read, and every name those are made from, as they stood on 2026-12-18. */
const NAMES: Record<string, string> = {
  // The column's own: the loop's names, a plain test.
  keptChatKey: 'an import',
  keptChat: 'from useKeptChatScrollers()',
  sid: 'not the component\'s own',
  slot: 'not the component\'s own',
  idx: 'not the component\'s own',
  mobileActiveIdx: '= phoneShown.index',
  phoneShown: 'from usePhoneShownColumn()',
  // New when the window turns as narrow as a phone or wide again: every panel draws for that anyway.
  phoneLayout: 'from usePhoneLayout()',
  restoredColumnIdsRef: 'from useRef()',
  phoneDeepLinkBase: 'from useState() [0]',
  // The handlers a panel is handed.
  handleToggleLockSession: 'useLeanCallback []',
  handleMinimizeSession: 'useLeanCallback []',
  handleClosePanel: 'useLeanCallback [columnComplete.release, handleCloseSession]',
  handleRestoredGone: 'useLeanCallback []',
  handleLocateTaskById: 'useLeanCallback [handleFocusTask, showTaskPanel]',
  handleOpenTaskDetailById: 'useLeanCallback [openDetailOf]',
  handleSessionClick: 'useLeanCallback [openSessionOrToast]',
  handleSessionReplaced: 'useLeanCallback []',
  handleOpenForkDraft: 'useLeanCallback [openDraftColumn]',
  // What those are made from.
  columnComplete: 'from useColumnCompleteClose()',
  handleCloseSession: 'useLeanCallback [holdSessionsAreaAnimation, endFade]',
  handleFocusTask: 'useLeanCallback [update]',
  showTaskPanel: 'useLeanCallback [phoneLayout]',
  openDetailOf: 'useLeanCallback []',
  openSessionOrToast: 'useLeanCallback [showOperationError, followGrownStrip]',
  openDraftColumn: 'useLeanCallback [draftProjectDefault]',
  holdSessionsAreaAnimation: 'useLeanCallback [setStripAnimate, sessionPanel.panelRef]',
  endFade: 'useLeanCallback []',
  followGrownStrip: 'useLeanCallback [notify, navigateRef, setPanelMode, showTaskPanel]',
  draftProjectDefault: 'useLeanCallback []',
  setStripAnimate: 'useLeanCallback [setSessionsAreaAnimate, shownRef]',
  // Where the reading ends: another hook's value, a prop of the page.
  update: 'from useTasksContext() {}',
  showOperationError: 'from useTasksContext() {}',
  notify: 'from useNotificationActions() {}',
  setPanelMode: 'from useSessionPanelMode() {}',
  setSessionsAreaAnimate: 'from useAutoAnimate() [1]',
  sessionPanel: 'from useResizablePanel()',
  shownRef: 'from useCommittedRef()',
  navigateRef: 'a prop of the component',
}

describe('the props the home page hands a chat panel', () => {
  it('the reading sees a value that holds an object, a function or a list, and a spread of another form', () => {
    const props = propsOf(' a={b} style={phone ? { flex: 1 } : undefined} onClose={() => close(sid)} ids={[sid]} when={new Date()}\n {...(has(sid) ? { onGone: gone } : {})} c="d" e')
    expect(props).toEqual({ a: 'b', style: 'phone ? { flex: 1 } : undefined', onClose: '() => close(sid)', ids: '[sid]', when: 'new Date()', '...': '{...(has(sid) ? { onGone: gone } : {})}', c: '"d"', e: 'true' })
    expect(writtenInPlace(props)).toEqual(['style', 'onClose', 'ids', 'when'])
    expect(spreadGives(props['...']!)).toEqual({ test: 'has(sid)', prop: 'onGone', name: 'gone' })
    expect(spreadGives('{...rest}')).toBeNull()
    expect(spreadGives('{...(has(sid) ? { onGone: () => gone(sid) } : {})}')).toBeNull()
    // A dependency one handler away, and a plain value that is a function: both are read.
    const text = '\n  const a = useLeanCallback((x: { y: string }) => {\n    go(x, [1, 2]);\n  }, [b, c.d]);\n  const b = useCallback(() => {}, [e]);\n  const [e, setE] = useState(0);\n  const c = { d: () => {} };\n'
    expect(reached(text, ['a', 'go'])).toEqual({ a: 'useLeanCallback [b, c.d]', b: 'useCallback [e]', c: '= { d: () => {} }', e: 'from useState() [0]', go: 'not the component\'s own' })
  })

  it('are the ones listed, each a name or a plain test of names', () => {
    const props = propsOf(panelProps(page))
    expect(props, 'a prop of Home\'s chat panels changed: a value that is new on a draw of the page runs every chat\'s body for a toast').toEqual(PROPS)
    expect(writtenInPlace(props), 'an object, a list or a function written in place is new on every draw of the page').toEqual([])
    const spreads = Object.entries(props).filter(([name]) => name.startsWith('...')).map(([, value]) => spreadGives(value))
    expect(spreads, 'a spread hands a panel a name under a test, and nothing else').toEqual([{ test: 'restoredColumnIdsRef.current.has(sid)', prop: 'onRestoredGone', name: 'handleRestoredGone' }])
  })

  it('every name they read keeps its identity: made by a hook, with the dependencies listed, to the end', () => {
    const found = reached(page, Object.values(PROPS).flatMap(namesIn))
    expect(found, 'a name Home hands every chat is made another way, or depends on one more value: it is new whenever that value is, and every chat on Home then runs its body').toEqual(NAMES)
    // A plain value on the way is compared by what it is: none is an object, a list or a function made on each draw.
    expect(Object.entries(found).filter(([, how]) => (how.startsWith('= ') && IN_PLACE.test(how)) || how === 'a function made anew on each draw').map(([name]) => name)).toEqual([])
    // The state is never set: its setter is not even named.
    expect(page).toMatch(/const \[phoneDeepLinkBase\] = useState\(/)
  })

  it('what another hook hands a panel as it is keeps its identity too', () => {
    expect(reached(read('pages/useColumnCompleteClose.ts'), ['onTaskCompleted', 'release'])).toEqual({
      onTaskCompleted: 'useCallback [restorePhase, bringBack]',
      release: 'useCallback []',
      restorePhase: 'useCallback []',
      bringBack: 'useCallback [restoreColumn]',
      restoreColumn: 'useCallback []',
    })
    expect(reached(read('contexts/notifications/NotificationProvider.tsx'), ['notify'])).toEqual({ notify: 'useCallback [dismissToast]', dismissToast: 'useCallback []' })
    expect(reached(read('hooks/useSessionPanelMode.ts'), ['setMode'])).toEqual({ setMode: 'useCallback []' })
  })
})
