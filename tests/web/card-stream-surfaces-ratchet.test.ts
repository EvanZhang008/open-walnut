/**
 * RATCHET: every surface that draws a node's Threads list, or a thread's card outside it, gives its
 * cards the words their session is writing (experiment threads_card_stream;
 * web/src/components/org/card-stream-provider.tsx), or is listed below with why it does not.
 *
 * 2026-12-10, measured with a real session on the production build: on the Org page a lead's session
 * streamed a 60-line reply for 21 s in its chat while its card in the side bar's Threads showed
 * nothing, then the whole reply 1.8 s after the chat ended. Only the three surfaces beside a chat
 * provided the stream; the Org rail, which draws the same list, did not.
 *
 * Read from the source, as thread-chat-beside-guard does. It starts at every component that reads
 * the stream (a call of a READERS hook, through any hook of our own that calls one) and follows each
 * mount outward, through the component the mount sits in, until it sits inside
 * `<SessionCardStream sessionId={...}>` or is listed in NO_STREAM by its file and the component it
 * mounts. Components are seen in every form a file declares them (function, arrow, memo, forwardRef,
 * default export) and under every name they are exported or imported as. A new surface fails here
 * until it does one of the two; a listed one that stopped drawing its card fails too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { THREAD_LIST_PLACES } from '../../web/src/components/org/thread-list-place'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const PROVIDER = `${ORG}/card-stream-provider.tsx`
const STREAM = `${ORG}/card-stream.ts`
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no mount. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')

/** The hooks that read a session's live words from the context (card-stream.ts). */
const READERS = ['useLiveFor', 'useLiveWords', 'useLiftedLive', 'useCardStreamSession']

/** Mounts of a stream reader with no session's stream around them, keyed `file <Component>`: why. */
const NO_STREAM: Record<string, string> = {
  // A held ask: a task row's asks (TaskAsks), the Org rail's Needs you, a chat's action strip. The
  // card holds a question that waits for his answer, so no reply of its own is being written while
  // it shows; the reply comes after he answers and streams on the thread's own list (and in the
  // strip, the chat's own TopThread). On a list of rows, streaming each would also track one
  // session per row, past the page's stream cache (session-cache.ts MAX_CACHED).
  [`${ORG}/ThreadAskCard.tsx <ThreadItem>`]: 'a held ask waits for his answer, so no reply is written while it shows; its reply streams on the thread\'s own list',
}

/** The session each streaming surface names, as written. */
const STREAMED: Record<string, string[]> = {
  'web/src/components/sessions/SessionThreadsPane.tsx': ['sessionId'],
  'web/src/components/sessions/ThreadsOnlyView.tsx': ['props.sessionId'],
  [`${ORG}/TopThread.tsx`]: ['props.sessionId'],
  [`${ORG}/OrgTaskRail.tsx`]: ['streamSession'],
  // One provider for its two cards: the whole one, and the decision alone.
  [`${ORG}/ThreadRefCard.tsx`]: ['owner ? resolveTaskSessionId(owner) : null', 'owner ? resolveTaskSessionId(owner) : null'],
}

