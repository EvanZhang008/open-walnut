/**
 * No new React key of a session on a scroll box (experiment stable_chat_scrollers).
 *
 * In the macOS app, a scroll box the page removes after the reader scrolled it leaves its WebKit
 * scrolling layer behind with its picture memory (utils/kept-element.ts). A `key` that names a
 * session builds the element again on every switch, so a key of a session on a scroll box, or on a
 * component that draws one, removes one scroll box per switch.
 *
 * The scroll boxes are read from the stylesheets themselves: every class that is the subject of a
 * rule with `overflow`, `overflow-x` or `overflow-y` set to auto, scroll or overlay. A JSX element
 * with a `key` that names a session (`sid`, `sessionId`, `…SessionId`, `session_id`) is reported
 * when it is
 * - a host element whose class names such a scroll box, or
 * - a component defined in a file that draws such a scroll box (the file, not the component: a
 *   file-level read, so a few small components in a big file are counted with it),
 * unless the key goes through `keptChatKey` (KeptBox.tsx), which keeps the element while the
 * experiment is on, or the element is a row of a list (`.map`), whose key is its identity there.
 * A `KeptBox` counts as the div it draws. The chat's own components (SessionPanel, InsetSessionPanel,
 * SessionChatHistory) are reported for any key that skips `keptChatKey`, whatever it is named
 * (`historyKey` builds the box again as surely as `sessionId`). KNOWN is what was there when the
 * ratchet started: each one still builds its scroll box per session. Move one off the list by
 * keeping its box, never add one.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const WEB = path.resolve(__dirname, '../../web/src')

function walk(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, ext, out)
    else if (ext.test(e.name) && !/\.(test|spec)\./.test(e.name)) out.push(p)
  }
  return out
}

/** Classes that are the subject of a rule which makes its element scroll. */
export function scrollClasses(css: string): Set<string> {
  const out = new Set<string>()
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = rule.exec(text))) {
    if (!/(^|[;\s{])overflow(-[xy])?\s*:\s*(auto|scroll|overlay)\b/.test(m[2])) continue
    for (const selector of m[1].split(',')) {
      const compounds = selector.trim().split(/\s*[>+~]\s*|\s+/).filter(Boolean)
      const subject = compounds[compounds.length - 1] ?? ''
      // Only the subject's own classes, not those inside :not(), :has() or :is().
      const own = subject.replace(/:[a-z-]+\([^)]*\)/g, '')
      for (const c of own.matchAll(/\.([A-Za-z0-9_-]+)/g)) out.add(c[1])
    }
  }
  return out
}

/**
 * The element is the row a `.map(...)` callback returns: the callback's own result, not an element
 * inside that row (a column's panel inside the column a `.map` returns is not the row).
 */
function inMapCallback(n: ts.Node): boolean {
  const own = n.parent // the JsxElement of an opening tag, or the self-closing element itself
  for (let p: ts.Node | undefined = ts.isJsxOpeningElement(n) ? own.parent : n.parent; p; p = p.parent) {
    if (ts.isJsxElement(p) || ts.isJsxFragment(p)) return false
    if (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) {
      return ts.isCallExpression(p.parent) && ts.isPropertyAccessExpression(p.parent.expression)
        && /^(map|flatMap)$/.test(p.parent.expression.name.text)
    }
    if (ts.isFunctionDeclaration(p)) return false
  }
  return false
}

const SESSION_KEY = /\b(sid|sessionId|session_id|[a-z][A-Za-z0-9]*SessionId)\b/
/** The chat's own components: every key on them goes through keptChatKey. */
const CHAT_TAGS = new Set(['SessionPanel', 'InsetSessionPanel', 'SessionChatHistory'])
/** Drawn as a div (KeptBox renders one, or a kept element with the same class). */
const hostTag = (tag: string) => /^[a-z]/.test(tag) || tag === 'KeptBox'

type Found = { file: string; tag: string; key: string }

