/**
 * A card as an older version stored it: his messages say which earlier message they ask the same as by the field `sameAs`
 * (request-words-write.ts writes it). Read from JSON, as the store reads it, so no type checks the name: a reader that looks
 * for that link under another name drops the message out of its Request, and an answered question waits again.
 * Made-up garden data.
 */
import { describe, expect, it } from 'vitest'
import { headsOf, saidAgain } from '../../../src/core/org/same-question.js'

const STORED = '[' +
  '{"id":"tm-0d0000000001","at":"2026-12-20T09:00:00.000Z","text":"Does the pump need a new seal?","via":"chat","req":1},' +
  '{"id":"tm-0d0000000002","at":"2026-12-20T09:10:00.000Z","text":"Is the gravel path ready?","via":"chat","req":2},' +
  '{"id":"tm-0d0000000003","at":"2026-12-20T09:20:00.000Z","text":"The pump seal, any news?","via":"chat","req":3,"sameAs":"tm-0d0000000001"}' +
']'

describe('a stored "asks the same" link, as older versions wrote it', () => {
  it('is read by its stored name: the later message joins the question it asks again', () => {
    const messages = JSON.parse(STORED) as Array<{ id: string; at: string; sameAs?: string }>
    expect(Object.fromEntries(headsOf(messages))).toEqual({ 'tm-0d0000000001': 'tm-0d0000000001', 'tm-0d0000000003': 'tm-0d0000000001' })
    expect(saidAgain(messages as never, messages[2] as never)).toEqual(['tm-0d0000000001'])
  })
})
