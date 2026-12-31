/**
 * A thread card on the phone draws again only when what it shows changed, and nothing it shows is
 * left out of that test (2026-12-09: on a heavy Threads page every redraw of the list ran every
 * card's body, its boxes and their Markdown, so every tap lagged and a page opened for a thread
 * stuttered on each scroll frame). The list wraps each `OrgThreadCard` in `.equatable()`, and
 * `OrgThreadCardEquality.swift` compares its inputs. A stored property that is neither compared
 * there nor listed as an action would leave a card drawn with a stale value: this fails on one.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ORG = path.resolve(__dirname, '../../ios-native/Walnut/Views/Org')
const read = (f: string) => fs.readFileSync(path.join(ORG, f), 'utf8')

/** A view's stored inputs: `let`/`var` at the struct's own level, not wrappers, not computed, not static. */
function storedInputs(src: string, view = 'OrgThreadCard'): string[] {
  const start = src.indexOf(`struct ${view}: View {`)
  expect(start, `${view} is declared in OrgThreadsView.swift`).toBeGreaterThan(-1)
  const body = src.slice(start, src.indexOf('\n}\n', start))
  const out: string[] = []
  for (const line of body.split('\n')) {
    const m = /^ {4}(?:(?:internal|public|package|fileprivate) )?(?:let|var) (\w+)\s*(?::[^={]*)?(=.*)?$/.exec(line)
    if (!m) continue
    // A computed property opens a brace on its line and assigns nothing.
    if (!m[2] && /\{\s*$/.test(line)) continue
    out.push(m[1])
  }
  return out
}

describe('a thread card is compared by everything it shows', () => {
  const card = read('OrgThreadsView.swift')
  const eq = read('OrgThreadCardEquality.swift')
  const actions = [...(/static let actions = \[([\s\S]*?)\]/.exec(eq)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1])
  const compared = new Set([...eq.matchAll(/\ba\.(\w+)\b/g)].map((m) => m[1]))
  // Compared by what the card shows from them: each read by a computed property `==` compares.
  const shownFrom = [...(/static let comparedByWhatItShows = \[([\s\S]*?)\]/.exec(eq)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1])
  for (const name of shownFrom) {
    const derived = [...eq.matchAll(/private var (\w+)[^{]*\{([^\n]*)\}/g)].filter((m) => new RegExp(`\\b${name}\\b`).test(m[2])).map((m) => m[1])
    if (derived.some((d) => compared.has(d))) compared.add(name)
  }

  it('reads the card inputs from source', () => {
    const inputs = storedInputs(card)
    expect(inputs).toContain('thread')
    expect(inputs).toContain('onEdit')
    expect(inputs.length).toBeGreaterThan(30)
  })

  it('every stored input is compared or is an action', () => {
    const missing = storedInputs(card).filter((p) => !compared.has(p) && !actions.includes(p))
    expect(missing, `compare these in OrgThreadCardEquality.swift, or list them as actions: ${missing.join(', ')}`).toEqual([])
  })

  it('every listed action is a stored input of the card', () => {
    const inputs = storedInputs(card)
    expect(actions.filter((a) => !inputs.includes(a))).toEqual([])
  })

  it('an optional action is compared by whether it is there', () => {
    for (const a of actions) {
      const optional = new RegExp(`^ {4}var ${a}: \\(\\(.*\\)\\?`, 'm').test(card)
      if (optional) expect(eq, a).toContain(`(a.${a} == nil) == (b.${a} == nil)`)
    }
  })

  it('no environment value a card reads is a closure', () => {
    // A closure is a new value on every draw of the list, so every card reading it drew again
    // whatever the gate said (2026-12-09: the Conversation opener, measured while scrolling).
    const start = card.indexOf('struct OrgThreadCard: View {')
    const body = card.slice(start, card.indexOf('\n}\n', start))
    const keys = [...new Set([...body.matchAll(/@Environment\(\\\.(\w+)\)/g)].map((m) => m[1]))]
    expect(keys).toContain('orgThreadConversationOpened')
    const APP = path.resolve(__dirname, '../../ios-native/Walnut')
    const all = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? all(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])
    const sources = all(APP).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    for (const k of keys) {
      const decl = new RegExp(`(?:@Entry )?var ${k}: ([^={\\n]+)`).exec(sources)
      // SwiftUI's own keys (colorScheme, dynamicTypeSize) are declared outside the app.
      if (!decl) continue
      expect(decl[1], `${k} is a closure`).not.toMatch(/->/)
    }
  })

  it('the list draws each card through the equatable gate', () => {
    const at = card.indexOf('let drawnCard = OrgThreadCard(')
    expect(at).toBeGreaterThan(-1)
    const after = card.slice(at, card.indexOf('\n    }\n', at))
    // Drawn in one place, through the gate (`OrgWindowed` builds it only near his screen).
    expect(after.match(/\bdrawnCard\b/g)).toHaveLength(2)
    // Outside the gate only the card's own id for its fields (ReplyBox): a string, the same on every draw.
    expect(after).toMatch(/\n\s*drawnCard\.equatable\(\)\.environment\(\\\.orgCardID, t\.id\)\n/)
  })
})

/**
 * The list itself: the page over it is drawn again on every frame the keyboard moves, and drew the whole
 * list each time (2026-12-29).
 */
describe('the Threads list is compared by everything its page gives it', () => {
  const APP = path.resolve(__dirname, '../../ios-native/Walnut')
  const eq = read('OrgThreadsListEquality.swift').replace(/\/\/.*$/gm, '')
  const inputs = storedInputs(read('OrgThreadsView.swift'), 'OrgThreadsView')
  const through = [...(/static let handedThrough = \[([^\]]*)\]/.exec(eq)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1])

  it('every stored input is compared or handed through', () => {
    expect(inputs).toEqual(expect.arrayContaining(['store', 'focus', 'cover', 'onClose']))
    const compared = new Set([...eq.matchAll(/\ba\.(\w+)\b/g)].map((m) => m[1]))
    expect(inputs.filter((p) => !compared.has(p) && !through.includes(p)), 'compare these in OrgThreadsListEquality.swift').toEqual([])
    expect(through.filter((p) => !inputs.includes(p))).toEqual([])
    expect(eq).toContain('(a.onClose == nil) == (b.onClose == nil)')
  })

  it('every page draws it through the equatable gate', () => {
    const all = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? all(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])
    const uses = all(APP).flatMap((f) => {
      const lines = fs.readFileSync(f, 'utf8').split('\n')
      return lines.flatMap((l, i) => {
        if (!/(?<!\w)OrgThreadsView\(/.test(l.replace(/\/\/.*$/, ''))) return []
        // Its call ends on the first line whose brackets close; the gate is the next one.
        let open = 0, end = i
        for (; end < lines.length; end++) {
          open += (lines[end].match(/\(/g) ?? []).length - (lines[end].match(/\)/g) ?? []).length
          if (open <= 0) break
        }
        return [{ at: `${path.basename(f)}:${i + 1}`, gated: /^\s*\.equatable\(\)/.test(lines[end + 1] ?? '') }]
      })
    })
    expect(uses.length).toBeGreaterThanOrEqual(3)
    expect(uses.filter((u) => !u.gated).map((u) => u.at)).toEqual([])
  })
})

/**
 * While a finger moves the list nothing but a press works it out again (`OrgListRest`), and nothing outside
 * it draws the page over it: each such redraw was one long frame in the scroll (measured on a phone with 38
 * cards: the answer to an Acknowledge, the clock's minute, and the page's own note that a touch is down).
 */
describe('nothing draws the Threads list or its page again while it is scrolled', () => {
  const VIEWS = path.resolve(__dirname, '../../ios-native/Walnut/Views')
  const code = (f: string) => fs.readFileSync(path.join(VIEWS, f), 'utf8').replace(/^\s*\/\/.*$/gm, '')
  const list = code('Org/OrgThreadsView.swift')
  const only = code('Sessions/ThreadsOnlyView.swift')

  it('the list is worked out in one place, through `rest`, inside the closure that reads it', () => {
    expect(list.match(/\bcontent\(now:/g)).toHaveLength(2)
    expect(list).toMatch(/ScrollViewReader \{ proxy in\n\s*let _ = restTick\n\s*rest\.list\(keeps: !owesFocus, again: \{ restTick \+= 1 \}\) \{ content\(now: now, proxy: proxy\) \}\n\s*\}/)
    // A second reader inside it would read the stores in a closure of its own, past `rest`.
    expect(list.match(/ScrollViewReader \{/g)).toHaveLength(1)
  })

  it('a card takes the other threads from the draw, never from the store', () => {
    const at = list.indexOf('let drawnCard = OrgThreadCard(')
    expect(list.slice(at, list.indexOf('\n        )\n', at))).not.toMatch(/store\.(threads|lastRead)\b/)
  })

  it('the Threads only page is compared by everything the session page gives it', () => {
    const inputs = storedInputs(only, 'ThreadsOnlyView')
    const compared = new Set([...only.matchAll(/\ba\.(\w+)\b/g)].map((m) => m[1]))
    const through = [...(/static let handedThrough = \[([^\]]*)\]/.exec(only)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1])
    expect(inputs).toEqual(expect.arrayContaining(['store', 'visit', 'focus']))
    expect(inputs.filter((p) => !compared.has(p) && !through.includes(p))).toEqual([])
    expect(code('Sessions/SessionConversationView.swift')).toMatch(/onFocusTaken: \{ onlyFocus = nil \}\)\n\s*\.equatable\(\)/)
  })

  it('no page over the list follows its reads or a touch in its own body', () => {
    for (const f of ['Sessions/ThreadsOnlyView.swift', 'Org/TaskThreadsSheet.swift', 'Org/OrgNodePage.swift', 'Chat/ChatView.swift']) {
      expect(code(f), f).not.toMatch(/\.(?:onChange\(of|task\(id): \w+\.(?:threads|lastRead|answeredAt)\b/)
      expect(code(f), f).not.toMatch(/@GestureState/)
    }
  })
})

/**
 * A card's boxes and entries are worked out once per key (`OrgThreadCardMemo`): every input of the
 * pass it caches (`OrgThreadBoxes.of`, `OrgThreadEntries.body`) and every mutable static a type it
 * reads holds (the holding rule's moments, `OrgHoldingAck.since` and `readFrom`) must be in that
 * key, or a card shows boxes worked out for an older input (2026-12-09 review).
 */
describe('a card caches its boxes and entries under every input they read', () => {
  const APP = path.resolve(__dirname, '../../ios-native/Walnut')
  const all = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? all(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])
  const files = all(APP).map((f) => [path.relative(APP, f), fs.readFileSync(f, 'utf8')] as const)
  const memo = read('OrgThreadCardEquality.swift')
  const key = (name: string) => {
    const at = memo.indexOf(`struct ${name}: Equatable {`)
    expect(at, `${name} is declared in OrgThreadCardEquality.swift`).toBeGreaterThan(-1)
    return memo.slice(at, memo.indexOf('\n    }\n', at))
  }
  const fields = (k: string) => [...k.matchAll(/^\s+(?:let|var) (\w+)/gm)].map((m) => m[1])
  /** Mutable statics of a type that are not read for a card's boxes or entries, and why. */
  const NOT_READ: Record<string, string> = {
    'OrgThreadsPerf.counts': 'the DEBUG counters: written, never read by a pass',
    'OrgThreadsPerf.steps': 'the DEBUG cold-open steps: written, never read by a pass',
    'OrgThreadsStore.nodes': 'the stores by node: the entries pass names the store only in a comment',
  }

  for (const [pass, fn, keyName] of [
    ['Views/Org/OrgThreadBoxes.swift', 'of', 'BoxesKey'],
    ['Views/Org/OrgThreadEntries.swift', 'body', 'EntriesKey'],
  ] as const) {
    const src = fs.readFileSync(path.join(APP, pass), 'utf8')
    const k = key(keyName)

    it(`${keyName} holds every parameter of ${fn}`, () => {
      const sig = new RegExp(`static func ${fn}\\(([^)]*)\\)`).exec(src)
      expect(sig, `${pass} declares static func ${fn}`).not.toBeNull()
      const params = sig![1].split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
        const [label, name] = p.split(':')[0].trim().split(/\s+/)
        // The unlabelled thread is the key's `thread`.
        return label === '_' ? 'thread' : (name ?? label)
      })
      expect(params.length).toBeGreaterThan(2)
      expect(params.filter((p) => !fields(k).includes(p)), `add these to ${keyName}`).toEqual([])
    })

    it(`${keyName} holds every mutable static a type ${fn} reads holds`, () => {
      const types = [...new Set([...src.matchAll(/\b(Org\w+|ServerClientSettings)\.\w+/g)].map((m) => m[1]))]
      const statics: string[] = []
      for (const t of types) {
        const decl = files.find(([, s]) => new RegExp(`^(?:final class|class|struct|enum|extension) ${t}\\b`, 'm').test(s))
        if (!decl) continue
        for (const m of decl[1].matchAll(/^\s*(?:nonisolated\(unsafe\) )?(?:private(?:\(set\))? )?static var (\w+)(\s*:[^={\n]*)?(\s*=[^\n]*)?\s*$/gm)) {
          statics.push(`${t}.${m[1]}`)
        }
      }
      expect(statics).toContain('OrgHoldingAck.since')
      const missing = statics.filter((v) => !(v in NOT_READ) && !k.includes(`= ${v}`))
      expect(missing, `add these to ${keyName} as a var set from each, or to NOT_READ with why`).toEqual([])
    })
  }

  it('NOT_READ names statics that are still there', () => {
    for (const v of Object.keys(NOT_READ)) {
      const [t, name] = v.split('.')
      const decl = files.find(([, s]) => new RegExp(`^(?:final class|class|struct|enum|extension) ${t}\\b`, 'm').test(s))
      expect(decl?.[1] ?? '', v).toMatch(new RegExp(`static var ${name}\\b`))
    }
  })
})
