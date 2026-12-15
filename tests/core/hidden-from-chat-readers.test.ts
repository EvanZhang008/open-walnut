/**
 * A note Walnut writes for the model alone (lib/hidden-from-chat.ts: the turn-end reply-language
 * rewrite's Stop hook reason) is in no chat: not the web chat or the Mac app (the server's parse,
 * core/history-parse.ts), not the phone (the projection built from that parse, and a replica's JSONL
 * reader, core/sessions/transcript-from-jsonl.ts through cliAddedOf). 2026-11-30, Walnut VP for the
 * user: "不在他的聊天里留任何一行". 2026-12-05, the user: an experiment he turns on (chat_hidden_parts)
 * shows every hidden thing, this note too: the parse keeps it as a raw field (`asides`) that only
 * the raw read serves, so every default read, and the phone, still hold no line of it.
 *
 * Class guard: every source file that reads the CLI's injected-line flags (`isMeta`) is listed here
 * as a chat reader that drops the mark, or as no chat reader with why; a new one fails until it is.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { cliAddedOf } from '../../src/lib/walnut-added.js'
import { transcriptFromJsonl } from '../../src/core/sessions/transcript-from-jsonl.js'
import { HIDDEN_FROM_CHAT_MARK, readbackHoldKind } from '../../src/lib/hidden-from-chat.js'
import { withWholeAssistantRawText, withoutAssistantRawText } from '../../src/lib/raw-reply.js'
import { replyLanguageStopReason } from '../../src/core/sessions/reply-language-stop.js'
import { HELD_NOTE, QUIET_NOTE } from '../../src/providers/readback-guard-hook.js'
import { QUIET_TURN_LINE } from '../../src/lib/readback-interim.js'

const ROOT = path.resolve(__dirname, '../..')

/** A Stop hook's reason as Claude Code writes it into the transcript (an injected user line). */
const feedback = (reason: string, uuid: string, parentUuid: string) => JSON.stringify({
  type: 'user', isMeta: true, uuid, parentUuid, timestamp: '2026-11-30T10:00:02.000Z',
  message: { role: 'user', content: `Stop hook feedback:\n${reason}` },
})

function transcript(reason: string): string {
  return [
    JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-11-30T10:00:00.000Z', message: { role: 'user', content: 'How did the deploy go?' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-11-30T10:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'It went out at ten and the check passed.' }] } }),
    feedback(reason, 'f1', 'a1'),
    JSON.stringify({ type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: '2026-11-30T10:00:03.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Rewritten reply.' }] } }),
  ].join('\n')
}

