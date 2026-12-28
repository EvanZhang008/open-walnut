/**
 * Class guard for reading on after a restart (experiment sessions_attach_read_on; 2026-12-04: a reply
 * and its result written while the leader restarted were never read, so the reply's card was never
 * written). Read from the source:
 *
 *  1. One floor function: every runner that attaches to a session's stream and judges it here picks
 *     where it reads from through judgedReplayFloor (attach-evidence.ts), called once, in
 *     attachToExisting, whose one transport attach sends that floor. The daemon links never invent a
 *     position: each attach they send takes the cursor they hold or the caller's.
 *  2. The catch-up window (lines read again for state and words only) opens in one place, behind the
 *     experiment's switch.
 *  3. Each event the runner emits is classed for a line read again: drawn (no chat draws it again,
 *     caught-up.ts), a turn's end (its first reading here), the session's state now, or never emitted
 *     while a line is handled. A new emit fails until it is classed.
 *  4. Each reader that draws a session's stream, or adds its words to an answer, skips what is drawn
 *     already: one predicate, core/sessions/caught-up.ts drawnBefore.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CAUGHT_UP_UNDRAWN } from '../../src/core/sessions/caught-up.js'
import { EventNames } from '../../src/core/event-bus.js'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const SRC = path.join(ROOT, 'src')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const SESSION = read('src/providers/claude-code-session.ts')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p)
  }
  return out
}
const FILES = sourceFiles(SRC).map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
/** Code lines only: a comment that names a call is not one. */
const code = (text: string) => text.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n')
const count = (text: string, re: RegExp) => (code(text).match(new RegExp(re.source, 'g')) ?? []).length

