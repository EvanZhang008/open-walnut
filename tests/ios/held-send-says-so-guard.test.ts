/**
 * Every phone send the server can keep for a Mac that is away says so where it was sent, and
 * goes once.
 *
 * 2026-11-25, Evan's ask (relayed by the Walnut VP): with the Mac away, an Action Button send to
 * the CEO failed and was lost. Since then the companion keeps such a send (`{ queued: true }` on
 * a session send, `delivery.held` on a letter reply or answer) and delivers it when the Mac is
 * back. The phone must show "received, delivered when the Mac is back", not a plain "Sent". On
 * 2026-12-02 senders still dropped that answer: the Action Button's Live Activity said "Sent to
 * your CEO", a Resend from its list said "Sent to your CEO chat", and a Needs you answer said
 * "Answered" (or "Sent to its session"); and a thread's Follow up minted a new message id on
 * every try, so a retry after a lost answer was a second message.
 *
 * The holdable sends are read from the source: every function that answers a
 * `SessionSendReceipt` or a `LetterActionResult` (also as an optional or a `Result`), in the API
 * layer and in the stores and views that wrap it. Each call is matched by its name and its first
 * argument label, as its declaration has them. This fails when:
 *  - a caller throws that answer away (`_ =`, a bare statement, or only compares it with nil),
 *    so a new sender cannot ship without reading whether it was held;
 *  - a session send passes no message id, `nil`, or one minted on the spot (a retry after a lost
 *    answer would be a second message, the send-once rule); a letter reply passes no client id;
 *  - a holdable API is declared but no call of it is checked (a label the matcher misses);
 *  - the Talk Live Activity's sent card, or its Resend notice, stops saying it was held.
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

/** Source without its comments, so a word in a comment never counts as code. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')

interface Source { rel: string; src: string }
const appFiles: Source[] = swiftFiles(app).map((p) => ({ rel: relative(app, p), src: code(readFileSync(p, 'utf8')) }))
/** The API layer builds the sends; the demo server answers them. Neither is a sender. */
const isSender = (rel: string) => !rel.startsWith('API/') && !rel.startsWith('Demo/')

export interface Holdable { name: string; label: string; kind: 'session' | 'letter'; api: boolean; takesId: boolean }

/** The first argument's label a call of these parameters is written with (`_` for none). */
function firstLabel(params: string): string {
  const first = params.split(',')[0]?.trim() ?? ''
  if (!first) return ''
  const names = first.split(':')[0].trim().split(/\s+/)
  return names[0]
}

/** Every function that answers a send the server may hold, by the type it answers. */
export function holdableSends(files: Source[] = appFiles): Holdable[] {
  const out = new Map<string, Holdable>()
  for (const f of files.filter((x) => !x.rel.startsWith('Demo/'))) {
    const re = /func\s+(\w+)\s*\(((?:(?!\bfunc\b)[^{])*?)\)\s*(?:async\s*)?(?:throws\s*)?->\s*(?:Result<\s*)?(SessionSendReceipt|LetterActionResult)\b/g
    for (const m of f.src.matchAll(re)) {
      const h: Holdable = {
        name: m[1], label: firstLabel(m[2]), kind: m[3] === 'SessionSendReceipt' ? 'session' : 'letter',
        api: f.rel.startsWith('API/'), takesId: /\b(messageId|clientId)\s*:/.test(m[2]),
      }
      const key = `${h.name}(${h.label}:`
      const had = out.get(key)
      // Overloads of one name and label: the id rule holds if any of them takes an id.
      out.set(key, had ? { ...had, api: had.api || h.api, takesId: had.takesId || h.takesId } : h)
    }
  }
  return [...out.values()].sort((a, b) => `${a.name}${a.label}`.localeCompare(`${b.name}${b.label}`))
}

export interface Call {
  file: string; line: number; name: string; holdable: Holdable; before: string; args: string; after: string; body: string
  /** The `@State` properties of its file (a view's memory, gone when the page goes). */
  state?: string[]
}

/** Where the function that starts at `fn` ends: its closing brace (or the end of the source). */
function funcEnd(src: string, fn: number): number {
  // Past its parameters first: one may have a closure for a default (`= { _ in }`).
  let i = src.indexOf('(', fn)
  for (let depth = 0; i >= 0 && i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) break
  }
  i = src.indexOf('{', Math.max(i, fn))
  if (i < 0) return src.length
  for (let depth = 0; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return i
  }
  return src.length
}