describe('a note for the model alone is in no chat', () => {
  it('the server\'s parse (web chat, Mac app, the phone\'s projection) leaves the line out', () => {
    const rows = parseSessionMessages(transcript(replyLanguageStopReason('Talk to the user in Chinese.')))
    // What every reader but the raw read gets (lib/raw-reply.ts, the history route's filter).
    const read = withoutAssistantRawText(rows)
    expect(JSON.stringify(read)).not.toContain(HIDDEN_FROM_CHAT_MARK)
    expect(JSON.stringify(read)).not.toContain('Stop hook feedback')
    // The parse keeps the note in one place only, a raw field beside the row it stands before
    // (2026-12-05, the user: an experiment he turns on shows every hidden thing): no field a chat
    // draws holds it, and only the raw read serves that one.
    for (const row of rows) {
      const { asides, ...drawn } = row
      void asides
      expect(JSON.stringify(drawn)).not.toContain(HIDDEN_FROM_CHAT_MARK)
    }
    expect(rows.at(-1)!.asides).toEqual([{ who: 'walnut', kind: 'note', text: expect.stringContaining(HIDDEN_FROM_CHAT_MARK) }])
    expect(withWholeAssistantRawText(rows, { asides: true }).at(-1)!.asides).toHaveLength(1)
    expect(withWholeAssistantRawText(rows).at(-1)!.asides).toBeUndefined()
    // The reply the note sent back is no row: its words ride the rewrite's developer fold.
    expect(rows.map((r) => r.role)).toEqual(['user', 'assistant'])
  })

  // 2026-12-02, CEO for the user: he sees no line of a reply sent back for its language.
  it('the reply a reply-language note sent back is no reply in any chat; another hook\'s hold keeps it', () => {
    const held = 'It went out at ten and the check passed.'
    // 2026-12-14: the readback check's hold is the same class (a cause or a number with nothing read, a write not read back).
    const reasons = [replyLanguageStopReason('Talk to the user in Chinese.', false), replyLanguageStopReason('Talk to the user in Chinese.', true),
      `${HELD_NOTE}Walnut readback: your reply gives a cause ("because the server is down"), and nothing was read at the source.`]
    for (const reason of reasons) {
      const rows = parseSessionMessages(transcript(reason))
      const rewrite = rows.at(-1)!
      expect(rewrite.text).toBe('Rewritten reply.')
      expect(rewrite.sentBack).toBe(held)
      expect(rewrite.hidden).toContain(held)
      expect(rows.some((r) => r.text?.includes(held))).toBe(false)
      const phone = transcriptFromJsonl('s1', transcript(reason)) as { messages: Array<{ text: string }> }
      expect(phone.messages.map((m) => m.text)).toContain('Rewritten reply.')
      expect(phone.messages.some((m) => m.text.includes(held))).toBe(false)
    }
    // Review 2026-12-02: no rewrite before the next message (stopped, an error): the reply stays shown,
    // and the next reply is no rewrite of it.
    const lines = transcript(replyLanguageStopReason('Talk to the user in Chinese.')).split('\n').slice(0, 3)
    lines.push(JSON.stringify({ type: 'user', uuid: 'u2', parentUuid: 'f1', timestamp: '2026-11-30T10:01:00.000Z', message: { role: 'user', content: 'Second question' } }))
    lines.push(JSON.stringify({ type: 'assistant', uuid: 'a3', parentUuid: 'u2', timestamp: '2026-11-30T10:01:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Second answer' }] } }))
    const stopped = parseSessionMessages(lines.join('\n'))
    expect(stopped.map((r) => r.text)).toEqual(['How did the deploy go?', held, 'Second question', 'Second answer'])
    expect(stopped.every((r) => !r.sentBack)).toBe(true)
    // A replica's reader keeps it the same way, in its place (review 2026-12-14: it was dropped for good).
    const stoppedPhone = transcriptFromJsonl('s1', lines.join('\n')) as { messages: Array<{ text: string }> }
    expect(stoppedPhone.messages.map((m) => m.text)).toEqual(['How did the deploy go?', held, 'Second question', 'Second answer'])
    // The phone of a replica drops only the held message's rows, never a reply before it.
    const two = transcript(replyLanguageStopReason('Talk to the user in Chinese.')).split('\n')
    two.splice(1, 0, JSON.stringify({ type: 'assistant', uuid: 'a0', parentUuid: 'u1', timestamp: '2026-11-30T10:00:00.500Z', message: { id: 'msg_a0', role: 'assistant', content: [{ type: 'text', text: 'An earlier answer.' }] } }))
    const replica = transcriptFromJsonl('s1', two.join('\n')) as { messages: Array<{ text: string }> }
    expect(replica.messages.map((m) => m.text)).toContain('An earlier answer.')
    expect(replica.messages.some((m) => m.text.includes(held))).toBe(false)
    const other = parseSessionMessages(transcript('Walnut: before this turn ends, you hold a request that waits for your reply.'))
    expect(other.some((r) => r.role === 'assistant' && r.text === held)).toBe(true)
    expect(other.every((r) => !r.sentBack)).toBe(true)
  })

  it('another Stop hook reason, without the mark, still shows as before', () => {
    const rows = parseSessionMessages(transcript('Walnut: before this turn ends, you hold a request that waits for your reply.'))
    expect(rows.some((r) => r.role === 'user' && r.injected && /Stop hook feedback/.test(r.text ?? ''))).toBe(true)
  })

  it('a compaction summary or a skill that quotes the mark is still drawn', () => {
    const summary = JSON.stringify({ type: 'user', isMeta: true, isCompactSummary: true, uuid: 'c1', parentUuid: null, timestamp: '2026-11-30T09:00:00.000Z',
      message: { role: 'user', content: `This session is being continued. Earlier we added ${HIDDEN_FROM_CHAT_MARK} to the stop note.` } })
    const rows = parseSessionMessages(summary)
    expect(JSON.stringify(rows)).toContain('This session is being continued')
    expect(cliAddedOf(`Base directory for this skill: /x\nThe mark ${HIDDEN_FROM_CHAT_MARK} is hidden.`)).not.toBeNull()
  })

  // 2026-12-15: one more update before the looking is done is held with a shorter note, and the turn may then end
  // on the quiet line alone: the held reply stays out of every chat, as after a rewrite.
  it('a reply held as one more update before the looking is done stays out when the turn ends on the quiet line', () => {
    const held = 'It went out at ten and the check passed.'
    const reason = `${QUIET_NOTE}Walnut readback: one more update before the looking is done ("still checking the deploy"), after 1 in a row in turns the person did not start.`
    const lines = transcript(reason).split('\n')
    lines[3] = JSON.stringify({ type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: '2026-11-30T10:00:03.000Z', message: { role: 'assistant', content: [{ type: 'text', text: QUIET_TURN_LINE }] } })
    const rows = parseSessionMessages(lines.join('\n'))
    expect(rows.some((r) => r.role === 'assistant' && r.text?.includes(held))).toBe(false)
    const phone = transcriptFromJsonl('s1', lines.join('\n')) as { messages: Array<{ text: string }> }
    expect(phone.messages.some((m) => m.text.includes(held))).toBe(false)
    // What the hold was for, as the server's log names it: the note's words before any word of the reply.
    expect(readbackHoldKind(`Stop hook feedback:\n${reason}`)).toBe('one more update before the looking is done')
    expect(readbackHoldKind([{ type: 'text', text: `Stop hook feedback:\n${HELD_NOTE}Walnut readback: Your reply gives a cause ("because the server is down"), and nothing was read.` }])).toBe('Your reply gives a cause')
    expect(readbackHoldKind('Stop hook feedback:\nWalnut: you hold a request.')).toBe('')
  })

  it('a replica\'s JSONL reader draws it nowhere', () => {
    expect(cliAddedOf(`Stop hook feedback:\n${replyLanguageStopReason('Talk to the user in Chinese.')}`)).toBeNull()
    expect(cliAddedOf(`Stop hook feedback:\n${HELD_NOTE}Walnut readback: your reply gives a number.`)).toBeNull()
    expect(cliAddedOf('Stop hook feedback:\nWalnut: you hold a request.')).not.toBeNull()
  })
})

