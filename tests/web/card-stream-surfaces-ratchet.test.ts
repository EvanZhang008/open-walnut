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
 * Read from the source, as thread-chat-beside-guard does: it starts at the card kinds' components
 * (OrgThreads.tsx and PoppedThreadCard.tsx exports) and follows each mount outward until it sits
 * inside `<SessionCardStream sessionId={...}>` or in a file listed in NO_STREAM. A new surface fails
 * here until it does one of the two; a listed one that stopped drawing a card fails too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { THREAD_LIST_PLACES } from '../../web/src/components/org/thread-list-place'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const PROVIDER = `${ORG}/card-stream-provider.tsx`
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no mount. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')

const CARD_KINDS = [`${ORG}/OrgThreads.tsx`, `${ORG}/PoppedThreadCard.tsx`]
const exportsOf = (src: string) => [...src.matchAll(/export (?:const (\w+) = memo\(|function (\w+))/g)].map((m) => (m[1] ?? m[2])!)

/** Surfaces that draw a thread's card with no session's stream around it: why. */
const NO_STREAM: Record<string, string> = {
  // Drawn on every task row with an ask (task lists, the Org rail's Needs you, a chat's action strip):
  // streaming each would track one session per row, and the page's stream cache keeps 20
  // (session-cache.ts MAX_CACHED), evicting the open chats' own. An ask waits for his answer: the
  // reply comes after it, on the thread's own list.
  [`${ORG}/ThreadAskCard.tsx`]: 'an ask card on many rows: one tracked session per row would evict the open chats from the stream cache',
}

/** The session each streaming surface names, as written. */
const STREAMED: Record<string, string[]> = {
  'web/src/components/sessions/SessionThreadsPane.tsx': ['sessionId'],
  'web/src/components/sessions/ThreadsOnlyView.tsx': ['sessionId'],
  [`${ORG}/TopThread.tsx`]: ['sessionId'],
  [`${ORG}/OrgTaskRail.tsx`]: ['streamSession'],
}

const files = walk('web/src').filter((f) => /\.tsx$/.test(f))
const src = new Map(files.map((f) => [f, code(f)]))

function reached(): { leaves: Map<string, string[]>; unknown: string[] } {
  const leaves = new Map<string, string[]>()
  const unknown: string[] = []
  const seen = new Set<string>()
  let frontier = CARD_KINDS.flatMap((f) => exportsOf(src.get(f)!))
  /** The components followed outward from a mount (not the card kinds' own exports): each must be mounted somewhere. */
  const followed = new Set<string>()
  while (frontier.length) {
    const next: string[] = []
    for (const comp of frontier) {
      if (seen.has(comp)) continue
      seen.add(comp)
      // A followed component mounted nowhere (a page the router mounts, say) has no surface to decide it.
      if (followed.has(comp) && !files.some((f) => new RegExp(`<${comp}\\b`).test(src.get(f)!))) unknown.push(`<${comp}> is mounted by no component`)
      for (const f of files) {
        if (CARD_KINDS.includes(f) || f === PROVIDER) continue
        const s = src.get(f)!
        for (const m of s.matchAll(new RegExp(`<${comp}\\b`, 'g'))) {
          // Inside a provider: the last one opened before the mount, in the same function, not closed since.
          const open = s.lastIndexOf('<SessionCardStream sessionId={', m.index!)
          const between = open < 0 ? '' : s.slice(open, m.index!)
          const provided = open >= 0 && !between.includes('</SessionCardStream>') && !/\n\s*(?:export )?function /.test(between)
            ? /^<SessionCardStream sessionId=\{([^}]*)\}>/.exec(between) : null
          if (provided) leaves.set(f, [...(leaves.get(f) ?? []), provided[1]!])
          else if (NO_STREAM[f]) leaves.set(f, leaves.get(f) ?? [])
          else {
            // A component that passes a card on: follow its own mounts outward.
            const owners = exportsOf(s)
            if (owners.length) { next.push(...owners); for (const o of owners) followed.add(o) }
            else unknown.push(`${f}: <${comp}>`)
          }
        }
      }
    }
    frontier = next
  }
  return { leaves, unknown }
}

describe('ratchet: every Threads list and card outside it shows its reply as it is written', () => {
  const { leaves, unknown } = reached()

  it('every surface that draws a thread card provides its session\'s stream, or is listed with why not', () => {
    expect(unknown, 'a mount with no surface to decide it').toEqual([])
    const provides = Object.fromEntries([...leaves].filter(([f]) => !NO_STREAM[f]))
    expect(provides, `A new surface draws thread cards with no stream: wrap them in <SessionCardStream sessionId={the session that writes their replies}> (${PROVIDER}), or list it in NO_STREAM with why.`).toEqual(STREAMED)
  })

  it('each surface listed as streaming nothing still draws a card, and provides no stream', () => {
    for (const f of Object.keys(NO_STREAM)) {
      expect(leaves.has(f), `${f} draws no card any more: take it off`).toBe(true)
      expect(src.get(f), f).not.toMatch(/SessionCardStream|CardStreamContext/)
    }
  })

  it('every place a Threads list is drawn is a streaming surface', () => {
    for (const place of THREAD_LIST_PLACES) {
      const at = files.filter((f) => src.get(f)!.includes(`place="${place}"`))
      expect(at.length, `no list drawn at ${place}`).toBeGreaterThan(0)
      for (const f of at) expect(leaves.get(f)?.length ?? 0, `${f} draws the list at ${place} with no stream around it`).toBeGreaterThan(0)
    }
  })

  it('one way to provide the stream: only the provider opens the context or makes the store', () => {
    const all = walk('web/src').filter((f) => f !== PROVIDER && f !== `${ORG}/card-stream.ts`)
    const opens = all.filter((f) => /CardStreamContext\.Provider|\buseCardStream\(/.test(code(f)))
    expect(opens, `provide the stream through <SessionCardStream> (${PROVIDER}), never a context of its own`).toEqual([])
  })

  it('the Org rail streams the node\'s session only while its chat beside holds it', () => {
    // The chat's panel seeds the page's stream cache (useSessionStream's stream-subscribe), so the
    // rail adds no request of its own; a node with no session subscribes to nothing.
    expect(code(`${ORG}/OrgNodeDetail.tsx`)).toMatch(/\{\.\.\.\(shown === 'chat' && sessionId \? \{ streamSession: sessionId \} : \{\}\)\}/)
  })
})
