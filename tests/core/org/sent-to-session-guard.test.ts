/**
 * Guard: his message filed BEFORE its send reaches a node session carries that session
 * (ThreadMessage.sid) once it is sent, whatever door sent it. The session's read mark
 * (reply-turn-read.ts noteRead) counts only messages naming the session, and without the mark every
 * turn's start is unknown: reply-part.ts owedBefore then files a full answer under no earlier message
 * still owed one (QA r28 (c), 2026-12-13: his replies from the lead's Threads carried no session, and a
 * question merged in never got the next full answer). Doors:
 *  - a send to a session that names a thread (prepareHintedSend with threadId) names the filed
 *    message's key too (threadKey), so the capture finds it filed and stamps it
 *    (thread-capture.ts noteSentToSession on a duplicate), or it files a new message itself, with sid;
 *  - a door that claims his replies for a row (updateReplyDeliveries to 'claimed') stamps every one it
 *    sent (a burst goes in one row, whose key names only the first).
 * A new door that sends a filed message without one of these fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { sentToSession, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const SRC = path.resolve(__dirname, '../../../src')
function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}
const ALL = files(SRC).map((p) => ({ rel: path.relative(SRC, p), text: fs.readFileSync(p, 'utf8') }))

/** The argument text of each call of `name(` in `text`, to its closing parenthesis. */
function calls(text: string, name: string): string[] {
  const out: string[] = []
  let i = text.indexOf(`${name}(`)
  while (i >= 0) {
    let depth = 0
    let j = i + name.length
    for (; j < text.length; j++) {
      const c = text[j]
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) break
    }
    out.push(text.slice(i, j + 1))
    i = text.indexOf(`${name}(`, j)
  }
  return out
}

// A send naming a thread without the filed message's key: the capture files the message then, with its sid.
const FILES_FRESH: Record<string, string> = {
  'web/routes/session-chat.ts': 'a Follow up typed in the chat: no message is filed before the send, the capture files it with sid',
}

describe('his message filed before its send carries the session it went to', () => {
  it('stamps only the named messages with no session, replace overrides, and keeps the file when nothing changes', () => {
    const file = { version: 1, threads: [{ id: 'th-a', messages: [{ id: 'tm-1', at: 't1' }, { id: 'tm-2', at: 't2', sid: 'old' }, { id: 'tm-3', at: 't3' }] }] } as unknown as ThreadsFile
    const out = sentToSession(file, new Set(['tm-1', 'tm-2']), 'sess')
    expect(out.threads[0]!.messages.map((m) => m.sid)).toEqual(['sess', 'old', undefined])
    expect(sentToSession(file, new Set(['tm-1', 'tm-2']), 'sess', true).threads[0]!.messages.map((m) => m.sid)).toEqual(['sess', 'sess', undefined])
    expect(sentToSession(out, new Set(['tm-1']), 'sess')).toBe(out)
    expect(sentToSession(file, new Set(['tm-9']), 'sess')).toBe(file)
  })

  it('every send naming a thread names the filed message\'s key too, or files the message itself', () => {
    const bad: string[] = []
    for (const f of ALL) {
      if (f.rel === 'core/hints/hint-send.ts') continue
      for (const c of calls(f.text, 'prepareHintedSend')) if (/\{\s*threadId\b|,\s*threadId\s*:/.test(c) && !/\bthreadKey\b/.test(c) && !FILES_FRESH[f.rel]) bad.push(f.rel)
    }
    expect(bad, 'a send naming a thread must pass threadKey so the capture stamps the filed message (or be listed in FILES_FRESH with why)').toEqual([])
    for (const rel of Object.keys(FILES_FRESH)) expect(ALL.some((f) => f.rel === rel), `${rel} still exists`).toBe(true)
  })

  it('the capture stamps a send it finds filed', () => {
    const cap = ALL.find((f) => f.rel === 'core/org/thread-capture.ts')!.text
    expect(cap).toMatch(/planned\.duplicate[^\n]*noteSentToSession\(/)
  })

  it('every door that claims his replies for a row stamps each one it sent', () => {
    const claimers = ALL.filter((f) => calls(f.text, 'updateReplyDeliveries').some((c) => /state:\s*'claimed'/.test(c)))
    expect(claimers.map((f) => f.rel)).toContain('core/org/thread-reply.ts')
    for (const f of claimers) expect(f.text, `${f.rel} claims replies for a row: it must call noteSentToSession for each it sent`).toMatch(/noteSentToSession\(/)
  })
})