/** Each call of a holdable send in a sender: what comes before it on its line, its arguments,
 * what follows its closing paren up to the end of its function (where the answer must be used),
 * and the function it is in up to the call. */
export function callsOf(holdable: Holdable[], files: Source[] = appFiles): Call[] {
  const out: Call[] = []
  const names = [...new Set(holdable.map((h) => h.name))]
  if (!names.length) return out
  const re = new RegExp(`(?<![\\w])(?<!func\\s)(${names.join('|')})\\(`, 'g')
  for (const f of files.filter((x) => isSender(x.rel))) {
    const state = [...f.src.matchAll(/@State\s+(?:private\s+)?var\s+(\w+)/g)].map((x) => x[1])
    for (const m of f.src.matchAll(re)) {
      const at = m.index ?? 0
      let depth = 0
      let end = at + m[0].length - 1
      for (; end < f.src.length; end++) {
        if (f.src[end] === '(') depth++
        else if (f.src[end] === ')' && --depth === 0) break
      }
      const args = f.src.slice(at + m[0].length, end)
      const label = /^\s*(\w+)\s*:/.exec(args)?.[1] ?? (args.trim() ? '_' : '')
      // The declaration's own label: a view's helper of the same name (`answerLetter(item, o)`) is not it.
      const h = holdable.find((x) => x.name === m[1] && x.label === label)
      if (!h) continue
      const lineStart = f.src.lastIndexOf('\n', at) + 1
      const fn = Math.max(0, f.src.lastIndexOf('func ', at))
      out.push({
        file: f.rel, line: f.src.slice(0, at).split('\n').length, name: m[1], holdable: h,
        before: f.src.slice(lineStart, at), args, after: f.src.slice(end + 1, Math.max(end + 1, funcEnd(f.src, fn))),
        body: f.src.slice(fn, at), state,
      })
    }
  }
  return out
}

/** The answer is read: bound to a name used after it, returned, switched on, or a field of it
 * read right after the call; never thrown away or only compared with nil. */
export function readsAnswer(c: Pick<Call, 'before' | 'after'> & { body?: string }): boolean {
  const before = c.before.trim()
  // The whole body of a function that answers it (Swift's implicit return): `{ await attempt(...) }`.
  if (c.body !== undefined && /->[^{}]*\{\s*(?:try\??\s+)?(?:await\s+)?(?:[\w.]+\.)?$/.test(c.body) && /^\s*\}?\s*$/.test(c.after)) return true
  if (/(^|[^\w])_\s*=/.test(before)) return false
  // `(try? await send(...)) != nil`: whether it went, never whether it was held.
  if (/^\s*\)*\s*[!=]=\s*nil\b/.test(c.after)) return false
  if (/^\s*\.(queued|delivery)\b/.test(c.after)) return true
  if (/^(return|switch)\b/.test(before)) return true
  const bound = /(?:\b(?:let|var)\s+(\w+)\b[^=]*|^([\w.]+))\s*=(?!=)/.exec(before)
  const name = bound?.[1] ?? bound?.[2]?.split('.').pop()
  if (!name) return false
  return new RegExp(`\\b${name}\\b`).test(c.after)
}

const MINT = /^(SendRetryPolicy\.newMessageId\(\)|UUID\(\)\.uuidString)$/

/** The id this send carries is the same on a retry: named, not nil, not minted on the spot, and
 * not kept only in a view's `@State` (gone when the page goes, so a retry after it is a new id). */
