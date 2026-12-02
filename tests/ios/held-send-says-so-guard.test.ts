/**
 * Every phone send the server can keep for a Mac that is away says so where it was sent, and
 * goes once.
 *
 * 2026-11-25, Evan's ask (relayed by the Walnut VP): with the Mac away, an Action Button send to
 * the CEO failed and was lost. Since then the companion keeps such a send (`{ queued: true }` on
 * a session send, `delivery.held` on a letter reply or answer) and delivers it when the Mac is
 * back. The phone must show "received, delivered when the Mac is back", not a plain "Sent". On
 * 2026-12-02 two senders still dropped that answer: the Action Button's Live Activity said "Sent
 * to your CEO", and a Needs you answer said "Answered" (or "Sent to its session").
 *
 * The holdable sends are read from the source: every API method that answers a
 * `SessionSendReceipt` or a `LetterActionResult`. This fails when:
 *  - a caller outside the API layer throws that answer away (`_ =`, or a bare statement), so a
 *    new sender cannot ship without reading whether it was held;
 *  - a caller of a session send passes no `messageId:` (a retry after a lost answer would be a
 *    second message, the send-once rule);
 *  - the Talk Live Activity's sent card stops saying it was held.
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

const files = swiftFiles(app).map((p) => ({ rel: relative(app, p), src: code(readFileSync(p, 'utf8')) }))
/** The API layer builds the sends; the demo server answers them. Neither is a sender. */
const isSender = (rel: string) => !rel.startsWith('API/') && !rel.startsWith('Demo/')

/** Every API method that answers a send the server may hold, by the type it answers. */
export function holdableSends(): { session: string[]; letter: string[] } {
  const session = new Set<string>()
  const letter = new Set<string>()
  for (const f of files.filter((x) => x.rel.startsWith('API/'))) {
    for (const m of f.src.matchAll(/func\s+(\w+)\s*\(((?:(?!\bfunc\b)[^{])*?)\)\s*(?:async\s*)?(?:throws\s*)?->\s*(SessionSendReceipt|LetterActionResult)\b/g)) {
      ;(m[3] === 'SessionSendReceipt' ? session : letter).add(m[1])
    }
  }
  return { session: [...session].sort(), letter: [...letter].sort() }
}

interface Call { file: string; line: number; name: string; text: string; args: string; after: string }

/** Each call of `names` in a sender: its line, and its argument list (up to its closing paren). */
function callsOf(names: string[]): Call[] {
  const out: Call[] = []
  const re = new RegExp(`(?<![\\w])(?<!func\\s)(${names.join('|')})\\(`, 'g')
  for (const f of files.filter((x) => isSender(x.rel))) {
    for (const m of f.src.matchAll(re)) {
      const at = m.index ?? 0
      const lineStart = f.src.lastIndexOf('\n', at) + 1
      const lineEnd = f.src.indexOf('\n', at)
      let depth = 0
      let end = at + m[0].length - 1
      for (; end < f.src.length; end++) {
        if (f.src[end] === '(') depth++
        else if (f.src[end] === ')' && --depth === 0) break
      }
      // The API's own labels: a view's private helper of the same name (`answerLetter(item, o)`) is not it.
      if (!/^\s*(id|sessionId)\s*:/.test(f.src.slice(at + m[0].length, end))) continue
      out.push({
        file: f.rel,
        line: f.src.slice(0, at).split('\n').length,
        name: m[1],
        text: f.src.slice(lineStart, lineEnd < 0 ? undefined : lineEnd).trim(),
        args: f.src.slice(at + m[0].length, end),
        after: f.src.slice(end + 1, end + 40),
      })
    }
  }
  return out
}

/** The answer is read: bound, returned, or a field of it read right after the call. */
export function readsAnswer(c: Pick<Call, 'text' | 'name'>, after = ''): boolean {
  if (/(^|[^\w])_\s*=/.test(c.text)) return false
  if (/^(let|var|return)\b/.test(c.text) || /^[\w.[\]"]+\s*=[^=]/.test(c.text)) return true
  return /^\s*\.(queued|delivery)\b/.test(after)
}

describe('a send the server keeps for an away Mac says so where it was sent', () => {
  const holdable = holdableSends()
  const sessionCalls = callsOf(holdable.session)
  const letterCalls = callsOf(holdable.letter)

  it('the holdable sends are found in the API layer', () => {
    // A rename that hides them would make every check below pass on nothing.
    expect(holdable.session).toEqual(expect.arrayContaining(['sendSessionMessage', 'sendThreadFollowUp', 'sendSavedSessionMessage']))
    expect(holdable.letter).toEqual(expect.arrayContaining(['replyToLetter', 'answerLetter']))
    expect(sessionCalls.length).toBeGreaterThan(0)
    expect(letterCalls.length).toBeGreaterThan(0)
  })

  it('no sender throws the answer away', () => {
    const dropped = [...sessionCalls, ...letterCalls].filter((c) => !readsAnswer(c, c.after))
    expect(dropped.map((c) => `${c.file}:${c.line} ${c.text}`)).toEqual([])
  })

  it('every session send names its message id, so a retry is the same send', () => {
    const unnamed = sessionCalls.filter((c) => !/\bmessageId\s*:/.test(c.args))
    expect(unnamed.map((c) => `${c.file}:${c.line} ${c.text}`)).toEqual([])
  })

  it("the Action Button's Live Activity says a held send waits for the Mac", () => {
    const attrs = files.find((f) => f.rel === 'TalkShared/TalkActivityAttributes.swift')!.src
    expect(attrs).toMatch(/var held: Bool\?/)
    // Its title and its line read the field.
    const title = attrs.slice(attrs.indexOf('var title: String'), attrs.indexOf('var needsAttention'))
    expect(title).toMatch(/held == true/)
    const subtitle = attrs.slice(attrs.indexOf('var subtitle: String'), attrs.indexOf('var symbol: String'))
    expect(subtitle).toMatch(/held == true[^\n]*heldLine/)
    const session = files.find((f) => f.rel === 'Talk/TalkSession.swift')!.src
    expect(session).toMatch(/state\(\.sent, words: text\)[\s\S]{0,120}\.held = true/)
  })

  it('reads an answer the ways the senders do', () => {
    expect(readsAnswer({ name: 'x', text: 'let r = try await api.sendSessionMessage(id: a)' })).toBe(true)
    expect(readsAnswer({ name: 'x', text: 'receipt = try await api.sendSessionMessage(' })).toBe(true)
    expect(readsAnswer({ name: 'x', text: 'return try await sendSessionMessage(id: a)' })).toBe(true)
    expect(readsAnswer({ name: 'x', text: 'try await sendSessionMessage(id: a)' }, '.queued')).toBe(true)
    expect(readsAnswer({ name: 'x', text: '_ = try await api.sendSessionMessage(id: a)' })).toBe(false)
    expect(readsAnswer({ name: 'x', text: 'try await api.sendSessionMessage(id: a)' }, '\n')).toBe(false)
  })
})
