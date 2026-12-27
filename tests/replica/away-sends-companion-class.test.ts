/**
 * Class guard: every way a message from a host's session is NOT delivered on that host while the
 * Mac is away, and what becomes of it once the cloud companion leads (2026-12: in one 77-minute
 * away window 16 task_send calls were held for the Mac, the companion taking none, and a message
 * between tasks waited up to 77 minutes).
 *
 * Read from the source: every hold() / notHere() of the host's own server (replica/away-sends.ts,
 * away-replies.ts) and every needsPrimary() of the companion's routeSend (core/leader/backup-gateway.ts),
 * each classified below as delivered through the companion, held for the Mac (with why), or refused.
 * A new reason fails here until its author classifies it. A session STOPPED on this very host is started
 * with the message (`here`, 2026-12: three such messages waited 78 minutes for the Mac): each reason it
 * is held after all is listed in STOPPED_HERE_HELD with why, and a new one fails. And every task_send input is either
 * carried by routeSend, refused by it whole (SEND_FIELDS_FOR_PRIMARY), or named here with why the
 * plain note may go without it: a new field the companion would silently drop fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { getOp } from '../../src/ops/index.js'
import { SEND_FIELDS_FOR_PRIMARY } from '../../src/core/leader/backup-gateway.js'

type Outcome =
  | { via: 'here'; how: string }
  | { via: 'companion'; how: string }
  | { via: 'held'; why: string }
  | { via: 'refused'; why: string }

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** The away-sends.ts hold() reasons (the 5th argument, a code of not-delivered-why.ts), as written. */
const SENDS_HOLDS: Record<string, Outcome> = {
  '\'answer_for_user\'': { via: 'held', why: 'an answer for the user is recorded on the asking task by the Mac alone; the companion refuses answers_ask too' },
  '\'target_kept_local\'': { via: 'held', why: 'host privacy: a kept-local task is never the companion\'s; held on the host as task_kept_local (local-calls.ts awayReply, HELD_WHEN kept_local)' },
  'target.code': { via: 'companion', how: 'the daemon refuses the hold while the companion leads (companion_leads), and the companion delivers it to the host its target runs on (routeSend); a target with no running session is held for the Mac (routeSend\'s needsPrimary)' },
  '\'target_not_started\'': { via: 'here', how: 'a session of the target is stopped on this host: the daemon starts it with the message (follower.peer {resume}, startForMessage); held only for a reason of STOPPED_HERE_HELD' },
}

/**
 * Every reason a message to a session stopped on this host is held after all, as written in the code
 * that decides it: the rule of a trigger fire (host-trigger-target.ts), this host's own checks
 * (offline-host-core.ts stoppedTarget, noRoomToStart, the start's notStarted) and the daemon's resume
 * (daemon-session-resume.ts). Each with why the Mac has it instead.
 */