function scan(tsx: Map<string, string>, css: string[]): { found: Found[]; classes: Set<string>; drawing: Set<string> } {
  const classes = new Set<string>()
  for (const text of css) for (const c of scrollClasses(text)) classes.add(c)
  const parsed = new Map([...tsx].map(([f, text]) => [f, ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)]))

  const classTextOf = (attrs: ts.JsxAttributes): string => {
    for (const a of attrs.properties) {
      if (!ts.isJsxAttribute(a) || a.name.getText() !== 'className' || !a.initializer) continue
      return a.initializer.getText()
    }
    return ''
  }
  const namesScroller = (classText: string) => classText.split(/[^A-Za-z0-9_-]+/).some((w) => w && classes.has(w))

  // Files that draw a scroll box, and the components each defines.
  const drawing = new Set<string>()
  const definedIn = new Map<string, string[]>()
  for (const [file, sf] of parsed) {
    const visit = (n: ts.Node) => {
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && hostTag(n.tagName.getText()) && namesScroller(classTextOf(n.attributes))) drawing.add(file)
      if (ts.isFunctionDeclaration(n) && n.name && /^[A-Z]/.test(n.name.text)) (definedIn.get(n.name.text) ?? definedIn.set(n.name.text, []).get(n.name.text)!).push(file)
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && /^[A-Z]/.test(n.name.text) && n.initializer) (definedIn.get(n.name.text) ?? definedIn.set(n.name.text, []).get(n.name.text)!).push(file)
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }

  const found: Found[] = []
  for (const [file, sf] of parsed) {
    const visit = (n: ts.Node) => {
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName.getText()
        for (const a of n.attributes.properties) {
          if (!ts.isJsxAttribute(a) || a.name.getText() !== 'key' || !a.initializer) continue
          const key = a.initializer.getText()
          // keptChatKey keeps the element while the experiment is on; SessionPanel's body keyed
          // inside its kept chain is the kept design itself; a list's row keyed by its session is
          // that row's identity in the list, not a switch of one element.
          if (/\bkeptChatKey\(/.test(key) || (tag === 'SessionPanelBody' && /\bkeptChain\b/.test(key)) || inMapCallback(n)) continue
          if (!SESSION_KEY.test(key) && !CHAT_TAGS.has(tag)) continue
          const scroller = CHAT_TAGS.has(tag) || (hostTag(tag)
            ? namesScroller(classTextOf(n.attributes))
            : (definedIn.get(tag) ?? []).some((f) => drawing.has(f)))
          if (scroller) found.push({ file: path.isAbsolute(file) ? path.relative(WEB, file) : file, tag, key })
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return { found, classes, drawing }
}

/** `<file>: <Tag>`: scroll boxes still built again per session (each one leaves one behind per switch). */
const KNOWN: string[] = [
  // Inside a session panel's body, which is built again per session anyway (its own scroll boxes
  // go with it); the chat's timeline is the one kept.
  'components/sessions/SessionChatHistory.tsx: <WorkflowProgress>',
  'components/sessions/SessionPanel.tsx: <SessionTerminal>',
  'components/sessions/SessionPanel.tsx: <SessionUsageDialog>',
  'components/sessions/SessionPanel.tsx: <ThreadsOnlyView>',
  // A side question's own timeline, and the tree split's left and reader timelines: keyed per
  // thread or per half, not kept yet.
  'components/sessions/SessionReaderPane.tsx: <SessionChatHistory>',
  'components/sessions/SideQuestionDrawer.tsx: <SessionChatHistory>',
  'components/sessions/TreeSplitLeft.tsx: <SessionChatHistory>',
  'components/sessions/useEngineSettingsEntry.tsx: <EngineSettingsPopover>',
  'components/sessions/useLatestUpdateEntry.tsx: <LatestUpdatePopover>',
  'components/sessions/useTriggerPickerEntry.tsx: <TriggerPickerPopover>',
  // A Home column's placeholders: a different component from the session panel that replaces them.
  'pages/MainPage.tsx: <DraftSessionPanel>',
  'pages/MainPage.tsx: <PendingSessionPanel>',
  'pages/MainPage.tsx: <WorkspacePreparingPanel>',
]

const readAll = (files: string[]) => new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]))

describe('no new session key on a scroll box', () => {
  const { found, classes, drawing } = scan(readAll(walk(WEB, /\.tsx$/)), [...readAll(walk(WEB, /\.css$/)).values()])
  const ids = [...new Set(found.map((f) => `${f.file}: <${f.tag}>`))].sort()

  it('reads the scroll boxes from the stylesheets, and the chat draws one through its KeptBox', () => {
    expect(classes.has('session-history')).toBe(true)
    for (const f of ['components/sessions/SessionPanel.tsx', 'components/sessions/SessionChatHistory.tsx']) {
      expect([...drawing].some((d) => d.endsWith(f)), f).toBe(true)
    }
    expect(scrollClasses('.a .b:not(.c) { overflow-y: auto } .d { overflow: hidden }')).toEqual(new Set(['b']))
  })

  it('finds a session key on a scroll box or a component that draws one, and lets the kept ones through', () => {
    const sources = new Map([
      ['Chat.tsx', 'export function Chat() { return <div className="chat-box">rows</div> }'],
      ['Host.tsx', [
        'export function Host({ sessionId, sid, kept, rows }) {',
        '  return <section>',
        '    <div key={sessionId} className="chat-box other" />',
        '    <Chat key={`${sid}:1`} />',
        '    <Chat key={keptChatKey(kept, sessionId)} />',
        '    <div key={sessionId} className="plain" />',
        '    {rows.map((r) => <Chat key={r.sessionId} />)}',
        '    {rows.map((r) => <li key={r.id}><Chat key={r.sessionId} /></li>)}',
        '    <KeptBox key={sessionId} className="chat-box" />',
        '    <SessionChatHistory key={historyKey} />',
        '    <SessionPanel key={id} />',
        '    <SessionPanel key={keptChatKey(kept, id)} />',
        '    <SessionPanelBody key={keptChain ? sessionId : undefined} />',
        '    <Chat key={keptChain ? sessionId : undefined} />',
        '  </section>',
        '}',
      ].join('\n')],
    ])
    const { found: hits } = scan(sources, ['.chat-box { overflow-y: auto }'])
    expect(hits.map((f) => `${f.tag} ${f.key}`)).toEqual([
      'div {sessionId}', 'Chat {`${sid}:1`}', 'Chat {r.sessionId}', 'KeptBox {sessionId}',
      'SessionChatHistory {historyKey}', 'SessionPanel {id}', 'Chat {keptChain ? sessionId : undefined}',
    ])
    // A KeptBox with a scroll box's class makes its file one that draws a scroll box.
    expect(scan(new Map([['K.tsx', 'export function K() { return <KeptBox className="chat-box" /> }']]), ['.chat-box { overflow-y: auto }']).drawing).toEqual(new Set(['K.tsx']))
  })

  it('adds no session key on a scroll box beyond the known ones', () => {
    expect(ids.filter((id) => !KNOWN.includes(id)).join('\n')).toBe('')
  })

  it('keeps the known list current (a box that is kept leaves it)', () => {
    expect(KNOWN.filter((id) => !ids.includes(id)).join('\n')).toBe('')
  })

  it('every panel a host keys goes through keptChatKey', () => {
    expect(found.filter((f) => f.tag === 'SessionPanel' || f.tag === 'InsetSessionPanel')).toEqual([])
  })
})