export function idProblem(c: Pick<Call, 'args' | 'body' | 'holdable'> & { state?: string[] }): string | null {
  if (!c.holdable.takesId) return null
  const field = c.holdable.kind === 'session' ? 'messageId' : 'clientId'
  const passed = new RegExp(`\\b${field}\\s*:\\s*([^,)\\n]+)`).exec(c.args)?.[1]?.trim()
  if (!passed) return `no ${field}`
  if (passed === 'nil') return `${field}: nil`
  if (MINT.test(passed)) return `${field} minted in the call`
  if (!/^\w+$/.test(passed)) return null
  // What the sending function sets the id to before the call (its last assignment).
  const sets = [...c.body.matchAll(new RegExp(`(?:\\b(?:let|var)\\s+)?\\b${passed}\\b(?:\\s*:\\s*[\\w?]+)?\\s*=(?!=)\\s*([^\\n]+)`, 'g'))]
  const rhs = sets.at(-1)?.[1]?.trim()
  if (!rhs) return null
  if (MINT.test(rhs)) return `${field} minted fresh in the sending function`
  const kept = /^([\w.]+)[^?]*\?\?\s*(SendRetryPolicy\.newMessageId\(\)|UUID\(\)\.uuidString)$/.exec(rhs)?.[1]
  if (kept && (c.state ?? []).includes(kept.split('.')[0])) return `${field} kept only in the view's @State (${kept.split('.')[0]})`
  return null
}

