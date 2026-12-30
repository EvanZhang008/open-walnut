/**
 * Why a reply was sent back is carried to the chat that draws it (experiment chat_hidden_parts): every
 * kind of hidden note that takes a reply out of the chat (lib/hidden-from-chat.ts SENT_BACK_WORDS) is
 * named on the history row (`sentBackFor`) and has its own words on the fold.
 *
 * The fold must name the check that held the reply: a reply held by the readback check must not say
 * "not in your language", whatever language its draft is in. Class guard: a new
 * SENT_BACK_FOR_ words constant anywhere in src fails until it is a kind of SENT_BACK_WORDS, and a new
 * kind fails the web build until its fold has words (a Record over the kinds).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as hidden from '../../src/lib/hidden-from-chat.js'
import { SENT_BACK_WORDS, sentBackKind, sentBackReply, type SentBackKind } from '../../src/lib/hidden-from-chat.js'
import { replyLanguageStopReason } from '../../src/core/sessions/reply-language-stop.js'
import { parseSessionMessages } from '../../src/core/session-history.js'
import { sentBackAbout, sentBackAfter } from '../../web/src/components/sessions/hidden-line-words.js'

const ROOT = path.resolve(__dirname, '../..')
const stop = (reason: string) => `Stop hook feedback:\n${reason}`

/** When these notes were written. */
const AT = '2026-12-16T19:00:02.000Z'

/** Every note each kind's check writes, as Claude Code files it. */
const NOTES: Record<SentBackKind, string[]> = {
  language: [replyLanguageStopReason('Talk to the user in Chinese.'), replyLanguageStopReason('Talk to the user in Chinese.', true)],
  // A retired check's notes, as transcripts written then still hold them.
  threads: [`${hidden.HIDDEN_FROM_CHAT_MARK} This ${hidden.SENT_BACK_FOR_THREADS}, and a line here is on no thread: the user never reads it. Write no word about this note.write the ack line.`],
  thread_list: [
    `${hidden.HIDDEN_FROM_CHAT_MARK} Your reply ${hidden.SENT_BACK_FOR_THREAD_LIST}, lines of thread ids and states. Write the reply again whole.`,
    `${hidden.HIDDEN_FROM_CHAT_MARK} Your reply ${hidden.SENT_BACK_FOR_THREAD_LIST}: that list is only thread ids and states.`,
  ],
  // The words of the readback check's note from when it still took replies out: it takes none out any more (shown-reply-stays-guard.test.ts).
  readback: [`${hidden.HIDDEN_FROM_CHAT_MARK} The reply you just wrote ${hidden.SENT_BACK_FOR_READBACK}, so the user does not see it: they read only the reply you write next. Walnut readback: Your reply gives a cause ("because of an oven timer"), and nothing was read.`],
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) }
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

describe('every kind of sent-back note is named (guard)', () => {
  it('each SENT_BACK_FOR_ words constant in src is a kind of SENT_BACK_WORDS', () => {
    const named = new Set<string>()
    for (const f of walk(path.join(ROOT, 'src'))) {
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bSENT_BACK_FOR_[A-Z_]+\b/g)) named.add(m[0])
    }
    const exported = hidden as unknown as Record<string, unknown>
    for (const name of named) {
      expect(typeof exported[name], `${name}: define it in src/lib/hidden-from-chat.ts`).toBe('string')
      expect(Object.values(SENT_BACK_WORDS), `${name}: add it to SENT_BACK_WORDS, with its fold's words in hidden-line-words.ts`).toContain(exported[name])
    }
    expect(named.size).toBe(Object.keys(SENT_BACK_WORDS).length)
  })

  it.each(Object.keys(NOTES) as SentBackKind[])('the %s check\'s notes read as that kind, and send the reply back', (kind) => {
    for (const note of NOTES[kind]) {
      expect(sentBackKind(stop(note), AT)).toBe(kind)
      expect(sentBackKind([{ type: 'text', text: stop(note) }], AT)).toBe(kind)
      expect(sentBackReply(stop(note), AT)).toBe(true)
    }
  })

  it('a note without the mark, or another hook\'s reason, is no kind', () => {
    expect(sentBackKind(stop(`The reply you just wrote ${SENT_BACK_WORDS.readback}.`), AT)).toBeNull()
    expect(sentBackKind(stop('Walnut: you hold a request.'), AT)).toBeNull()
  })

  it.each(Object.keys(NOTES) as SentBackKind[])('the %s fold has its own words; only the language one speaks of language', (kind) => {
    const after = sentBackAfter(kind)
    const about = sentBackAbout('Claude Code', kind)
    expect(after).toBeTruthy()
    expect(about).toContain('Claude Code')
    expect(/language/i.test(after) || /not in your language/i.test(about)).toBe(kind === 'language')
  })
})

describe('the history row says why its reply was sent back', () => {
  // A non-English reply with a task chip and a stated cause: its text must come through unchanged for every kind.
  const held = '我新建了一个子任务 <task-ref id="t-1" label="oven timer"/>。新建的原因：烤箱定时器没有重置。'
  const transcript = (note: string) => [
    JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-12-16T19:00:00.000Z', message: { role: 'user', content: 'what happened?' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-12-16T19:00:01.000Z', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: held }] } }),
    JSON.stringify({ type: 'user', isMeta: true, uuid: 'f1', parentUuid: 'a1', timestamp: '2026-12-16T19:00:02.000Z', message: { role: 'user', content: stop(note) } }),
    JSON.stringify({ type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: '2026-12-16T19:00:03.000Z', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: '重写后的回复。' }] } }),
  ].join('\n')

  it.each(Object.keys(NOTES) as SentBackKind[])('a reply the %s check sent back', (kind) => {
    const rows = parseSessionMessages(transcript(NOTES[kind][0]!))
    const rewrite = rows.filter((r) => r.role === 'assistant').at(-1)!
    expect(rows.some((r) => r.text === held)).toBe(false)
    expect(rewrite.sentBack).toBe(held)
    expect(rewrite.sentBackFor).toBe(kind)
  })
})
