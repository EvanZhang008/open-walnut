/**
 * A file viewer follows the phone layer that opened it (web/src/hooks/phone-layer-scope.ts).
 *
 * The viewer's file layer (SessionFileExplorer, `file:<path>`) sat on nothing when a letter in the
 * notifications panel opened it: on a rotation back to phone both registered in one tick, child
 * first, so the file landed UNDER the panel and one Back closed both; and a wider window closed a
 * panel that holds no keep flag together with the file inside it (2026-12-13). Now a layer that
 * opens a viewer inside it wraps that part in `PhoneLayerScope`, the viewer's layer takes it as its
 * parent, and a kept layer keeps the one it sits on.
 *
 * Source guard: every file that renders a file viewer is listed with how its viewer sits: under
 * the PhoneLayerScope of a named owner (which must reach it through its imports and give the
 * scope its own layer's id), with the parent passed by hand, or on no layer at all (why). A new
 * opener fails here until it is listed.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const WEB = path.resolve(import.meta.dirname, '../../web/src')
const read = (rel: string) => readFileSync(path.join(WEB, rel), 'utf8')

type Sits =
  | { scope: string }
  | { parent: string }
  | { alone: string }

/** Every opener, by file: where its viewer's layer sits. */
const OPENERS: Record<string, Sits> = {
  // The letter reader lives in the notifications panel: a file opened from a letter sits on it.
  'components/inbox/LetterReader.tsx': { scope: 'components/common/NotificationPanel.tsx' },
  // The rules file opens from the Mail rules section of a Settings pane: it sits on that pane.
  'components/settings/sections/MailRulesFileRow.tsx': { scope: 'pages/SettingsPage.tsx' },
  // The session's Files view hands its own view layer id to the explorer.
  'components/sessions/SessionPanel.tsx': { parent: 'phoneParentId=' },
  'components/common/AnywhereFileViewer.tsx': { alone: 'the app root viewer every chat, Brief and board link opens: it belongs to no layer, so no layer closing takes it, and it floats above the layers of the moment it registers (FileViewer floating)' },
  'plugins/views.tsx': { alone: 'a plugin page shows the explorer as the page itself, over no layer' },
}

/** Owners giving a scope, with the id their own layer registers (the scope must name the same). */
const SCOPES: Record<string, { idText: string; layerFile: string }> = {
  'components/common/NotificationPanel.tsx': { idText: "'notifications'", layerFile: 'components/common/NotificationPanel.tsx' },
  'pages/SettingsPage.tsx': { idText: '`settings-pane:${paneId}`', layerFile: 'components/settings/usePhoneSettingsPane.ts' },
}

/** The viewer itself and its lazy wrapper: they are what is opened, not openers. */
const VIEWER_FILES = ['components/common/FileViewer.tsx', 'components/common/LazyFileViewer.tsx']
// A JSX tag, a createElement call, or a dynamic import of the viewer by any path.
const OPENS_VIEWER = /<(?:FileViewer|LazyFileViewer|SessionFileExplorer)\b|createElement\(\s*(?:FileViewer|LazyFileViewer|SessionFileExplorer)\b|import\(\s*['"][^'"]*\/(?:FileViewer|LazyFileViewer)['"]\s*\)/

function listFiles(dir: string, out: string[] = []): string[] {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) listFiles(p, out)
    else if (/\.(ts|tsx)$/.test(ent.name) && !/\.(test|spec)\.tsx?$/.test(ent.name)) out.push(p)
  }
  return out
}
const rel = (abs: string) => path.relative(WEB, abs).split(path.sep).join('/')

function resolveImport(fromRel: string, spec: string): string | null {
  let base: string
  if (spec.startsWith('@/')) base = path.join(WEB, spec.slice(2))
  else if (spec.startsWith('.')) base = path.join(WEB, path.dirname(fromRel), spec)
  else return null
  for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (existsSync(c) && /\.(ts|tsx)$/.test(c)) return rel(c)
  }
  return null
}

/** The files `f` imports (static, dynamic, re-exports). */
function importsOf(f: string): string[] {
  const out: string[] = []
  for (const m of read(f).matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)) {
    const r = resolveImport(f, m[1])
    if (r) out.push(r)
  }
  return out
}

