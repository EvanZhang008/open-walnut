/**
 * Every open of an Org node's chat on the phone puts up the chat it already holds at the tap, and
 * only says "Opening..." and waits for the server when it holds none.
 *
 * 2026-12-20, build 303 on the owner's phone: a VP's chat tapped in the drawer came up 0.6 to
 * 1.6 s after the tap, the time of the read of the VP's record, though the phone held the chat.
 * The push and link opens already opened from what the phone held (`OrgOpenPlan`); the drawer's
 * tap and Talk to CEO waited. `OrgNodeInstantOpenUITests` is the behaviour guard; this one reads
 * the source so a new open that always waits fails here first.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const chatView = join(import.meta.dirname, '../../ios-native/Walnut/Views/Chat/ChatView.swift')

/** Each `OrgOpening(...)` built (on one line or several), with the `shows:` it is given. */
export function openings(src: string): { line: number; shows: string }[] {
  const out: { line: number; shows: string }[] = []
  for (const m of src.matchAll(/OrgOpening\(\s*token:[\s\S]*?shows:\s*([^\n)]+)/g)) {
    out.push({ line: src.slice(0, m.index).split('\n').length, shows: m[1]!.trim() })
  }
  return out
}

describe('an Org chat the phone holds opens at the tap', () => {
  it('no open says "Opening..." without first looking for the chat the phone holds', () => {
    const found = openings(readFileSync(chatView, 'utf8'))
    expect(found.length).toBeGreaterThan(0)
    const waits = found.filter((o) => o.shows === 'true')
    expect(
      waits.map((o) => `ChatView.swift:${o.line}`),
      'an Org open that always waits for the server: look up the chat the phone holds (OrgOpenPlan.localSession), put it up at once, and pass shows: <held> == nil',
    ).toEqual([])
  })

  it('reads the shows each open is given', () => {
    expect(openings('orgOpening = OrgOpening(token: token, name: row.name, shows: true)')).toEqual([{ line: 1, shows: 'true' }])
    expect(openings('x = OrgOpening(token: t, name: "CEO", shows: held == nil)')[0]?.shows).toBe('held == nil')
    // A call among its arguments, and an open written over several lines.
    expect(openings('a\nx = OrgOpening(\n    token: t, name: nodeName(r),\n    shows: true\n)')).toEqual([{ line: 2, shows: 'true' }])
  })
})