const STOPPED_HERE_HELD: Record<string, string> = {
  // The rule.
  '\'target task is complete\'': 'a complete task is reopened by the Mac alone (a message without force is refused before)',
  '\'the target task runs on an ACP engine; the Walnut server delivers it\'': 'its runner is the Mac\'s ACP worker, never a CLI of this host',
  '\'no live session of the target task on this host\'': 'a host with no resume of its own: as before it had one',
  '\'the target task\\\'s session is not on this host\'': 'the task\'s current session runs on another host: the Mac\'s to wake there, never an old one here',
  '\'no session of the target task on this host to resume\'': 'only lane sessions (aside), ones the Mac would not wake (noResume) or ACP ones are here',
  // This host's checks.
  '\'no host copy for this Walnut\'': 'this host holds no copy of that Walnut: it knows none of its sessions',
  '\'this host\\\'s Walnut server has no rule for a trigger fire\\\'s session\'': 'a daemon given no rule picks no session (never in a real one)',
  '\'not a session of this Walnut on this host\'': 'another Walnut\'s session, or none at all',
  '\'its task runs in another session now\'': 'the session named is not the one the task runs in: the Mac decides whose the message is',
  '\'that session runs already\'': 'it started meanwhile: the callers look for a running one first, so this is a race lost, held once',
  '\'this host starts no stopped session itself\'': 'a daemon without a resume: as before it had one',
  '`this host runs its live session limit (${limit})`': 'the limit a session\'s start here has (memory-live-limit.ts)',
  '\'this host\\\'s journal for the Walnut server is full\'': 'a start it could not journal would be unknown to the Mac',
  '\'too many offline writes\'': 'the caller\'s write brake, as for any away write',
  target_why: 'stoppedTarget\'s reason, classified above',
  full: 'noRoomToStart\'s reason, classified above',
  'd.reason': 'the daemon\'s resume did not start it, classified below',
  'delivered.reason': 'the daemon\'s resume did not start it, classified below',
  'r.reason': 'the daemon\'s resume did not start it, classified below',
  '\'the asking session runs on another host\'': 'the request itself names the asker\'s other host',
  '\'the user stopped this session\'': 'only the user\'s own words start it (core/sessions/person-stop.ts)',
  // The daemon's resume: nothing was written for any of these.
  '\'not a session id\'': 'nothing the daemon can start',
  '\'no transcript of that session on this host\'': 'there is nothing here to resume',
  '\'that session was started on this host for another Walnut\'': 'another Walnut\'s session is never started for this one',
  '\'this host resumed that session moments ago\'': 'a CLI that dies at once is not started again for 10 minutes',
  '\'other sessions are starting on this host\'': 'at most two start at once',
  '\'this host is busy\'': 'none while 20 sessions here are mid-turn',
  '\'no spawn record of that session on this host\'': 'the command it last ran is not known',
  '\'this host has no record of starting that session for this Walnut\'': 'its Walnut is not proven',
  '\'its folder is gone from this host\'': 'it cannot run where it ran',
  '(err as Error).message': 'the start failed before anything was written (a write that broke off is mayHaveRun: hub_timeout, never held)',
}

/**
 * Every condition on which the host's own server holds a message to a session stopped here, or never
 * asks the daemon to start one, as written (away-sends.ts, away-replies.ts, away-resume.ts), each with
 * why. The code a hold is logged with says nothing of it: it is `target_not_started` whichever fired.
 */
const NOT_STARTED_WHEN: Record<string, string> = {
  // away-sends.ts: the holds of a stopped target.
  'stopped !== undefined && target.taskId && (await deps.task(target.taskId))?.phase === \'COMPLETE\'': 'a complete task is reopened by the Mac alone',
  'personStopped': 'the user stopped it: only their own words start it, and the Mac\'s queue keeps the message for them (core/sessions/person-stop.ts)',
  'notStarted(raw)': 'the daemon was asked and wrote none, for a reason of STOPPED_HERE_HELD',
  // away-sends.ts resolveTarget: a target it calls elsewhere is never started.
  'current && (await deps.session(current))?.acp': 'its runner is the Mac\'s ACP worker, never a CLI of this host',
  'online && live.length !== 1': 'only while the Mac answers: it picks',
  '!live.length': 'no session of the task is listed here, so there is none to start (one listed is `stopped`, or `mayStart` said no)',
  'online && (key.length < 8 || !/^[0-9a-f-]+$/.test(key))': 'only while the Mac answers: it reads the name',
  'hits.length !== 1 || (!isLive(hits[0]) && !mayStart)': 'no one session has that id here, or `mayStart` said no',
  '(await deps.session(s.sid))?.acp': 'its runner is the Mac\'s ACP worker, never a CLI of this host',
  'online && s.taskId && liveIn(view, s.taskId).length !== 1': 'only while the Mac answers: it picks',
  // What may start one at all: the calls that say so, and the rule they share.
  'mayStart = startsStopped(deps, online, b)': 'the rule below',
  'stopped = !!askerHere && !hit.row.fromHost && startsStopped(deps, online, b)': 'an asker this host lists, whose request names no other host, and the rule below',
  '!online && deps.capabilities()?.includes(PEER_RESUME_CAP) === true && !holdsQuietly(ruleInputOf(b))': 'away, a daemon that can, and no quiet note (it starts nothing: it waits for its target\'s next message)',
}