/** Every file `from` reaches through imports, itself included. */
function reachable(from: string): Set<string> {
  const seen = new Set<string>([from])
  const queue = [from]
  while (queue.length) for (const r of importsOf(queue.shift()!)) if (!seen.has(r)) { seen.add(r); queue.push(r) }
  return seen
}

describe('source guard: every file viewer sits on the layer that opened it', () => {
  const allFiles = listFiles(WEB).map(rel)
  const openers = allFiles.filter((f) => !VIEWER_FILES.includes(f) && OPENS_VIEWER.test(read(f)))

  it('every opener is listed with where its viewer sits, and every listed opener still opens one', () => {
    expect(openers.filter((f) => !(f in OPENERS)), 'a new place opens a file viewer: list it in OPENERS (its scope owner, its parent, or why it sits on no layer)').toEqual([])
    expect(Object.keys(OPENERS).filter((f) => !openers.includes(f)), 'stale entry').toEqual([])
  })

  it('a scoped opener is reached by its owner, and the owner gives the scope its own layer id while the layer is open', () => {
    for (const [file, sits] of Object.entries(OPENERS)) {
      if (!('scope' in sits)) continue
      const owner = sits.scope
      expect(SCOPES[owner], `${owner} is no listed scope owner`).toBeTruthy()
      const fromOwner = reachable(owner)
      expect(fromOwner.has(file), `${owner} does not reach ${file}`).toBe(true)
      // No other way in: every file importing the opener is itself reached from its owner.
      const importers = allFiles.filter((f) => f !== file && importsOf(f).includes(file))
      expect(importers.filter((f) => !fromOwner.has(f)), `${file} is rendered outside ${owner}'s scope too: list that place`).toEqual([])
      const { idText, layerFile } = SCOPES[owner]
      const scopeAt = read(owner).match(/<PhoneLayerScope\s+id=\{([^}]*(?:\}[^}]*)?)\}>/)
      expect(scopeAt, `${owner} renders no PhoneLayerScope`).toBeTruthy()
      expect(scopeAt![1], `${owner}'s scope names its layer, else null`).toMatch(new RegExp(`\\?\\s*${idText.replace(/[$`{}]/g, (c) => `\\${c}`)}\\s*:\\s*null`))
      expect(read(layerFile), `${layerFile} registers ${idText}`).toContain(`id: ${idText}`)
    }
  })

  it('an opener passing its parent by hand does pass it', () => {
    for (const [file, sits] of Object.entries(OPENERS)) {
      if ('parent' in sits) expect(read(file), file).toContain(sits.parent)
    }
  })

  it('the viewer is one layer that takes the scope it opens in, and its explorer registers no second one', () => {
    const viewer = read('components/common/FileViewer.tsx')
    const call = viewer.slice(viewer.indexOf('usePhoneOverlay({'), viewer.indexOf('});', viewer.indexOf('usePhoneOverlay({')))
    expect(call).toMatch(/id: `file-viewer:\$\{filePath\}`/)
    expect(call).toMatch(/keepOnBreakpoint: true/)
    // With no scope (the app root viewer every chat, Brief and board link opens) it floats above.
    expect(call).toMatch(/floating: true/)
    expect(call, 'the viewer names no parent: it takes the PhoneLayerScope it opens in').not.toMatch(/parentId/)
    // Only a file picked from the viewer's tree is a layer, on the viewer's (its own scope).
    expect(viewer).toMatch(/phoneFileLayer="picked"/)
    expect(viewer).toMatch(/<PhoneLayerScope id=\{`file-viewer:\$\{filePath\}`\}>/)
    // Every UI close goes through the layer (Escape, the x, the backdrop), so none leaves an entry.
    expect(viewer).toMatch(/useModalOverlay\(close\)/)
    expect(viewer).not.toMatch(/onClick=\{onClose\}|currentTarget\) onClose\(\)/)
    const explorer = read('components/sessions/SessionFileExplorer.tsx')
    expect(explorer).toMatch(/active: phone && !!selectedFile && \(phoneFileLayer === true \|\| !openedOn\),/)
    expect(explorer).toMatch(/parentId:\s*phoneParentId,/)
    expect(read('hooks/usePhoneOverlayHistory.ts')).toMatch(/o\.parentId \?\? scopeParent/)
  })
})
