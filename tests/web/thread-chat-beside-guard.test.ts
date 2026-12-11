/**
 * Guard: a thread card's box offers Show in chat (his bubble a button, the menu's item) only where
 * the chat of its session is on screen beside it (threads_card_boxes, review round 2, R2-3; the
 * context is web/src/components/org/thread-chat-beside.ts, default off).
 *
 * Read from the source: every place a thread card is drawn. It starts at the card kinds' components
 * (OrgThreads.tsx and PoppedThreadCard.tsx exports) and follows each mount outward, through the
 * components that mount them, until a mount sits inside `<ChatBeside.Provider value={...}>` (the
 * surface says whether its chat is beside) or in a file listed below as drawing no chat. A new
 * surface fails here until it does one of the two; a listed one that no longer draws a card fails too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no mount. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')

const CARD_KINDS = [`${ORG}/OrgThreads.tsx`, `${ORG}/PoppedThreadCard.tsx`]
// A component exported as a function, or memo'd (`export const X = memo(function X(`).
const exportsOf = (src: string) => [...src.matchAll(/export (?:function (\w+)|const (\w+) = memo\()/g)].map((m) => (m[1] ?? m[2])!)

/** Surfaces that draw thread cards with no chat of their session on screen: why. */
const NO_CHAT: Record<string, string> = {
  // The Org page's side bar draws a node's Threads, streamed (card-stream-provider.tsx), beside its
  // chat while the page shows that chat (OrgNodeDetail `shown === 'chat'`). The rail does not say
  // so yet: its cards offer no Show in chat.
  [`${ORG}/OrgTaskRail.tsx`]: 'a node\'s Threads in the Org page\'s side bar: its chat is beside them only while the page shows it, and the rail does not say so yet',
  'web/src/components/actions/RowAsks.tsx': 'a task row\'s asks in a list: no chat beside a row',
}

/** What the chat-beside value is at each surface that says it: the provider's value, as written. */
const BESIDE: Record<string, string[]> = {
  'web/src/components/sessions/SessionThreadsPane.tsx': ['true'],
  'web/src/components/sessions/ThreadsOnlyView.tsx': ['chatShown'],
  'web/src/components/actions/SessionActionStrip.tsx': ['true', 'true'],
}

function reached(): { leaves: Map<string, string[]>; unknown: string[] } {
  const files = walk('web/src')
  const src = new Map(files.map((f) => [f, code(f)]))
  const leaves = new Map<string, string[]>()
  const unknown: string[] = []
  const seen = new Set<string>()
  let frontier = CARD_KINDS.flatMap((f) => exportsOf(src.get(f)!))
  while (frontier.length) {
    const next: string[] = []
    for (const comp of frontier) {
      if (seen.has(comp)) continue
      seen.add(comp)
      for (const f of files) {
        if (CARD_KINDS.includes(f)) continue
        const s = src.get(f)!
        for (const m of s.matchAll(new RegExp(`<${comp}\\b`, 'g'))) {
          // Inside a provider: the last one opened before the mount, in the same function, not closed since.
          const open = s.lastIndexOf('<ChatBeside.Provider value={', m.index!)
          const between = open < 0 ? '' : s.slice(open, m.index!)
          const provided = open >= 0 && !between.includes('</ChatBeside.Provider>') && !/\n\s*(?:export )?function /.test(between)
            ? /^<ChatBeside\.Provider value=\{([^}]*)\}>/.exec(between) : null
          if (provided) leaves.set(f, [...(leaves.get(f) ?? []), provided[1]!])
          else if (NO_CHAT[f]) leaves.set(f, leaves.get(f) ?? [])
          else {
            // A component that passes a card on: follow its own mounts outward.
            const owners = exportsOf(s)
            if (owners.length) next.push(...owners)
            else unknown.push(`${f}: <${comp}>`)
          }
        }
      }
    }
    frontier = next
  }
  return { leaves, unknown }
}

describe('Show in chat only where the chat is on screen', () => {
  const { leaves, unknown } = reached()

  it('every surface that draws a thread card says whether its chat is beside, or is listed as drawing none', () => {
    expect(unknown, 'a mount with no surface to decide it').toEqual([])
    const provides = Object.fromEntries([...leaves].filter(([f]) => !NO_CHAT[f]).map(([f, v]) => [f, v]))
    expect(provides, 'a new surface: wrap its cards in <ChatBeside.Provider value={chat on screen}>, or list it in NO_CHAT with why').toEqual(BESIDE)
  })

  it('each surface listed as drawing no chat still draws a card, and provides no chat', () => {
    for (const f of Object.keys(NO_CHAT)) {
      expect(leaves.has(f), `${f} draws no card any more: take it off`).toBe(true)
      expect(code(f), f).not.toMatch(/ChatBeside\.Provider/)
    }
  })

  it('the box reads the context: no chat, no button and no Show in chat item', () => {
    const boxes = code(`${ORG}/thread-card-boxes.tsx`)
    expect(boxes).toMatch(/const beside = useChatBeside\(\)/)
    expect(boxes).toMatch(/<Bubble key=\{m\.id\} m=\{m\} t=\{t\} onShow=\{beside \? show : null\} \/>/)
    expect(boxes).toMatch(/onShow=\{beside \? \(\) => show\(his\) : null\}/)
    // The static bubble has no role, no focus stop and no tooltip.
    const statics = boxes.slice(boxes.indexOf('if (!onShow) return'), boxes.indexOf('const show = (e: MouseEvent)'))
    expect(statics).not.toMatch(/role=|tabIndex|data-hover-tip|onClick/)
    const menu = code(`${ORG}/thread-card-box-menu.tsx`)
    expect(menu).toMatch(/\.\.\.\(onShow \? \[\{ key: 'show-in-chat'/)
    // The context's default is no chat.
    expect(read(`${ORG}/thread-chat-beside.ts`)).toMatch(/createContext\(false\)/)
  })
})