describe('a send the server keeps for an away Mac says so where it was sent', () => {
  const holdable = holdableSends()
  const calls = callsOf(holdable)

  it('the holdable sends are found, and every one in the API layer has a checked call', () => {
    // A rename that hides them would make every check below pass on nothing.
    const names = holdable.map((h) => h.name)
    expect(names).toEqual(expect.arrayContaining(['sendSessionMessage', 'sendThreadFollowUp', 'sendSavedSessionMessage', 'replyToLetter', 'answerLetter']))
    // The wrappers outside the API layer are holdable sends too: their callers read the answer.
    expect(names).toEqual(expect.arrayContaining(['sendToSession', 'deliver']))
    const checked = new Set(calls.map((c) => c.name))
    const unchecked = [...new Set(holdable.filter((h) => h.api && !checked.has(h.name)).map((h) => h.name))]
    // replyToLetter(id:text:) is the old reply with no client id, kept for the tests' demo calls only.
    expect(unchecked.filter((n) => n !== 'replyToLetter')).toEqual([])
  })

  it('no sender throws the answer away', () => {
    const dropped = calls.filter((c) => !readsAnswer(c))
    expect(dropped.map((c) => `${c.file}:${c.line} ${c.before.trim()}${c.name}(`)).toEqual([])
  })

  it('every session send and letter reply names an id that stays the same on a retry', () => {
    const bad = calls.map((c) => [c, idProblem(c)] as const).filter(([, p]) => p)
    expect(bad.map(([c, p]) => `${c.file}:${c.line} ${c.name}: ${p}`)).toEqual([])
  })

  it("the Action Button's Live Activity and its list's Resend say a held send waits for the Mac", () => {
    const attrs = appFiles.find((f) => f.rel === 'TalkShared/TalkActivityAttributes.swift')!.src
    expect(attrs).toMatch(/var held: Bool\?/)
    // Its title and its line read the field.
    const title = attrs.slice(attrs.indexOf('var title: String'), attrs.indexOf('var needsAttention'))
    expect(title).toMatch(/held == true/)
    const subtitle = attrs.slice(attrs.indexOf('var subtitle: String'), attrs.indexOf('var symbol: String'))
    expect(subtitle).toMatch(/held == true[^\n]*heldLine/)
    const session = appFiles.find((f) => f.rel === 'Talk/TalkSession.swift')!.src
    expect(session).toMatch(/state\(\.sent, words: text\)[\s\S]{0,120}\.held = true/)
    // A Resend keeps where the words went (`deliver` answers the delivery, never a bare Bool).
    expect(session).toMatch(/private func deliver\([^)]*\)\s*async\s*->\s*TalkDelivery\?/)
    expect(session).toMatch(/lastResentHeld = delivery == \.held/)
    const list = appFiles.find((f) => f.rel === 'Talk/TalkSetupView.swift')!.src
    expect(list).toMatch(/lastResentHeld[\s\S]{0,200}heldLine/)
  })

  it('reads an answer the ways the senders do', () => {
    const r = (before: string, after = '\n') => readsAnswer({ before, after })
    expect(r('let r = try await api.', ')\n        use(r)')).toBe(true)
    expect(r('        receipt = try await api.', '\n        if receipt.queued {')).toBe(true)
    expect(r('return try await ')).toBe(true)
    expect(r('if let result = await replies.', ' {\n adopt(result)')).toBe(true)
    expect(r('guard let result = try? await api.', ' else { return }\n held(result)')).toBe(true)
    expect(r('try await ', '.queued')).toBe(true)
    expect(r('_ = try await api.')).toBe(false)
    expect(r('try await api.')).toBe(false)
    expect(r('let ok = (try? await api.', ') != nil\n if ok {')).toBe(false)
    expect(r('let unused = try await api.', '\n return true')).toBe(false)
    expect(readsAnswer({ before: '        await ', after: '\n    }', body: 'func deliver(letterId: String) async -> LetterActionResult? {\n        await ' })).toBe(true)
    expect(readsAnswer({ before: '        await ', after: '\n    }', body: 'func deliver(letterId: String) async {\n        log()\n        await ' })).toBe(false)
  })

  it('finds a new sender that drops the answer or mints its id per try (a planted one)', () => {
    const planted: Source[] = [
      { rel: 'API/X.swift', src: 'func sendSessionMessage(id: String, text: String, messageId: String?) async throws -> SessionSendReceipt {}\nfunc postNote(taskId: String) async throws -> SessionSendReceipt {}' },
      { rel: 'Views/Y.swift', src: [
        'func a() async { _ = try? await api.sendSessionMessage(id: s, text: t, messageId: m) }',
        'func b() async { let id = SendRetryPolicy.newMessageId()\n let r = try await api.sendSessionMessage(id: s, text: t, messageId: id)\n show(r.queued) }',
        'func c() async { let r = try await api.sendSessionMessage(id: s, text: t, messageId: nil)\n show(r) }',
        'func d() async { let r = try await api.postNote(taskId: t)\n show(r) }',
        'func e() async { try await api.postNote(taskId: t) }',
        'func g() async { let receipt = try await api.sendSessionMessage(id: s, text: t, messageId: m) }',
        'func h() { print(receipt) }',
        'struct V: View {',
        '  @State private var ids: [String: String] = [:]',
        '  func i() async { let bubble = UUID().uuidString',
        '    let id = ids[k] ?? SendRetryPolicy.newMessageId()',
        '    let r = try await api.sendSessionMessage(id: s, text: t, messageId: id)',
        '    show(r.queued, bubble) }',
        '}',
      ].join('\n') },
    ]
    const h = holdableSends(planted)
    expect(h.map((x) => `${x.name}(${x.label}:`)).toEqual(['postNote(taskId:', 'sendSessionMessage(id:'])
    const c = callsOf(h, planted)
    expect(c).toHaveLength(7)
    // a, e, and g (its answer is named in another function only).
    expect(c.filter((x) => !readsAnswer(x)).map((x) => x.line)).toEqual([1, 9, 10])
    // b mints per try, c sends nil, i keeps its id in @State; i's own bubble id is not the send's.
    expect(c.map((x) => idProblem(x)).filter(Boolean)).toEqual([
      'messageId minted fresh in the sending function', 'messageId: nil', "messageId kept only in the view's @State (ids)",
    ])
  })
})