/** Each file that reads the CLI's injected-line flags, and how it keeps the note out of a chat. */
const READERS: Record<string, string> = {
  'src/core/history-parse.ts': 'chat reader: a marked line (hiddenFromChat) is no row and in no field a chat draws, only in the raw-only asides the raw read serves; the reply a reply-language note sent back goes to the rewrite\'s fold (sentBackForLanguage)',
  'src/core/sessions/transcript-from-jsonl.ts': 'chat reader (a replica\'s phone transcript): its injected lines go through cliAddedOf, which drops a marked one; the reply a reply-language note sent back is dropped (sentBackForLanguage)',
  'src/core/history-tail-window-disk.ts': 'no chat reader: its isMeta is the tail cache\'s own meta record',
  'src/utils/compact-inject.ts': 'no chat reader: writes a compaction summary into a transcript',
  'src/providers/external-session-scan-core.ts': 'no chat reader: finds sessions started outside Walnut',
  'src/providers/line-fate-core.ts': 'no chat reader: what became of a line the daemon wrote',
  'src/core/sessions/session-record-recovery.ts': 'no chat reader: rebuilds a lost session record',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) }
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

describe('every reader of injected lines is classed (guard)', () => {
  it('lists each file that reads isMeta, a new one included', () => {
    const files = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'web/src'))]
      .filter((f) => /\bisMeta\b/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
      .sort()
    expect(files, 'a new reader of injected lines: drop hiddenFromChat lines if it builds chat rows, then list it').toEqual(Object.keys(READERS).sort())
  })

  it('each chat reader names the check', () => {
    expect(fs.readFileSync(path.join(ROOT, 'src/core/history-parse.ts'), 'utf8')).toMatch(/hiddenFromChat\(raw\.message\.content\)/)
    expect(fs.readFileSync(path.join(ROOT, 'src/core/sessions/transcript-from-jsonl.ts'), 'utf8')).toMatch(/injected\.take\(/)
    expect(fs.readFileSync(path.join(ROOT, 'src/lib/walnut-added.ts'), 'utf8')).toMatch(/if \(hiddenFromChat\(raw\)\) return null/)
  })
})