interface Decl { name: string; at: number; isDefault: boolean; own: boolean }
/** A file's top-level declarations, in order: functions, consts (arrow, memo, forwardRef), defaults. */
function declsOf(s: string): Decl[] {
  const re = /^(export\s+)?(default\s+)?(?:(?:async\s+)?function\s*(\w*)|(?:const|let)\s+(\w+)|(?=memo\(|forwardRef\(|\())/gm
  const out: Decl[] = []
  for (const m of s.matchAll(re)) {
    const name = m[3] || m[4] || ''
    if (!name && !m[2]) continue
    out.push({ name: name || 'default', at: m.index!, isDefault: !!m[2], own: !m[1] && !(name && new RegExp(`export\\s*(?:default\\s+(?:[\\w.]+\\()*${name}\\b|\\{[^}]*\\b${name}\\b)`).test(s)) })
  }
  return out
}
const enclosing = (decls: Decl[], at: number): Decl | undefined => { let d: Decl | undefined; for (const x of decls) { if (x.at < at) d = x; else break } return d }
const isComponent = (n: string) => /^[A-Z][a-z0-9]\w*$/.test(n)
const isHook = (n: string) => /^use[A-Z]\w*$/.test(n)
const stem = (f: string) => f.replace(/^web\/src\//, '').replace(/\.tsx?$/, '')
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function reached(src: ReadonlyMap<string, string>): { leaves: Map<string, string[]>; exempt: Set<string>; unknown: string[] } {
  const files = [...src.keys()]
  const decls = new Map(files.map((f) => [f, declsOf(src.get(f)!)]))
  /** Every name a declaration of `f` is mounted or called by: its own, its `as` aliases, a default import of its file. */
  const namesOf = (f: string, d: Decl): string[] => {
    const names = new Set(d.name === 'default' ? [] : [d.name])
    for (const s of src.values()) {
      if (d.name !== 'default') for (const m of s.matchAll(new RegExp(`\\b${d.name}\\s+as\\s+(\\w+)`, 'g'))) names.add(m[1]!)
      if (d.isDefault) for (const m of s.matchAll(new RegExp(`import\\s+(\\w+)\\s*(?:,[^;]*)?\\s+from\\s+['"][^'"]*${esc(path.basename(stem(f)))}['"]`, 'g'))) names.add(m[1]!)
    }
    return [...names]
  }
  const leaves = new Map<string, string[]>()
  const exempt = new Set<string>()
  const unknown: string[] = []
  const seen = new Set<string>()
  let frontier: Array<{ f: string; d: Decl }> = []
  const users = (name: string, hook: boolean, cb: (f: string, at: number) => void, only?: string) => {
    const re = hook ? new RegExp(`(?<!function\\s)\\b${name}\\(`, 'g') : new RegExp(`<${name}\\b`, 'g')
    for (const f of only ? [only] : files) {
      if (f === STREAM || f === PROVIDER) continue
      for (const m of src.get(f)!.matchAll(re)) cb(f, m.index!)
    }
  }
  /** The declaration a hook is called in: a component or a hook of our own, followed in turn. */
  const caller = (into: typeof frontier, f: string, at: number, what: string) => {
    const d = enclosing(decls.get(f)!, at)
    if (d && (isComponent(d.name) || isHook(d.name) || d.isDefault)) into.push({ f, d })
    else unknown.push(`${f}: ${what} in ${d?.name ?? 'top level'}, which is neither a component nor a hook`)
  }
  // Seeds: the declarations that call a reader hook.
  for (const r of READERS) users(r, true, (f, at) => caller(frontier, f, at, `${r}()`))
  while (frontier.length) {
    const next: typeof frontier = []
    for (const { f: df, d } of frontier) {
      const key = `${df}#${d.name}`
      if (seen.has(key)) continue
      seen.add(key)
      // A part its file does not export is mounted in that file alone: another file's `<Item>` is its own.
      const only = d.own ? df : undefined
      const names = only ? [d.name] : namesOf(df, d)
      let used = 0
      // Kept under another name (`const Kept = memo(Item, same)`): the mounts are that one's.
      for (const m of src.get(df)!.matchAll(new RegExp(`^(?:export\\s+)?const\\s+(\\w+)\\s*=\\s*(?:memo|forwardRef)\\(${d.name}\\b`, 'gm'))) {
        const kept = decls.get(df)!.find((x) => x.name === m[1])
        if (kept) { used++; next.push({ f: df, d: kept }) }
      }
      for (const n of names) {
        if (isHook(n)) { users(n, true, (f, at) => { used++; caller(next, f, at, `${n}()`) }, only); continue }
        users(n, false, (f, at) => {
          used++
          const s = src.get(f)!
          const home = enclosing(decls.get(f)!, at)
          // Inside a provider: the last one opened before the mount, in the same declaration, not closed since.
          const open = s.lastIndexOf('<SessionCardStream sessionId={', at)
          const between = open < 0 ? '' : s.slice(open, at)
          const provided = open >= 0 && open > (home?.at ?? -1) && !between.includes('</SessionCardStream>')
            ? /^<SessionCardStream sessionId=\{([^}]*)\}>/.exec(between) : null
          if (provided) { leaves.set(f, [...(leaves.get(f) ?? []), provided[1]!]); return }
          if (NO_STREAM[`${f} <${n}>`]) { exempt.add(`${f} <${n}>`); return }
          if (home && (isComponent(home.name) || home.isDefault)) next.push({ f, d: home })
          else unknown.push(`${f}: <${n}> mounted in ${home?.name ?? 'top level'}, which is not a component`)
        }, only)
      }
      if (!used) unknown.push(`${df}: ${d.name} reads the stream but is mounted or called nowhere`)
    }
    frontier = next
  }
  return { leaves, exempt, unknown }
}

const sources = (): Map<string, string> => new Map(walk('web/src').map((f) => [f, code(f)]))

describe('ratchet: every Threads list and card outside it shows its reply as it is written', () => {
  const src = sources()
  const { leaves, exempt, unknown } = reached(src)

  it('every surface that draws a thread card provides its session\'s stream, or is listed with why not', () => {
    expect(unknown, 'a reader of the stream with no surface to decide it').toEqual([])
    expect(Object.fromEntries(leaves), `A new surface draws a stream reader with no stream: wrap it in <SessionCardStream sessionId={the session that writes their replies}> (${PROVIDER}), or list it in NO_STREAM by file and component with why.`).toEqual(STREAMED)
  })

  it('each mount listed as streaming nothing still draws its card, and its file provides no stream', () => {
    for (const k of Object.keys(NO_STREAM)) {
      expect(exempt.has(k), `${k} draws no stream reader any more: take it off`).toBe(true)
      const f = k.split(' ')[0]!
      expect(src.get(f), f).not.toMatch(/SessionCardStream|CardStreamContext/)
    }
  })

  it('every place a Threads list is drawn is a streaming surface', () => {
    for (const place of THREAD_LIST_PLACES) {
      const at = [...src.keys()].filter((f) => src.get(f)!.includes(`place="${place}"`))
      expect(at.length, `no list drawn at ${place}`).toBeGreaterThan(0)
      for (const f of at) expect(leaves.get(f)?.length ?? 0, `${f} draws the list at ${place} with no stream around it`).toBeGreaterThan(0)
    }
  })

  it('one way to provide the stream: only the provider opens the context or makes the store', () => {
    const opens = [...src.keys()].filter((f) => f !== PROVIDER && f !== STREAM && /CardStreamContext\.Provider|\buseCardStream\(/.test(src.get(f)!))
    expect(opens, `provide the stream through <SessionCardStream> (${PROVIDER}), never a context of its own`).toEqual([])
  })

  it('the Org rail streams the node\'s session only while its chat beside holds it', () => {
    // The chat's panel seeds the page's stream cache (useSessionStream's stream-subscribe), so the
    // rail adds no request of its own; a node with no session subscribes to nothing.
    expect(src.get(`${ORG}/OrgNodeDetail.tsx`)).toMatch(/\{\.\.\.\(shown === 'chat' && sessionId \? \{ streamSession: sessionId \} : \{\}\)\}/)
  })

  it('the walk sees a new surface in every form it can be declared and named', () => {
    const base = new Map(src)
    const probe = (file: string, body: string) => {
      const s = new Map(base); s.set(file, body)
      return reached(s)
    }
    const F = `${ORG}/garden-probe.tsx`
    for (const body of [
      'export const Surface = () => <ThreadCardBoxes t={t} />',
      'export const Surface = memo(function Surface() { return <RowWords t={t} /> })',
      'export const Surface = forwardRef(function Surface(p, ref) { return <RowWords t={t} /> })',
      'export default function Surface() { return <ThreadCardBoxes t={t} /> }',
      'export function helper() { return 1 }\nexport const Surface = () => <OrgThreads place="garden" />',
    ]) {
      const r = probe(F, body)
      expect(r.unknown.join('\n'), body).toMatch(/garden-probe\.tsx: Surface reads the stream but is mounted or called nowhere/)
    }
    // Re-exported under another name: its mounts are followed by that name.
    const renamed = 'function Surface() { return <ThreadCardBoxes t={t} /> }\nexport { Surface as Bed }'
    expect(probe(F, renamed).unknown.join('\n')).toMatch(/garden-probe\.tsx: Surface reads the stream but is mounted or called nowhere/)
    const s2 = new Map(base); s2.set(F, renamed); s2.set(`${ORG}/garden-page.tsx`, 'export function Page() { return <SessionCardStream sessionId={bed}><Bed /></SessionCardStream> }')
    expect(reached(s2).leaves.get(`${ORG}/garden-page.tsx`)).toEqual(['bed'])
    // Kept by memo under a name of its own: followed by that name, to the surface that mounts it.
    const kept = 'function Surface() { return <ThreadCardBoxes t={t} /> }\nconst Kept = memo(Surface, same)'
    expect(probe(F, kept).unknown.join('\n')).toMatch(/garden-probe\.tsx: Kept reads the stream but is mounted or called nowhere/)
    expect(probe(F, `${kept}\nexport function Page() { return <SessionCardStream sessionId={bed}><Kept /></SessionCardStream> }`).leaves.get(F)).toEqual(['bed'])
    // An exemption covers its own mount only: another reader mounted in the same file is a surface.
    const ask = `${ORG}/ThreadAskCard.tsx`
    const s3 = new Map(base); s3.set(ask, `${base.get(ask)!}\nexport function Wide() { return <OrgThreads place="garden" /> }\nexport function Bed() { return <Wide /> }`)
    expect(reached(s3).unknown.join('\n')).toMatch(/ThreadAskCard\.tsx: (Bed|Wide) reads the stream but is mounted or called nowhere/)
  })
})
