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
 * (`bottomPinned = true`) stands inside `if SendKeepsPlace.goesToEnd(pinned: bottomPinned) {`, so
 * a new send path that pins without asking fails here. The one other writer is the reader's own
 * scroll (`setPinned` from the timeline's geometry), listed below.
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

const PIN = /\bbottomPinned = true\b/
const ASK = 'if SendKeepsPlace.goesToEnd(pinned: bottomPinned) {'

/** Every pin of a conversation to its end outside the rule, as `file:line`; the property's own default left out. */
function barePins(files: { rel: string; src: string }[]): string[] {
  const out: string[] = []
  for (const f of files) {
    const lines = f.src.split('\n').map(codeOf)
    lines.forEach((line, i) => {
      if (!PIN.test(line) || /\bvar bottomPinned = true\b/.test(line)) return
      let k = i - 1
      while (k >= 0 && lines[k] === '') k--
      if (k < 0 || lines[k] !== ASK) out.push(`${f.rel}:${i + 1}`)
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
    const asks = files.flatMap((f) => f.src.split('\n').filter((l) => codeOf(l) === ASK).map(() => f.rel)).sort()
    expect(asks).toEqual([
      'Stores/ChatStore.swift', 'Stores/ChatStore.swift', 'Stores/ChatStore.swift', 'Stores/ChatStore.swift',
      'Stores/SessionConversationStore.swift',
    ])
  })

  it('the only other writers of the pin are the reader\'s scroll and the stores\' own field', () => {
    const writers = files.flatMap((f) => f.src.split('\n').map(codeOf).filter((l) => /\bbottomPinned = (?!true\b)/.test(l)).map((l) => `${f.rel}: ${l}`)).sort()
    expect(writers).toEqual([
      'Timeline/ChatTimelineBody.swift: setPinned: { chat.bottomPinned = $0 },',
      'Timeline/SessionTimelineBody.swift: setPinned: { store.bottomPinned = $0 },',
      'Timeline/TimelineHarnessView.swift: setPinned: { store.bottomPinned = $0 },',
    ])
  })

  it('the rule reads the experiment by its id, and off it pins as before', () => {
    const rule = readFileSync(join(app, 'Core/SendKeepsPlace.swift'), 'utf8')
    expect(rule).toContain('static let experimentID = "chat_send_keeps_place"')
    expect(rule).toContain('static func rule(keepsPlace: Bool, pinned: Bool) -> Bool { !keepsPlace || pinned }')
  })

  it('the scanner sees a bare pin and leaves one under the rule alone', () => {
    const bare = { rel: 'x.swift', src: 'func send() {\n    messages.append(b)\n    bottomPinned = true // re-pin\n}' }
    expect(barePins([bare])).toEqual(['x.swift:3'])
    const asked = { rel: 'x.swift', src: `func send() {\n    ${ASK}\n        bottomPinned = true\n    }\n}` }
    expect(barePins([asked])).toEqual([])
    const field = { rel: 'x.swift', src: '    @ObservationIgnored var bottomPinned = true' }
    expect(barePins([field])).toEqual([])
  })
})
