import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { joinSaid } from '../../../src/core/sessions/notice-of-said.js'
import { keptRepliesOf, readKeptReplies } from '../../../src/core/sessions/stream-kept-replies.js'
import { HIDDEN_FROM_CHAT_MARK, KEPT_AFTER_READBACK, SENT_BACK_FOR_LANGUAGE, SENT_BACK_FOR_READBACK } from '../../../src/lib/hidden-from-chat.js'

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const said = (id: string, text: string, extra: Record<string, unknown> = {}) => line({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] }, ...extra })
const tool = (id: string) => line({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }] } })
const note = (words: string) => line({ type: 'user', isSynthetic: true, message: { role: 'user', content: `Stop hook feedback:\n${HIDDEN_FROM_CHAT_MARK} The reply ${words}.` } })
const result = (text: string) => line({ type: 'result', result: text })
const stream = (...lines: string[]) => `${lines.join('\n')}\n`

describe('the replies a turn was sent on past, from the stream file', () => {
  it('a kept reply is the answer the result only adds to', () => {
    expect(keptRepliesOf(stream(said('m1', 'The page is built.'), note(KEPT_AFTER_READBACK), tool('m2'), said('m3', 'I read the log.'), result('I read the log.')))).toEqual(['The page is built.'])
  })

  it('two holds keep both, in order, and a message of two text blocks is one reply', () => {
    expect(keptRepliesOf(stream(said('m1', 'One, '), said('m1', 'two.'), note(KEPT_AFTER_READBACK), said('m2', 'Three.'), note(KEPT_AFTER_READBACK), said('m3', 'Four.'), result('Four.')))).toEqual(['One, two.', 'Three.'])
  })

  it('another hook\'s note keeps the reply too', () => {
    expect(keptRepliesOf(stream(said('m1', 'Done.'), line({ type: 'user', isSynthetic: true, message: { role: 'user', content: 'Stop hook feedback:\nRun the linter.' } }), said('m2', 'Linted.'), result('Linted.')))).toEqual(['Done.'])
  })

  it('an older note asked for it again whole, and a language note took it out: neither is quoted', () => {
    expect(keptRepliesOf(stream(said('m1', 'Draft.'), note(SENT_BACK_FOR_READBACK), said('m2', 'Whole.'), result('Whole.')))).toEqual([])
    expect(keptRepliesOf(stream(said('m1', 'Draft.'), note(SENT_BACK_FOR_LANGUAGE), said('m2', 'Whole.'), result('Whole.')))).toEqual([])
  })

  it('an earlier turn\'s reply, a subagent\'s and a person\'s own words are never taken', () => {
    expect(keptRepliesOf(stream(said('m1', 'Old.'), note(KEPT_AFTER_READBACK), said('m2', 'Added.'), result('Added.'), said('m3', 'New.'), result('New.')))).toEqual([])
    expect(keptRepliesOf(stream(said('s1', 'Inner.', { parent_tool_use_id: 'x' }), note(KEPT_AFTER_READBACK), said('m1', 'Outer.'), result('Outer.')))).toEqual([])
    expect(keptRepliesOf(stream(said('m1', 'Hi.'), line({ type: 'user', message: { role: 'user', content: 'Stop hook feedback: what is that?' } }), said('m2', 'A hook.'), result('A hook.')))).toEqual([])
  })

  it('a turn whose process died with no result gives nothing to the next one', () => {
    const init = line({ type: 'system', subtype: 'init', session_id: 's' })
    expect(keptRepliesOf(stream(init, said('m1', 'Old.'), note(KEPT_AFTER_READBACK), init, said('m2', 'New.'), result('New.')))).toEqual([])
    expect(keptRepliesOf(stream(init, said('m1', 'Kept.'), note(KEPT_AFTER_READBACK), tool('m2'), result('')))).toEqual(['Kept.'])
  })

  it('a first line cut by the read window is skipped', () => {
    expect(keptRepliesOf(`"assistant","message":{"id":"m0"\n${stream(said('m1', 'Kept.'), note(KEPT_AFTER_READBACK), said('m2', 'More.'), result('More.'))}`)).toEqual(['Kept.'])
  })

  it('reads the file up to the turn\'s own end, never a later turn', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-replies-'))
    try {
      const file = path.join(dir, 's.jsonl')
      const first = stream(said('m1', 'Kept.'), note(KEPT_AFTER_READBACK), said('m2', 'More.'), result('More.'))
      fs.writeFileSync(file, first + stream(said('m3', 'Later.'), result('Later.')))
      expect(await readKeptReplies(file, Buffer.byteLength(first))).toEqual(['Kept.'])
      expect(await readKeptReplies(file)).toEqual([])
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('a notice cuts the earlier reply first and keeps the last words whole', () => {
    const clip = (text: string) => ({ text })
    const q = joinSaid(['a'.repeat(2_000), 'The last words.'], { last: clip, before: clip, max: 1_000 })!
    expect(q.clipped).toBe(true)
    expect(q.text.endsWith('\n\nThe last words.')).toBe(true)
    expect(q.text.length).toBeLessThanOrEqual(1_000)
  })
})
