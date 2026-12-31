/**
 * A file opened in or beside a chat opens BESIDE that chat, never in the app's full-page viewer
 * over it (2026-12-31: a video on a thread card covered the chat, so nobody could watch it and
 * talk about it). The chat's own text did this already; every other surface drawn in a chat did not.
 *
 * The class: a component that calls `openFileAnywhere` itself, or mounts a FileViewer of its own,
 * skips the chat around it. Components open through hooks/useOpenFile.ts, which asks the nearest
 * chat (utils/file-open-host.ts) first; the ones that have no chat to ask are listed with why.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileOpenHostAt, markFileOpenHost } from '../../web/src/utils/file-open-host'

const WEB = path.resolve('web/src')
const read = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf-8')
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, '$1')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(path.relative(WEB, p).split(path.sep).join('/'))
  }
  return out
}

/** Who may open the app's viewer directly, and why no chat is asked. */
const DIRECT: Record<string, string> = {
  'utils/open-anywhere.ts': 'defines it; its click fallback asks the chat around the link first',
  'hooks/useOpenFile.ts': 'asks the nearest chat first',
  'utils/agent-ref-open.ts': 'a link that arrived from outside the page (another window, the app)',
  'pages/OpenAgentRefPage.tsx': 'a page opened by such a link: no chat on it',
}
/** Who mounts a viewer of its own, and why. */
const VIEWERS: Record<string, string> = {
  'components/common/LazyFileViewer.tsx': 'the lazy wrapper',
  'components/common/AnywhereFileViewer.tsx': 'the app viewer itself',
  'components/inbox/LetterReader.tsx': 'a letter read outside any session (the inbox); a session opens its letters in its own panel',
  'components/settings/sections/MailRulesFileRow.tsx': 'Settings has no chat',
}

describe('a file opens beside the chat it was asked for in', () => {
  const files = walk(WEB)
  it('only the listed files open the app viewer directly', () => {
    const found = files.filter((f) => /\bopenFileAnywhere\s*\(/.test(code(read(f))))
    expect(found.sort(), 'open through hooks/useOpenFile.ts, so the chat around it takes the file').toEqual(Object.keys(DIRECT).sort())
  })
  it('only the listed files mount a viewer of their own', () => {
    const found = files.filter((f) => /<(Lazy)?FileViewer\b|import\([^)]*\/FileViewer['"]\)/.test(code(read(f))))
    expect(found.sort()).toEqual(Object.keys(VIEWERS).sort())
  })
  it('the session panel and the Org node (its side bar) offer their chat', () => {
    for (const f of ['components/sessions/SessionPanel.tsx', 'components/org/OrgNodeDetail.tsx']) {
      expect(read(f), f).toContain('<FileOpenHostContext.Provider value=')
      expect(read(f), f).toMatch(/markFileOpenHost\(/)
    }
  })
  it('a chat with no room for two, or under a dialog, leaves the file to the viewer, which closes back to what named it; the plan\'s popup closes for it', () => {
    const panel = code(read('components/sessions/SessionPanel.tsx'))
    const at = panel.indexOf('const takeFile =')
    const take = panel.slice(at, panel.indexOf('openFileHere(req)', at))
    expect(take).toContain('if (phoneWidth || window.innerWidth < FILE_BESIDE_MIN_WIDTH) return false')
    expect(take).toContain('if (!planPopoverOpen && modalCovers(panelRef.current)) return false')
    // Every surface asks it; none is handed the opener that never declines.
    expect(panel).toContain('<FileOpenHostContext.Provider value={takeFile}>')
    expect(panel).toContain('markFileOpenHost(panelRef.current, takeFile)')
    expect(panel).toContain('fileHostRef.current = takeFile')
    const located = panel.slice(panel.indexOf('const openLocatedFile ='))
    expect(located.slice(0, located.indexOf("setActiveView('files')"))).toContain('setPlanPopoverOpen(false)')
  })
  it('the nearest host around a link takes it, and none once it is gone', () => {
    type Node = { parentElement: Node | null }
    const outer: Node = { parentElement: null }, inner: Node = { parentElement: outer }, link: Node = { parentElement: inner }
    const el = (n: Node) => n as unknown as Element
    const a = () => true, b = () => true
    expect(fileOpenHostAt(el(link))).toBeNull()
    const offOuter = markFileOpenHost(el(outer), a)
    expect(fileOpenHostAt(el(link))).toBe(a)
    const offInner = markFileOpenHost(el(inner), b)
    expect(fileOpenHostAt(el(link))).toBe(b)
    offInner()
    expect(fileOpenHostAt(el(link))).toBe(a)
    offOuter()
    expect(fileOpenHostAt(el(link))).toBeNull()
  })
})
