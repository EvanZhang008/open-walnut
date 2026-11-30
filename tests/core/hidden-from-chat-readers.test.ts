/**
 * A note Walnut writes for the model alone (lib/hidden-from-chat.ts: the turn-end reply-language
 * rewrite's Stop hook reason) is in no chat: not the web chat or the Mac app (the server's parse,
 * core/history-parse.ts), not the phone (the projection built from that parse, and a replica's JSONL
 * reader, core/sessions/transcript-from-jsonl.ts through cliAddedOf). 2026-11-30, Walnut VP for the
 * user: "不在他的聊天里留任何一行".
 *
 * Class guard: every source file that reads the CLI's injected-line flags (`isMeta`) is listed here
 * as a chat reader that drops the mark, or as no chat reader with why; a new one fails until it is.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { cliAddedOf } from '../../src/lib/walnut-added.js'
import { HIDDEN_FROM_CHAT_MARK } from '../../src/lib/hidden-from-chat.js'
import { replyLanguageStopReason } from '../../src/core/sessions/reply-language-stop.js'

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
    expect(JSON.stringify(rows)).not.toContain(HIDDEN_FROM_CHAT_MARK)
    expect(JSON.stringify(rows)).not.toContain('Stop hook feedback')
    expect(rows.map((r) => r.role)).toEqual(['user', 'assistant', 'assistant'])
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

  it('a replica\'s JSONL reader draws it nowhere', () => {
    expect(cliAddedOf(`Stop hook feedback:\n${replyLanguageStopReason('Talk to the user in Chinese.')}`)).toBeNull()
    expect(cliAddedOf('Stop hook feedback:\nWalnut: you hold a request.')).not.toBeNull()
  })
})

/** Each file that reads the CLI's injected-line flags, and how it keeps the note out of a chat. */
const READERS: Record<string, string> = {
  'src/core/history-parse.ts': 'chat reader: drops a marked line (hiddenFromChat)',
  'src/core/sessions/transcript-from-jsonl.ts': 'chat reader (a replica\'s phone transcript): its injected lines go through cliAddedOf, which drops a marked one',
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
