/**
 * Class guard: every way a message from a host's session is NOT delivered on that host while the
 * Mac is away, and what becomes of it once the cloud companion leads (2026-12: in one 77-minute
 * away window 16 task_send calls were held for the Mac, the companion taking none, and a message
 * between tasks waited up to 77 minutes).
 *
 * Read from the source: every hold() / notHere() of the host's own server (replica/away-sends.ts,
 * away-replies.ts) and every needsPrimary() of the companion's routeSend (core/leader/backup-gateway.ts),
 * each classified below as delivered through the companion, held for the Mac (with why), or refused.
 * A new reason fails here until its author classifies it. And every task_send input is either
 * carried by routeSend, refused by it whole (SEND_FIELDS_FOR_PRIMARY), or named here with why the
 * plain note may go without it: a new field the companion would silently drop fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { getOp } from '../../src/ops/index.js'
import { SEND_FIELDS_FOR_PRIMARY } from '../../src/core/leader/backup-gateway.js'

type Outcome =
  | { via: 'companion'; how: string }
  | { via: 'held'; why: string }
  | { via: 'refused'; why: string }

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** The away-sends.ts hold() reasons (the 5th argument), as written. */
const SENDS_HOLDS: Record<string, Outcome> = {
  '\'answering a task\\\'s ask of the user is recorded by your Mac\'': { via: 'held', why: 'an answer for the user is recorded on the asking task by the Mac alone; the companion refuses answers_ask too' },
  '\'its target is kept local on your Mac\'': { via: 'held', why: 'host privacy: a kept-local task is never the companion\'s; held on the host as task_kept_local (local-calls.ts awayReply, HELD_WHEN kept_local)' },
  'target.elsewhere': { via: 'companion', how: 'the daemon refuses the hold while the companion leads (companion_leads), and the companion delivers it to the host its target runs on (routeSend); a target with no running session is held for the Mac (routeSend\'s needsPrimary)' },
}

/** The away-replies.ts notHere() reasons (the 2nd argument), as written. */
const REPLIES_NOT_HERE: Record<string, Outcome> = {
  '`Request ${id} is not held by this host`': { via: 'held', why: 'no copy here holds the request, and the companion holds none either: only the Mac knows its asker' },
  'why': { via: 'companion', how: 'the asker runs on another host: relayed through the companion by the daemon (follower-peer-relay-v1, followerRelayReply), settled here once; held for the Mac only when it cannot be relayed (not_relayed)' },
}

/** The routeSend needsPrimary() reasons, as written. */
const ROUTE_SEND_NEEDS_PRIMARY: Record<string, Outcome> = {
  '\'Answering a request this host does not hold\'': { via: 'held', why: 'an answer is relayed by the host that holds the request (followerRelayReply, opReply); one that reaches here was held by no host, and the host holds the call for the Mac' },
  '`A message with ${forPrimary.join(\', \')}`': { via: 'held', why: 'a field the plain note would drop (SEND_FIELDS_FOR_PRIMARY, when its value changes the message; a quiet wake:false note too): held whole for the Mac, never delivered without it' },
  '`"${to}" has no running session; starting one`': { via: 'held', why: 'this box runs no sessions: a send to a task with nothing running waits for the Mac to start one' },
}

/** task_send inputs the plain peer note goes without, and why that is right. */
const ROUTE_SEND_GOES_WITHOUT: Record<string, string> = {
  in_reply_to: 'refused whole by routeSend (needsPrimary) before anything is read',
}

/** What routeSend carries into its `leader.deliver` (backup-gateway.ts), by input name. */
const ROUTE_SEND_CARRIES = ['to', 'text', 'title', 'expect_reply', 'force', 'reason', 'reply_timeout', 'messageId']

/** The argument at `index` of every call `fn(` in `src`, as written (calls whose own parameter list it is are left out). */
function argsOf(src: string, fn: string, index: number): string[] {
  const out: string[] = []
  const re = new RegExp(`(?<![A-Za-z0-9_.])${fn.replace('.', '\\.')}\\(`, 'g')
  for (let m = re.exec(src); m; m = re.exec(src)) {
    // The function's own definition, or a wrapper's parameter list: no call.
    const before = src.slice(Math.max(0, m.index - 20), m.index)
    if (/function\s+$|async\s+$/.test(before)) continue
    let depth = 0
    let i = m.index + m[0].length
    const parts: string[] = []
    let cur = ''
    for (; i < src.length; i++) {
      const c = src[i]!
      if (c === '\'' || c === '`' || c === '"') {
        let j = i + 1
        while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1
        cur += src.slice(i, j + 1)
        i = j
        continue
      }
      if (c === '(' || c === '[' || c === '{') depth++
      if (c === ')' || c === ']' || c === '}') {
        if (depth === 0) break
        depth--
      }
      if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue }
      cur += c
    }
    parts.push(cur.trim())
    if (parts[index] !== undefined) out.push(parts[index]!)
  }
  return out
}

