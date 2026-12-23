/**
 * Guard, the class (threads_reply_is_card, review round 1 M3): a thread's `reply` is written only by
 * the store's one writer (threads-model.ts setReply), which drops what was kept beside the words it
 * replaces (the reply's part whole, its earlier note, their digest, the latest line). Two writers went
 * round it (thread-supersede.ts setAsideNamed and closeReplaced, a spread with `reply:`), and the old
 * long part still read after them. Thread-reply-view.ts replyKeyOf ties the whole to its `reply`, so
 * such a write can no longer show stale words; this keeps new ones from appearing.
 *
 * Read from the source: every assignment to a `.reply` and every object spread that sets `reply:`
 * under src/ is listed here with what it is; a new one fails until it is (a thread's words go
 * through setReply, or the store's patch).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** `x.reply = ...`, and `{ ...x, ..., reply: ... }` (one object, nested braces one level deep). */
const ASSIGN = /\b([A-Za-z_$][\w$]*)\.reply\s*=(?![=>])/g
const SPREAD = /\{\s*\.\.\.([A-Za-z_$][\w$.]*)\s*,(?:[^{}]|\{[^{}]*\})*?\breply\s*:/g

/** Each write found, as `file: kind of spread or assignment target`, with what it is. */
const LISTED: Record<string, string> = {
  'src/core/org/threads-model.ts: next.reply =': 'setReply itself, the one writer',
  'src/core/org/thread-open-tags.ts: t.reply =': 'a read of a stored thread takes a raw opening tag off its words (before the readers took inline openings); nothing is written back: the kept whole stays beside it (its digest moves with it)',
  'src/core/org/threads-model.ts: ...patch': 'the store\'s own patch before it is written (a returned decision, the kept earlier result): it reaches setReply',
  'src/core/org/thread-one-body.ts: next.reply =': 'the write that opens a thread, with no summary given: the first post\'s words as the summary too, one message, its writer and session the post\'s own (oneBody); no earlier words stand there',
  'src/core/org/thread-reply-view.ts: ...t': 'drawnSummary: the copy a client\'s read is sent (the summary without its carried note), never stored',
  'src/core/org/thread-report-ask.ts: ...t': 'a view of a task\'s ask as its thread, read only, never stored',
  'src/core/org/turn-end-late.ts: ...input': 'a turn\'s input (its reply text), not a thread (turnEndWords)',
  'src/providers/daemon-connection.ts: kept.reply =': 'a kept call\'s reply promise, not a thread',
  'src/replica/local-calls.ts: kept.reply =': 'a kept call\'s reply promise, not a thread',
  'src/core/peers/gateway-answer.ts: kept.reply =': 'a kept relay\'s reply promise, not a thread',
  'src/providers/host-mcp-core.ts: entry.reply =': 'a tool call entry\'s reply, not a thread',
}

describe('a thread\'s reply is written only by the store\'s writer', () => {
  it('every assignment to .reply and every spread that sets reply: under src/ is listed', () => {
    const found = new Set<string>()
    for (const f of walk('src')) {
      const c = code(f)
      for (const m of c.matchAll(ASSIGN)) found.add(`${f}: ${m[1]}.reply =`)
      for (const m of c.matchAll(SPREAD)) found.add(`${f}: ...${m[1]}`)
    }
    expect([...found].sort(), 'a new direct write of reply: write a thread\'s words through threads-model.ts setReply (or the store\'s patch), or list what it is').toEqual(Object.keys(LISTED).sort())
  })

  it('the two supersede writers go through setReply', () => {
    const c = code('src/core/org/thread-supersede.ts')
    expect(c.match(/setReply\((?:base|next), line, by, undefined\)/g)?.length).toBe(2)
    expect(c).not.toMatch(/\{\s*\.\.\.rest,[^}]*\breply:/)
  })
})