describe('one floor function for every runner that judges a stream here', () => {
  it('judgedReplayFloor is called once, in attachToExisting', () => {
    const callers = FILES.filter((f) => count(f.text.replace(/export function judgedReplayFloor\(/, ''), /\bjudgedReplayFloor\(/) > 0)
    expect(callers.map((f) => f.rel)).toEqual(['src/providers/claude-code-session.ts'])
    expect(count(SESSION, /\bjudgedReplayFloor\(/)).toBe(1)
    const start = SESSION.indexOf('static async attachToExisting(')
    const ends = ['\n  static ', '\n  private static ', '\n  private ', '\n  get '].map((m) => SESSION.indexOf(m, start + 10)).filter((i) => i > 0)
    const at = SESSION.indexOf('judgedReplayFloor(ownJudged')
    expect(at).toBeGreaterThan(start)
    expect(at).toBeLessThan(Math.min(...ends))
  })

  it('every attach to a stream in src/providers is one of the known ones (a new one, from any offset, fails here)', () => {
    // Every `.attach({` (a transport's or a link's attach) and every native `send('attach'`, in every
    // provider file: a new one must take its start from the floor function or a cursor (review S3).
    const found: Record<string, number> = {}
    for (const f of FILES.filter((x) => x.rel.startsWith('src/providers/'))) {
      const n = count(f.text, /\.attach\(\{/) + count(f.text, /\bsend\(\s*['"`]attach['"`]/)
      if (n > 0) found[f.rel] = n
    }
    expect(found).toEqual({ 'src/providers/claude-code-session.ts': 1, 'src/providers/remote-session-manager.ts': 5 })
  })

  it('the runner has one transport attach, and it sends the judged floor when there is one', () => {
    expect(count(SESSION, /\._transport\.attach\(\{/)).toBe(1)
    const at = SESSION.indexOf('._transport.attach({')
    const before = SESSION.slice(SESSION.lastIndexOf('const fromOffset = ', at), at)
    expect(before, 'the attach\'s fromOffset').toMatch(/^const fromOffset = judgedFloor !== null \? judgedFloor\b/)
    expect(SESSION.slice(at, at + 200)).toMatch(/\bfromOffset,/)
  })

  it('a daemon link sends an attach only from the cursor it holds or the caller\'s', () => {
    const rsm = read('src/providers/remote-session-manager.ts')
    const sites = [...code(rsm).matchAll(/send\('attach',\s*(\{[^}]*\}|\w+)/g)].map((m) => m[1])
    expect(sites.length).toBeGreaterThanOrEqual(4)
    for (const s of sites) {
      if (s === 'attachPayload') continue
      expect(s, `an attach of remote-session-manager.ts: ${s}`).toMatch(/fromOffset(: this\.attachFromOffset\(\))?\s*[,}]/)
    }
    // The payload a caller hands on, and the local named once.
    expect(code(rsm)).toMatch(/fromOffset: opts\.fromOffset \?\? this\.attachFromOffset\(\)/)
    expect(code(rsm)).toMatch(/const fromOffset = this\.attachFromOffset\(\)/)
    // No other file sends the native attach.
    const others = FILES.filter((f) => f.rel !== 'src/providers/remote-session-manager.ts' && /\.send\('attach',/.test(code(f.text))).map((f) => f.rel)
    expect(others).toEqual([])
  })
})

describe('the catch-up window', () => {
  it('opens once, in attachToExisting, behind the experiment', () => {
    const opens = FILES.flatMap((f) => [...code(f.text).matchAll(/\.openCatchUp\(/g)].map(() => f.rel))
    expect(opens).toEqual(['src/providers/claude-code-session.ts'])
    expect(SESSION).toMatch(/const readOnSwitch = experimentCache\('sessions_attach_read_on'\)/)
    expect(SESSION).toMatch(/const leaderReadsOn = [^\n]*await readOnSwitch\.on\(\)/)
    const at = SESSION.indexOf('session.openCatchUp(')
    expect(SESSION.slice(SESSION.lastIndexOf('if (', at), at)).toMatch(/^if \(replay && leaderReadsOn\b/)
    const flag = EXPERIMENTAL_FEATURES.find((f) => f.id === 'sessions_attach_read_on')
    expect(flag?.default, 'off until someone turns it on').toBe(false)
  })
})

/** Every event the runner emits, classed for a line read again after a restart. */
const TURN_END = [EventNames.SESSION_RESULT, EventNames.SESSION_TURN_SETTLED, EventNames.SESSION_ERROR]
const STATE_NOW: Record<string, string> = {
  [EventNames.SESSION_BACKGROUND_TASKS]: 'the background panel: what runs now',
  [EventNames.SESSION_USAGE_UPDATE]: 'the context meter: its line-handling emits are gated by the history-line check; the result\'s usage is the turn end\'s',
  [EventNames.SESSION_TURN_SPEED]: 'the speed readout: fed only by lines that are not history',
  [EventNames.SESSION_MODEL_CATALOG]: 'an init\'s capabilities, noted as history for a line read again',
  [EventNames.SESSION_CRON_FIRED]: 'marked late: no hook of that point fires late',
  [EventNames.TASK_UPDATED]: 'the task link the session holds now',
  [EventNames.SESSION_BATCH_COMPLETED]: 'the queue settle of the turn\'s end (its first reading here) or of a stop',
  [EventNames.SESSION_PERMISSION_REQUEST]: 'a control_request read again is skipped (the attach names one still open); the rest re-emit the live open one',
  [EventNames.SESSION_PERMISSION_RESOLVED]: 'an answer the user or a rule gave now',
  [EventNames.SESSION_MESSAGES_DELIVERED]: 'once per row (takeUntold); the started marks are gated by the history-line check',
  [EventNames.SESSION_USER_LINE]: 'never for a line drawn before: the started mark that emits it checks the history line',
  [EventNames.SESSION_TOOL_STARTING]: 'never for a line read again: its emit is gated by the history-line check (the whole call says it again)',
  [EventNames.SESSION_REPLY_HELD]: 'never for a line read again: its emit is gated by the history-line check (the hold was logged when it came)',
}
const NOT_IN_LINES: Record<string, string> = {
  [EventNames.SESSION_SEND]: 'a send', [EventNames.SESSION_MESSAGE_QUEUED]: 'a send', [EventNames.SESSION_QUEUED_CANCELLED]: 'a cancel',
  [EventNames.SESSION_DELIVERY_HELD]: 'a send held', [EventNames.SESSION_STARTED]: 'a spawn', [EventNames.SESSION_SETTINGS_APPLIED]: 'a settings change',
  [EventNames.TRANSFER_FORK_INIT]: 'a transfer', [EventNames.SESSION_BATCH_FAILED]: 'a send that failed',
}

describe('each event the runner emits is classed for a line read again', () => {
  it('drawn, a turn end, the state now, or not emitted while a line is handled', () => {
    const emitted = new Set([...code(SESSION).matchAll(/bus\.emit\(\s*EventNames\.([A-Z_]+)/g)].map((m) => (EventNames as Record<string, string>)[m[1]!]!))
    const unclassed = [...emitted].filter((e) => !CAUGHT_UP_UNDRAWN.has(e) && !TURN_END.includes(e as never) && !(e in STATE_NOW) && !(e in NOT_IN_LINES))
    expect(unclassed, 'class each new emit here (and in caught-up.ts when a chat draws it)').toEqual([])
    // No string-named emit escapes the scan.
    expect(code(SESSION)).not.toMatch(/bus\.emit\(\s*['"`]session:/)
    for (const e of [...Object.keys(STATE_NOW), ...Object.keys(NOT_IN_LINES)]) expect(emitted.has(e), `${e} is classed but not emitted any more`).toBe(true)
  })
})

/** A reader that does not draw a session's stream or add its words to an answer, and why. */
const NOT_A_DRAWING_READER: Record<string, string> = {
  'src/core/session-channel/stand-down-held.ts': 'a host\'s held flows: a catch-up opens only on a leader',
  'src/core/sessions/host-history-inflight.ts': 'counts a session\'s changes so a history read never joins a host read begun before one; a line read again costs one more host read, never a wrong answer',
  'src/core/sessions/missing-walnut-tool.ts': 'acts on a live tool result only, by `late` (every event of a line read on but a turn end is late) and `replayed`',
}

/** An event name of the undrawn set, by its constant or its string. */
const UNDRAWN_NAMES = [...CAUGHT_UP_UNDRAWN].flatMap((name) => {
  const key = Object.entries(EventNames).find(([, v]) => v === name)?.[0]
  return [`'${name}'`, ...(key ? [`EventNames.${key}`] : [])]
})

describe('every reader that draws a session\'s stream skips what is drawn already', () => {
  it('each subscriber of a kind a chat draws asks drawnBefore', () => {
    // Classed by any event of the undrawn set it names (a reader of tool calls alone included: review S3).
    // A name it emits is not one it reads: emit calls are left out first.
    const read = (text: string) => code(text).replace(/\.emit\(\s*(?:EventNames\.[A-Z_]+|'[a-z:-]+')/g, '.emit(')
    const readers = FILES.filter((f) => /\.subscribe\(/.test(code(f.text))
      && (UNDRAWN_NAMES.some((n) => read(f.text).includes(n)) || /emitSessionEventSse\(/.test(code(f.text))))
    expect(readers.length).toBeGreaterThanOrEqual(6)
    const missing = readers.filter((f) => !(f.rel in NOT_A_DRAWING_READER) && !/\bdrawnBefore\(/.test(code(f.text))).map((f) => f.rel)
    expect(missing, 'skip a line drawn before (core/sessions/caught-up.ts drawnBefore)').toEqual([])
    for (const rel of Object.keys(NOT_A_DRAWING_READER)) expect(readers.some((f) => f.rel === rel), `${rel} is listed but reads no words any more`).toBe(true)
    // One predicate: no reader checks the marks by hand beside it.
    const byHand = FILES.filter((f) => f.rel !== 'src/core/sessions/caught-up.ts' && f.rel !== 'src/core/event-bus.ts' && f.rel !== 'src/providers/claude-code-session.ts'
      && /\bevent\.caughtUp\b|\bcaughtUpUndrawn\(/.test(code(f.text))).map((f) => f.rel)
    expect(byHand).toEqual([])
  })
})