/** The body of `function name(` in `src`, to its closing brace. */
function bodyOf(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`)
  expect(start, name).toBeGreaterThan(-1)
  const open = src.indexOf('{', src.indexOf(')', start))
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1)
  }
  throw new Error(`no end of ${name}`)
}

describe('a message not delivered on its host while the Mac is away: every reason classified', () => {
  it('every hold() of the host\'s own server for a send is classified', () => {
    // `hold: (why) => hold(w, sid, b, mid, why)` hands the replies' reasons on: classified there.
    const reasons = argsOf(read('src/replica/away-sends.ts'), 'hold', 4).filter((r) => r !== 'why')
    expect(reasons.length).toBeGreaterThan(0)
    expect(reasons.filter((r) => !(r in SENDS_HOLDS)), 'a new hold() reason in away-sends.ts: classify it in SENDS_HOLDS').toEqual([])
    expect(Object.keys(SENDS_HOLDS).filter((r) => !reasons.includes(r)), 'a classified reason no hold() gives any more: drop it').toEqual([])
  })

  it('every notHere() of an answer is classified, and the replies hold nothing past it', () => {
    const src = read('src/replica/away-replies.ts')
    const reasons = argsOf(src, 'notHere', 1)
    expect(reasons.length).toBeGreaterThan(0)
    expect(reasons.filter((r) => !(r in REPLIES_NOT_HERE)), 'a new notHere() reason in away-replies.ts: classify it in REPLIES_NOT_HERE').toEqual([])
    expect(Object.keys(REPLIES_NOT_HERE).filter((r) => !reasons.includes(r)), 'a classified reason no notHere() gives any more: drop it').toEqual([])
    // Only notHere holds: a direct ctx.hold() would skip both the classification and the relay.
    expect(src.match(/ctx\.hold\(/g) ?? []).toHaveLength(1)
  })

  it('every needsPrimary() of the companion\'s routeSend is classified', () => {
    const route = bodyOf(read('src/core/leader/backup-gateway.ts'), 'routeSend')
    const reasons = argsOf(route, 'needsPrimary', 0)
    expect(reasons.length).toBeGreaterThan(0)
    expect(reasons.filter((r) => !(r in ROUTE_SEND_NEEDS_PRIMARY)), 'a new needsPrimary() reason in routeSend: classify it in ROUTE_SEND_NEEDS_PRIMARY').toEqual([])
    expect(Object.keys(ROUTE_SEND_NEEDS_PRIMARY).filter((r) => !reasons.includes(r)), 'a classified reason routeSend gives no more: drop it').toEqual([])
  })

  it('every classification says what becomes of the call', () => {
    for (const [reason, o] of Object.entries({ ...SENDS_HOLDS, ...REPLIES_NOT_HERE, ...ROUTE_SEND_NEEDS_PRIMARY })) {
      expect(o.via === 'companion' ? o.how : o.why, reason).toMatch(/\w{4,}.*\w{4,}/)
    }
  })

  it('every task_send input is carried by routeSend, refused by it whole, or named with why the note goes without it', () => {
    const op = getOp('task_send')
    expect(op).toBeTruthy()
    const route = bodyOf(read('src/core/leader/backup-gateway.ts'), 'routeSend')
    for (const k of ROUTE_SEND_CARRIES) expect(route, `routeSend carries ${k}`).toMatch(new RegExp(`args\\.${k}\\b`))
    // Refused through the one test of what changes the message, never a raw presence check.
    expect(route).toMatch(/sendFieldsForPrimary\(args\)/)
    const known = new Set<string>([...ROUTE_SEND_CARRIES, ...SEND_FIELDS_FOR_PRIMARY, ...Object.keys(ROUTE_SEND_GOES_WITHOUT)])
    const unknown = Object.keys(op!.input).filter((k) => !known.has(k))
    expect(unknown, 'a task_send input the companion\'s plain note would drop: carry it in routeSend, add it to SEND_FIELDS_FOR_PRIMARY, or say why it may go without').toEqual([])
    const gone = [...known].filter((k) => !(k in op!.input))
    expect(gone, 'named inputs task_send no longer takes: drop them').toEqual([])
  })
})
