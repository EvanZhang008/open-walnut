/**
 * Guard: every Acknowledge a thread card draws is one the Threads sweep's Enter knows, in the one list of
 * web/src/components/org/thread-sweep-frame.tsx (SWEEP_CARD_KEYS, SWEEP_BOX_KEYS, SWEEP_ANSWER_KEYS), or is
 * listed there as one it never presses, with why (SWEEP_NOT_KEYS). Read from the source, comments left out: a
 * `<button` by its test id, a key drawn by a shared part by the `testId` it is given or falls back to, and any
 * button that looks like an Acknowledge (MESSAGE_KEYS.ack), whose id is then a word this file can read.
 * 2026-12-19: a decision's card drew its boxes' keys and a combined box's "Acknowledge n replies"
 * (org-thread-compact-ack) that Enter did not know, so Enter on such a card pressed nothing he could see and
 * said nothing. 2026-12-28: so did an answer's own key (org-response-ack), which this file did not look for: it
 * read only ids that begin with org-thread-. A new kind of key fails here until the sweep is told what Enter does with it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../helpers/source-literals'
import { SWEEP_ANSWER_KEYS, SWEEP_BOX_KEYS, SWEEP_CARD_KEYS, SWEEP_NOT_KEYS } from '../../web/src/components/org/thread-sweep-frame'

const SRC = path.resolve(__dirname, '../../web/src/components')
/** The places a thread card is drawn in: a list's, and the chat's. */
const FILES = ['org', 'sessions'].flatMap((dir) => fs.readdirSync(path.join(SRC, dir)).filter((n) => n.endsWith('.tsx')).map((n) => `${dir}/${n}`))
/** Each button's opening tag, to the `>` that closes it (an `=>` inside a handler is read past). */
const BUTTON = /<button\b(?:=>|[^>])*>/g
const ACK_ID = /^(?!thread-ack-stay-)(?!.*-undo$)(?:[a-z]+-)*ack(?:-[a-z]+)*$/ // Undo and Hide all of what he acknowledged (thread-ack-stay-*, *-undo) are no Acknowledge.

const drawn = new Map<string, string[]>(), unnamed: string[] = []
for (const name of FILES) {
  const src = blankComments(fs.readFileSync(path.join(SRC, name), 'utf8'))
  const found = (id: string | undefined) => { if (id && ACK_ID.test(id)) drawn.set(id, [...(drawn.get(id) ?? []), name]) }
  for (const [tag] of src.matchAll(BUTTON)) {
    found(/data-testid="([a-z-]+)"/.exec(tag)?.[1])
    if (tag.includes('MESSAGE_KEYS.ack') && !/data-testid=(?:"[a-z-]+"|\{testId\})/.test(tag)) unnamed.push(`${name}: ${tag.slice(0, 120)}`)
  }
  for (const m of src.matchAll(/\btestId ?= ?["']([a-z-]+)["']/g)) found(m[1])
}
const known: readonly string[] = [...SWEEP_CARD_KEYS, ...SWEEP_BOX_KEYS, ...SWEEP_ANSWER_KEYS, ...Object.keys(SWEEP_NOT_KEYS)]

describe('every Acknowledge a thread card draws is one the sweep knows', () => {
  it('a button tag is read whole, past an arrow in a handler', () => {
    const [tag] = '<button onClick={() => go()} data-testid="org-thread-x-ack">Ack</button>'.match(BUTTON) ?? []
    expect(tag).toContain('data-testid="org-thread-x-ack"')
  })
  it('the scan finds the keys it is about', () => {
    expect([...drawn.keys()]).toEqual(expect.arrayContaining(['org-thread-ack', 'org-thread-ack-all', 'org-thread-entry-ack', 'org-thread-compact-ack', 'org-response-ack', 'chat-thread-card-ack', 'org-thread-decision-ack']))
  })
  it('each has an id this file can read', () => { expect(unnamed).toEqual([]) })
  it('the list names no key that is gone', () => { expect(known.filter((id) => !drawn.has(id))).toEqual([]) })
  it.each([...drawn.entries()])('%s', (id, files) => {
    expect(known.includes(id), `${id} (drawn in ${files.join(', ')}) is no key the sweep's Enter knows: add it to SWEEP_CARD_KEYS, SWEEP_BOX_KEYS or SWEEP_ANSWER_KEYS, or to SWEEP_NOT_KEYS with why`).toBe(true)
  })
})
