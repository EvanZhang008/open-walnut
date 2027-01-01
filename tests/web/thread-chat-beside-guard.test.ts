/**
 * Guard: a thread card's box offers Show in chat (his bubble a button, the menu's item) wherever its
 * page has a way to the chat of its session, and only there (threads_card_boxes, review round 2, R2-3;
 * the context is web/src/components/org/thread-chat-beside.ts, default none). A surface hands over the
 * way itself, never whether the chat shows or how wide the window is: a surface that said "beside" while
 * the chat lay under it had a press that did nothing, and one that said "not beside" had none (2026-12-26).
 *
 * Read from the source: every place a thread card is drawn. It starts at the card kinds' components
 * (OrgThreads.tsx and PoppedThreadCard.tsx exports) and follows each mount outward, through the
 * components that mount them, until a mount sits inside `<ChatBeside.Provider value={...}>` (the
 * surface says how its chat comes on screen) or in a file listed below as drawing no chat. A new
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

/** Surfaces that draw thread cards with no way to the chat of their session: why. */
const NO_CHAT: Record<string, string> = {
  // The Org page's side bar draws a node's Threads, streamed (card-stream-provider.tsx), beside its
  // chat while the page shows that chat (OrgNodeDetail `shown === 'chat'`). The rail does not say
  // so yet: its cards offer no Show in chat.
  [`${ORG}/OrgTaskRail.tsx`]: 'a node\'s Threads in the Org page\'s side bar: its chat is beside them only while the page shows it, and the rail does not say so yet',
  'web/src/components/actions/TaskAsks.tsx': 'a task row\'s asks in a list, or under a plugin\'s own item: no chat beside it',
}

/** The way to the chat each surface gives: the provider's value, as written, never a condition. */
const BESIDE: Record<string, string[]> = {
  'web/src/components/sessions/SessionThreadsPane.tsx': ['onShowChat'],
  'web/src/components/sessions/ThreadsOnlyView.tsx': ['showChat'],
  // Above the chat, in its own body: there whenever the strip is.
  'web/src/components/actions/SessionActionStrip.tsx': ['CHAT_IN_VIEW', 'CHAT_IN_VIEW'],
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

describe('Show in chat wherever there is a way to the chat, and only there', () => {
  const { leaves, unknown } = reached()

  it('every surface that draws a thread card says how its chat comes on screen, or is listed as having no way to one', () => {
    expect(unknown, 'a mount with no surface to decide it').toEqual([])
    const provides = Object.fromEntries([...leaves].filter(([f]) => !NO_CHAT[f]).map(([f, v]) => [f, v]))
    expect(provides, 'a new surface: wrap its cards in <ChatBeside.Provider value={its switch to the chat}>, or list it in NO_CHAT with why').toEqual(BESIDE)
  })

  it('each surface listed as having no chat still draws a card, and gives no way to one', () => {
    for (const f of Object.keys(NO_CHAT)) {
      expect(leaves.has(f), `${f} draws no card any more: take it off`).toBe(true)
      expect(code(f), f).not.toMatch(/ChatBeside\.Provider/)
    }
  })

  it('the panel hands its Threads pane the bar\'s own Show chat', () => {
    const panel = code('web/src/components/sessions/SessionPanel.tsx')
    expect(panel).toMatch(/const bringChat = useLeanCallback\(\(\) => collapseChat\(false\), \[\]\)/)
    expect(panel).toMatch(/onShowChat=\{bringChat\}/)
  })

  it('the box reads the context: no way to a chat, no button and no Show in chat item', () => {
    const boxes = code(`${ORG}/thread-card-boxes.tsx`)
    // One way from a card to the chat, for every kind of box: it reads the context and hands the way on.
    expect(boxes.match(/beside: !!bringChat,/g)).toHaveLength(1)
    expect(boxes.match(/useBringChat\(\)/g)).toHaveLength(1)
    expect(boxes.match(/showInChat\(/g)).toHaveLength(1)
    expect(boxes).toMatch(/showInChat\([^;]*?, bringChat,\s/)
    expect(boxes).toMatch(/<Bubble key=\{m\.id\} m=\{m\} t=\{t\} onShow=\{beside \? show : null\} \/>/)
    // The menu's row, only for a box with a message of his to go to.
    expect(boxes).toMatch(/toChat = beside && !!his;/)
    expect(boxes).toMatch(/onShow=\{toChat \? \(\) => show\(his\) : null\}/)
    // The static bubble has no role, no focus stop and no tooltip.
    const statics = boxes.slice(boxes.indexOf('if (!onShow) return'), boxes.indexOf('const show = (e: MouseEvent)'))
    expect(statics).not.toMatch(/role=|tabIndex|data-hover-tip|onClick/)
    const menu = code(`${ORG}/thread-card-box-menu.tsx`)
    expect(menu).toMatch(/\.\.\.\(onShow \? \[\{ key: 'show-in-chat'/)
    // The context's default is no way.
    expect(read(`${ORG}/thread-chat-beside.ts`)).toMatch(/createContext<BringChat \| null>\(null\)/)
  })
})
