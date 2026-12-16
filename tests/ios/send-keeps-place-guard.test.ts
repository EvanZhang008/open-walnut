/**
 * On the phone, his own send takes a conversation to its newest message only by the one rule
 * (ios-native/Walnut/Core/SendKeepsPlace.swift, the server experiment chat_send_keeps_place; the
 * web's twin is tests/web/send-keeps-place-guard.test.ts).
 *
 * 2026-12-15, the user: "walnut shouldn't auto go to bottom if user is reply not at bottom". Five
 * send paths of the two conversation stores each pinned the conversation to its end and scrolled
 * there, wherever he was reading ("Sending explicitly accepts a re-pin").
 *
 * Read from the source: every line of the app that pins a conversation to its end
 * (`bottomPinned = true`) stands inside `if SendKeepsPlace.goesToEnd(pinned: bottomPinned, gap: endGap) {`,
 * so a new send path that pins without asking fails here. The other writers are listed below: the
 * reader's own scroll (`setPinned` from the timeline's geometry) and another conversation coming
 * on screen (`followFreshConversation`). Every line that scrolls a conversation to its end
 * (`scrollToBottomSignal += 1`) is counted per file with what it stands under, so a send path that
 * scrolls there without pinning fails here too.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const app = join(import.meta.dirname, '../../ios-native/Walnut')

function swiftFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...swiftFiles(p))
    else if (name.endsWith('.swift')) out.push(p)
  }
  return out
}

/** A line's code, its `//` comment left out. */
const codeOf = (line: string) => line.replace(/\/\/.*$/, '').trim()

/** A file's lines as code: block comments blanked (their line breaks kept), each `//` comment left out. */
const codeLines = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, '')).split('\n').map(codeOf)

const PIN = /\bbottomPinned = true\b/
const ASK = 'if SendKeepsPlace.goesToEnd(pinned: bottomPinned, gap: endGap) {'
/** Another conversation on screen follows its end: no place of his to keep there. */
const FRESH = 'private func followFreshConversation() {'

/** Every pin of a conversation to its end outside the rule, as `file:line`; the property's own default left out. */
function barePins(files: { rel: string; src: string }[]): string[] {
  const out: string[] = []
  for (const f of files) {
    const lines = codeLines(f.src)
    lines.forEach((line, i) => {
      if (!PIN.test(line) || /\bvar bottomPinned = true\b/.test(line)) return
      let k = i - 1
      while (k >= 0 && lines[k] === '') k--
      if (k < 0 || (lines[k] !== ASK && lines[k] !== FRESH)) out.push(`${f.rel}:${i + 1}`)
    })
  }
  return out
}

const files = swiftFiles(app).map((p) => ({ rel: relative(app, p), src: readFileSync(p, 'utf8') }))