/** The away-replies.ts notHere() reasons (the 2nd argument), as written. */
const REPLIES_NOT_HERE: Record<string, Outcome> = {
  '`Request ${id} is not held by this host`': { via: 'held', why: 'no copy here holds the request, and the companion holds none either: only the Mac knows its asker' },
  'why': { via: 'companion', how: 'an asker stopped on this host is started with the answer (STOPPED_HERE_HELD names each reason it is not); the asker runs on another host: relayed through the companion by the daemon (follower-peer-relay-v1, followerRelayReply), settled here once; held for the Mac only when it cannot be relayed (not_relayed)' },
  '`The user stopped the asking session (${asker.slice(0, 8)})`': { via: 'held', why: 'only the user\'s own words start a session they stopped: the Mac\'s queue keeps the answer for them (core/sessions/person-stop.ts)' },
}

/** The routeSend needsPrimary() reasons, by code (core/leader/not-taken-why.ts). */
const ROUTE_SEND_NEEDS_PRIMARY: Record<string, Outcome> = {
  '\'answer_not_held\'': { via: 'held', why: 'an answer is relayed by the host that holds the request (followerRelayReply, opReply); one that reaches here was held by no host, and the host holds the call for the Mac' },
  '\'primary_fields\'': { via: 'held', why: 'a field the plain note would drop (SEND_FIELDS_FOR_PRIMARY, when its value changes the message; a quiet wake:false note too): held whole for the Mac, never delivered without it' },
  '\'no_running_session\'': { via: 'held', why: 'this box runs no sessions: a send to a task with nothing running waits for the Mac to start one' },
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

/** The body of the function whose declaration starts with `head` (its parameters and return type may hold braces). */
function bodyAfter(src: string, head: string): string {
  const start = src.indexOf(head)
  expect(start, head).toBeGreaterThan(-1)
  // To the next declaration at the same indent.
  const indent = /(^|\n)([ ]*)[^\n]*$/.exec(src.slice(0, start))![2]!
  const end = src.slice(start + 1).search(new RegExp(`\\n${indent}\\}\\n`))
  return src.slice(start, start + 1 + end)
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

  it('every reason a session stopped on this host is held after all is stated, and none is stale', () => {
    const core = read('src/providers/offline-host-core.ts')
    const found = new Set<string>()
    // `{ why: ... }` and `reason: ...` answers, and the plain returns of the limits, as written.
    const texts = (src: string, re: RegExp) => [...src.matchAll(re)].map((m) => m[1]!.trim())
    const LITERAL = '(\'(?:[^\'\\\\]|\\\\.)*\'|`[^`]*`|\\(err as Error\\)\\.message)'
    for (const t of texts(read('src/core/routines/host-trigger-target.ts'), new RegExp(`reason: ${LITERAL}`, 'g'))) found.add(t)
    for (const t of texts(bodyOf(core, 'triggerTargetOf'), new RegExp(`reason: ${LITERAL}`, 'g'))) found.add(t)
    for (const t of texts(bodyAfter(core, 'function stoppedTarget('), new RegExp(`why: ${LITERAL}`, 'g'))) found.add(t)
    for (const t of texts(bodyAfter(core, 'function noRoomToStart('), new RegExp(`return ${LITERAL}`, 'g'))) found.add(t)
    for (const t of texts(bodyAfter(read('src/providers/daemon-session-resume.ts'), 'async function resumeForTrigger('), new RegExp(`reason: ${LITERAL}`, 'g'))) found.add(t)
    for (const t of argsOf(core, 'notStarted', 0)) found.add(t === 'target.why' ? 'target_why' : t)
    expect([...found].filter((r) => !(r in STOPPED_HERE_HELD)), 'a new reason a session stopped here is held: start it, or say in STOPPED_HERE_HELD why the Mac has it').toEqual([])
    expect(Object.keys(STOPPED_HERE_HELD).filter((r) => !found.has(r)), 'a stated reason the code gives no more: drop it').toEqual([])
    for (const [reason, why] of Object.entries(STOPPED_HERE_HELD)) expect(why, reason).toMatch(/\w{3,}.*\w{3,}/)
  })

  it('every condition the host\'s own server holds a stopped target on is stated, and none is stale', () => {
    const sends = read('src/replica/away-sends.ts')
    const found: string[] = []
    const holds = [...sends.matchAll(/\n *if \((.*)\) return hold\(w, sid, b, mid, 'target_not_started'\)/g)].map((m) => m[1]!)
    expect(holds, 'a hold of a stopped target not written as `if (...) return hold(w, sid, b, mid, \'target_not_started\')`: this check cannot read it').toHaveLength(argsOf(sends, 'hold', 4).filter((r) => r === '\'target_not_started\'').length)
    found.push(...holds)
    const resolve = bodyAfter(sends, 'async function resolveTarget(')
    const elsewhere = [...resolve.matchAll(/\n *if \((.*)\) return \{ elsewhere: /g)].map((m) => m[1]!)
    expect(elsewhere, 'an `elsewhere` of resolveTarget not written as `if (...) return { elsewhere: ... }`: this check cannot read it').toHaveLength((resolve.slice(resolve.indexOf('\n')).match(/\belsewhere: /g) ?? []).length)
    found.push(...elsewhere)
    for (const src of [sends, read('src/replica/away-replies.ts')]) for (const m of src.matchAll(/const (\w+ = [^\n]*startsStopped\([^\n]*)/g)) found.push(m[1]!)
    found.push(/return ([^\n]*)/.exec(bodyAfter(read('src/replica/away-resume.ts'), 'export function startsStopped('))![1]!)
    expect(found.filter((c) => !(c in NOT_STARTED_WHEN)), 'a new condition a session stopped here is held on: start it, or say in NOT_STARTED_WHEN why not').toEqual([])
    expect(Object.keys(NOT_STARTED_WHEN).filter((c) => !found.includes(c)), 'a stated condition the code has no more: drop it').toEqual([])
  })

  it('a session stopped on this host is started by both ways a message comes, and held when the start says no', () => {
    // The host's own server: the one hold after a start asks for the start first.
    const sends = read('src/replica/away-sends.ts')
    expect(sends).toMatch(/if \(notStarted\(raw\)\) return hold\(/)
    expect(sends).toMatch(/stopped !== undefined \? \{ resume: true \}/)
    expect(read('src/replica/away-replies.ts')).toMatch(/if \(stopped\) return await answerAsker\(ctx, \{ \.\.\.given, start: true \}\) \?\? notHere\(/)
    // The daemon's own answer: the same function, for a send and an answer; never a second way to start one.
    const core = read('src/providers/offline-host-core.ts')
    for (const fn of ['opTaskSend', 'opReply', 'followerDeliver']) expect(bodyAfter(core, `async function ${fn}(`), fn).toContain('startForMessage(')
    expect(core.match(/resumeWithTaskRouting\(/g), 'every resume of the offline host: its definition, a fire, a person, a message').toHaveLength(4)
  })

  it('every classification says what becomes of the call', () => {
    for (const [reason, o] of Object.entries({ ...SENDS_HOLDS, ...REPLIES_NOT_HERE, ...ROUTE_SEND_NEEDS_PRIMARY })) {
      expect(o.via === 'companion' || o.via === 'here' ? o.how : o.why, reason).toMatch(/\w{4,}.*\w{4,}/)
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
