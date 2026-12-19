/**
 * Guard: every Acknowledge a thread card of a list draws (a `<button` whose test id is an
 * `org-thread-…ack…` one, in web/src/components/org, comments left out) is one the Threads sweep's
 * Enter knows (web/src/components/org/thread-sweep-frame.tsx SWEEP_CARD_KEYS, SWEEP_BOX_KEYS), or is
 * listed as one it never presses, with why (SWEEP_NOT_KEYS). 2026-12-19: a decision's card drew its
 * boxes' keys and a combined box's "Acknowledge n replies" (org-thread-compact-ack) that Enter did not
 * know, so Enter on such a card pressed nothing he could see and said nothing. A new kind of key fails
 * here until the sweep is told what Enter does with it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../helpers/source-literals'
import { SWEEP_BOX_KEYS, SWEEP_CARD_KEYS, SWEEP_NOT_KEYS } from '../../web/src/components/org/thread-sweep-frame'

const ORG = path.resolve(__dirname, '../../web/src/components/org')

function drawnKeys(): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const name of fs.readdirSync(ORG)) {
    if (!name.endsWith('.tsx')) continue
    const src = blankComments(fs.readFileSync(path.join(ORG, name), 'utf8'))
    // Each button's opening tag, to the `>` that closes it (an `=>` inside a handler is read past).
    for (const tag of src.matchAll(/<button\b(?:=>|[^>])*>/g)) {
      const id = /data-testid="(org-thread-[a-z-]*ack[a-z-]*)"/.exec(tag[0])?.[1]
      if (id) found.set(id, [...(found.get(id) ?? []), name])
    }
  }
  return found
}

describe('every Acknowledge a thread card draws is one the sweep knows', () => {
  const drawn = drawnKeys()
  it('a button tag is read whole, past an arrow in a handler', () => {
    const tag = /<button\b(?:=>|[^>])*>/.exec('<button onClick={() => go()} data-testid="org-thread-x-ack">Ack</button>')?.[0] ?? ''
    expect(tag).toContain('data-testid="org-thread-x-ack"')
  })
  it('the scan finds the keys it is about', () => {
    expect([...drawn.keys()]).toEqual(expect.arrayContaining(['org-thread-ack', 'org-thread-ack-all', 'org-thread-entry-ack', 'org-thread-compact-ack']))
  })
  it.each([...drawn.entries()])('%s', (id, files) => {
    const known = (SWEEP_CARD_KEYS as readonly string[]).includes(id) || (SWEEP_BOX_KEYS as readonly string[]).includes(id) || id in SWEEP_NOT_KEYS
    expect(known, `${id} (drawn in ${files.join(', ')}) is no key the sweep's Enter knows: add it to SWEEP_CARD_KEYS or SWEEP_BOX_KEYS, or to SWEEP_NOT_KEYS with why`).toBe(true)
  })
})