describe('a send on the phone pins a conversation to its end only by the one rule', () => {
  it('every pin stands under the rule', () => {
    expect(barePins(files), 'a conversation pinned to its end without asking: put it inside `if SendKeepsPlace.goesToEnd(pinned: bottomPinned) { ... }`, so a send while he reads earlier leaves it where he reads').toEqual([])
  })

  it('the five send paths ask it', () => {
    const asks = files.flatMap((f) => codeLines(f.src).filter((l) => l === ASK).map(() => f.rel)).sort()
    expect(asks).toEqual([
      'Stores/ChatStore.swift', 'Stores/ChatStore.swift', 'Stores/ChatStore.swift', 'Stores/ChatStore.swift',
      'Stores/SessionConversationStore.swift',
    ])
  })

  it('another conversation on screen is the one pin outside the rule, in the chat store alone', () => {
    const fresh = files.flatMap((f) => codeLines(f.src).filter((l) => l === FRESH).map(() => f.rel))
    expect(fresh).toEqual(['Stores/ChatStore.swift'])
  })

  it('every scroll to the end stands where it did: a send scrolls only under the rule', () => {
    // Each `scrollToBottomSignal += 1` with the pin it stands under ('asked': the line after a
    // pin under the rule). A new one is a new way to the end: under the rule if a send takes it.
    const bumps: Record<string, string[]> = {}
    for (const f of files) {
      // The developer's timeline harness scrolls a made-up conversation of its own: no send leaves it.
      if (f.rel === 'Timeline/TimelineHarnessView.swift') continue
      const lines = codeLines(f.src)
      lines.forEach((line, i) => {
        if (!/\bscrollToBottomSignal \+= 1\b/.test(line)) return
        const asked = i >= 2 && PIN.test(lines[i - 1]!) && lines[i - 2] === ASK
        ;(bumps[f.rel] ??= []).push(asked ? 'asked' : line)
      })
    }
    expect(bumps).toEqual({
      'Stores/ChatStore.swift': [
        'if self.isActive { self.scrollToBottomSignal += 1 }', // select: another conversation painted from its cache
        'if isActive && (!initialPaintDone || (changed && wasAtBottom)) { scrollToBottomSignal += 1 }', // loadMessages
        'asked', 'asked', 'asked', 'asked',
        'scrollToBottomSignal += 1', // the streaming follow, behind `guard ... bottomPinned`
        'if isActive && wasAtBottom { scrollToBottomSignal += 1 }',
      ],
      'Stores/SessionConversationStore.swift': [
        'if isActive && (firstPaint || (changed && wasPinned)) { scrollToBottomSignal += 1 }',
        'asked',
        'scrollToBottomSignal += 1', // the streaming follow, behind `guard ... bottomPinned`
        'if isActive && wasPinned { scrollToBottomSignal += 1 }',
        'if isActive && bottomPinned { scrollToBottomSignal += 1 }',
      ],
    })
  })

  it('every timeline tells its store how far the end is, on a scroll, a layout and an apply', () => {
    // A timeline that stops telling leaves the gap unknown, and the band near the end is gone.
    const src = (rel: string) => files.find((f) => f.rel === rel)?.src ?? ''
    const hosts = files.filter((f) => /\bTimelineHost\(/.test(f.src) && f.rel !== 'Timeline/TimelineHarnessView.swift' && f.rel !== 'Timeline/TimelineHost.swift').map((f) => f.rel).sort()
    expect(hosts).toEqual(['Timeline/ChatTimelineBody.swift', 'Timeline/SessionTimelineBody.swift'])
    expect(src('Timeline/ChatTimelineBody.swift')).toContain('noteEndGap: { chat.endGap = $0 },')
    expect(src('Timeline/SessionTimelineBody.swift')).toContain('noteEndGap: { store.endGap = $0 },')
    expect(codeLines(src('Timeline/TimelineHost.swift')).filter((l) => l === 'controller.noteEndGap = noteEndGap')).toHaveLength(2)
    const tells = codeLines(src('Timeline/TimelineCollectionController.swift')).filter((l) => l.includes('noteEndGap(distanceFromBottom())'))
    expect(tells, 'scrollViewDidScroll, viewDidLayoutSubviews and followOrRestore each tell the gap').toHaveLength(3)
    for (const store of ['Stores/ChatStore.swift', 'Stores/SessionConversationStore.swift']) {
      expect(src(store)).toContain('@ObservationIgnored var endGap: CGFloat = SendKeepsPlace.unknownGap')
    }
  })

  it('a view asks for the end only where it did: the keyboard, for a pinned reader', () => {
    // `repinSignal += 1` scrolls to the end and pins from the view, past both stores. A new one
    // on a send path is the same bug by another way.
    const repins = files.flatMap((f) => codeLines(f.src).filter((l) => /\brepinSignal \+= 1\b/.test(l)).map(() => f.rel)).sort()
    expect(repins).toEqual(['Views/Chat/ChatView.swift', 'Views/Sessions/SessionConversationView.swift'])
  })

  it('the only other writers of the pin are the reader\'s scroll and the stores\' own field', () => {
    const writers = files.flatMap((f) => codeLines(f.src).filter((l) => /\bbottomPinned = (?!true\b)/.test(l)).map((l) => `${f.rel}: ${l}`)).sort()
    expect(writers).toEqual([
      'Timeline/ChatTimelineBody.swift: setPinned: { chat.bottomPinned = $0 },',
      'Timeline/SessionTimelineBody.swift: setPinned: { store.bottomPinned = $0 },',
      'Timeline/TimelineHarnessView.swift: setPinned: { store.bottomPinned = $0 },',
    ])
  })

  it('the rule reads the experiment by its id, and off it pins as before', () => {
    const rule = readFileSync(join(app, 'Core/SendKeepsPlace.swift'), 'utf8')
    expect(rule).toContain('static let experimentID = "chat_send_keeps_place"')
    expect(rule).toContain('static func rule(keepsPlace: Bool, pinned: Bool, gap: CGFloat) -> Bool { !keepsPlace || pinned || gap <= nearEnd }')
    expect(rule).toContain('static let nearEnd: CGFloat = 80')
    expect(rule).toContain('static let unknownGap: CGFloat = .greatestFiniteMagnitude')
  })

  it('the scanner sees a bare pin and leaves one under the rule alone', () => {
    const bare = { rel: 'x.swift', src: 'func send() {\n    messages.append(b)\n    bottomPinned = true // re-pin\n}' }
    expect(barePins([bare])).toEqual(['x.swift:3'])
    const asked = { rel: 'x.swift', src: `func send() {\n    ${ASK}\n        bottomPinned = true\n    }\n}` }
    expect(barePins([asked])).toEqual([])
    const field = { rel: 'x.swift', src: '    @ObservationIgnored var bottomPinned = true' }
    expect(barePins([field])).toEqual([])
    // A rule named only in a comment asks nothing.
    const commented = { rel: 'x.swift', src: `func send() {\n    /* ${ASK} */\n    bottomPinned = true\n}` }
    expect(barePins([commented])).toEqual(['x.swift:3'])
  })
})
