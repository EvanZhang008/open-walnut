/**
 * Work that needs a Mac's tools stays on its Mac, and on a server that is no Mac (a leader switch moved
 * the leader to a Linux box) it goes to a Mac host, waits for one, or does not start; words alone go
 * to a Mac when one takes them, else run where they are, saying so: src/core/hosts/mac-tools-place.ts.
 * Until 2026-11-29 every place that read "it needs the Mac's tools" kept the work on the server's own
 * machine, which after a switch is no Mac (a start, a routine run, choosePlacement's pin, an ancestor's
 * folder, a detached run), and every way a start skipped placement (a recovery, the fallback engine, a
 * named host) kept it there unsaid (review round 2).
 *
 * Three classes, each enumerated from the source so a new member fails until it says which way it goes:
 *   1. a call of needsMacTools / macToolsNeed / macOnlyReason in src/: each file is listed with the
 *      file that asks the platform for it (macToolsMustLeave);
 *   2. every way a start skips load placement (start-placement.ts PLACEMENT_SKIPS, the early returns of
 *      placeStartByLoad, task-start.ts's call): each says 'says', 'session' or 'mac';
 *   3. every SESSION_SEND source in src/: a resume Walnut makes by itself starts a hold of Mac-tools
 *      work on a server that is no Mac (sessions/mac-resume-hold.ts WALNUT_RESUME_SOURCES); a person's
 *      own send or Restart ends one and goes on (endsHold); every other waits while one is held and is
 *      delivered as before otherwise, with why. A person's Restart is no resume of Walnut's
 *      (2026-11-30 review: it was held as one).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { KEEP_SOURCES, PLACEMENT_SKIPS } from '../../../src/core/sessions/start-placement.js'
import { endsHold, WALNUT_RESUME_SOURCES } from '../../../src/core/sessions/mac-resume-hold.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const CALL = /\b(needsMacTools|macToolsNeed|macOnlyReason)\(/
const ASKS = /\bmacToolsMustLeave\(/

/** Each caller, the file that asks the platform for it, and what it decides. */
const CALLERS: Record<string, { asks?: string; why: string }> = {
  'src/core/hosts/placement.ts': { why: 'choosePlacement: the pin goes to a Mac (macToolsDecision) where the server is no Mac; words alone fall back to load, saying so' },
  'src/core/sessions/start-placement.ts': { why: 'a first start and every skip: stays on its Mac, else goes to a Mac, waits, is refused, or stays saying so' },
  'src/core/sessions/task-launch-plan.ts': { asks: 'src/core/sessions/launch-place.ts', why: 'an ancestor\'s folder on the server keeps Mac-tools work only where the server is a Mac (ancestorFolderYields)' },
  'src/core/pods/start.ts': { asks: 'src/core/sessions/start-placement.ts', why: 'work that needs a Mac\'s tools never gets a pod: its start goes on to placement, which asks the platform' },
  'src/core/routines/run-placement.ts': { why: 'a routine run\'s portable work needs a host tagged macos where the server is no Mac' },
  'src/core/routines/run-admission.ts': { why: 'a routine run: never admitted on a server that is no Mac on strong evidence; goes to a Mac, waits for one, or fails' },
  'src/core/routines/offline-run.ts': { why: 'a detached run: refused where the leader is a Mac (as before), else only for a host tagged macos' },
  'src/core/sessions/mac-resume-hold.ts': { why: 'a resume Walnut makes by itself is held on a server that is no Mac, and goes to a Mac that is back' },
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p)
  }
  return out
}
const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/')

/** Lines that call it, comments aside. */
function callers(): Map<string, number[]> {
  const found = new Map<string, number[]>()
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    if (rel(file) === 'src/core/hosts/mac-tools-place.ts') continue
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    const at = lines.flatMap((l, i) => (CALL.test(l) && !/^\s*(\*|\/\/)/.test(l) ? [i + 1] : []))
    if (at.length) found.set(rel(file), at)
  }
  return found
}

describe('every place that decides where Mac-tools work runs asks the server\'s platform', () => {
  const found = callers()

  it('finds the callers (the scan works)', () => {
    expect(found.has('src/core/sessions/start-placement.ts')).toBe(true)
    expect(found.has('src/core/routines/run-admission.ts')).toBe(true)
  })

  it('no caller is unlisted (a new one asks macToolsMustLeave and is listed here)', () => {
    const unlisted = [...found].filter(([f]) => !CALLERS[f]).map(([f, at]) => `${f}:${at.join(',')}`)
    expect(unlisted, 'ask macToolsMustLeave (hosts/mac-tools-place.ts) where the work would stay, then list the file with why').toEqual([])
  })

  it('every listed caller asks the platform, in itself or the file named', () => {
    const silent = Object.entries(CALLERS).filter(([f, c]) => !ASKS.test(read(c.asks ?? f))).map(([f]) => f)
    expect(silent).toEqual([])
  })

  it('no listed caller is gone (a row that names nothing is removed)', () => {
    expect(Object.keys(CALLERS).filter((f) => !found.has(f))).toEqual([])
  })
})

describe('every way a start skips placement says which way Mac-tools work goes', () => {
  const src = read('src/core/sessions/start-placement.ts')
  const body = src.slice(src.indexOf('export async function placeStartByLoad('))
  const head = body.slice(0, body.indexOf('const decision = await within(choosePlacement('))

  it('each skip is one of the three ways, and the ways the review named go where it said', () => {
    for (const [skip, way] of Object.entries(PLACEMENT_SKIPS)) expect(['says', 'session', 'mac'], skip).toContain(way)
    // A session's own continuation keeps its host; Walnut's own choice of host asks for a Mac; a person's choice stays, saying so.
    for (const s of ['engine-switch', 'transfer', 'workspace']) expect(PLACEMENT_SKIPS[s as keyof typeof PLACEMENT_SKIPS]).toBe('session')
    for (const s of ['auto-recover', 'recovery', 'restart', 'folder-gone', 'engine-fallback']) expect(PLACEMENT_SKIPS[s as keyof typeof PLACEMENT_SKIPS]).toBe('mac')
    for (const s of ['names-host', 'names-folder']) expect(PLACEMENT_SKIPS[s as keyof typeof PLACEMENT_SKIPS]).toBe('says')
  })

  it('every source a start keeps its place for has its own row', () => {
    expect([...KEEP_SOURCES].filter((s) => !(s in PLACEMENT_SKIPS))).toEqual([])
  })

  it('every row is reached: skipOf returns it, a KEEP_SOURCES source names it, or task-start.ts passes it', () => {
    const taskStart = read('src/core/sessions/task-start.ts')
    const reached = (k: string) => KEEP_SOURCES.has(k) || src.includes(`return '${k}';`) || taskStart.includes(`skip: '${k}'`)
    expect(Object.keys(PLACEMENT_SKIPS).filter((k) => !reached(k))).toEqual([])
  })

  it('placeStartByLoad leaves before placement only by these returns (a new one is a new skip: a row in PLACEMENT_SKIPS, through skipOf)', () => {
    const returns = head.split('\n').map((l) => l.trim()).filter((l) => /\breturn\b/.test(l) && !l.startsWith('//') && !l.startsWith('*'))
    expect(returns).toEqual([
      'return placed ?? { host: launch.host ?? \'\', from: sourceHost, moved: false, reason: sentence };',
      'if (!need || way === \'session\') return null;',
      'if (way === \'says\' || !need.strong) return says(SKIP_WORDS[skip]);',
      'if (!launch.cwd) return need ? says(SKIP_WORDS[\'no-folder\']) : null;',
      'if (!need && needsMacTools(text, launch.cwd, task.tags ?? [])) return { host: launch.host ?? \'\', from: sourceHost, moved: false, reason: \'it needs this Mac\\\'s tools\' };',
      'return need ? says(\'it names more files than placement checks\') : null;',
      'if (probe !== undefined) return probe;',
      'return probe;',
    ])
  })

  it('task-start.ts asks placement for every start, the router area and the fallback engine named as skips', () => {
    const taskStart = read('src/core/sessions/task-start.ts')
    expect(taskStart).toContain('const placement = await noLinkWait(() => placeStartByLoad(')
    expect(taskStart).not.toMatch(/\?\s*undefined\s*:\s*await noLinkWait\(\(\) => placeStartByLoad\(/)
    expect(taskStart).toContain("skip: 'router-area' as const")
    expect(taskStart).toContain("skip: 'engine-fallback' as const")
  })
})

/**
 * Every SESSION_SEND source, by the expression its emit names. 'resume': a resume Walnut makes by
 * itself, which starts a hold (WALNUT_RESUME_SOURCES). 'person': a person's own, which ends one and goes
 * on (endsHold). 'waits': waits while a hold is on, delivered as before otherwise; a row whose source
 * is its sender's own ends a hold only when that sender is a person.
 */
const SEND_SOURCES: Record<string, { way: 'resume' | 'person' | 'waits'; why: string }> = {
  "'auto-recover'": { way: 'resume', why: 'a restart resumes what it interrupted, by Walnut\'s own choice' },
  "'leader-switch-restart'": { way: 'resume', why: 'a session a leader switch restarts by itself (home-session-runtime.ts startIdle)' },
  "'folder-moved'": { way: 'resume', why: 'a session whose folder moved, resumed by Walnut' },
  "'restart'": { way: 'person', why: 'a person\'s Restart, its button or its op (session-lifecycle.ts restartSession)' },
  "'mac-hold-continue'": { way: 'waits', why: 'a hold that ended (Start now, a Mac leading again) delivers its messages: no hold is left to wait for' },
  "'retry'": { way: 'waits', why: 'a message someone sent, tried again' },
  "'delivery-retry'": { way: 'waits', why: 'a message someone sent, tried again' },
  "'lane-redeliver'": { way: 'waits', why: 'a message someone sent, put back in line' },
  "'queue-transit'": { way: 'waits', why: 'a queued message on its way' },
  "'queue-spool'": { way: 'waits', why: 'a queued message on its way' },
  "'session-runner'": { way: 'waits', why: 'the session\'s own queue after its turn' },
  "'engine-switch'": { way: 'waits', why: 'a session\'s own continuation on the engine it moved to: it keeps its host (a failed move puts the held rows back, still held)' },
  "'config-changed'": { way: 'waits', why: 'a running session told its settings changed' },
  "'config-copy'": { way: 'waits', why: 'a running session told its settings changed' },
  "'stop-refused'": { way: 'waits', why: 'queued messages back in line after a stop the host refused' },
  "'agent-ready'": { way: 'waits', why: 'an answer a waiting session asked for' },
  "r.source ?? 'cold-hold'": { way: 'waits', why: 'held rows going out with the source they were sent with' },
  'input.source': { way: 'waits', why: 'Send now: a person\'s click ends a hold, an agent\'s waits' },
  HELD_NOTES_SOURCE: { way: 'waits', why: 'quiet notes held for a session\'s next message' },
  source: { way: 'waits', why: 'the queue: its sender\'s own source, a person\'s ends a hold' },
}

function sendSources(): Map<string, string[]> {
  const pat = /EventNames\.SESSION_SEND,[\s\S]{0,900}?\[\s*['"]session-runner['"]\s*\]\s*,\s*\{\s*source(?:\s*:\s*([^,}\n]+))?\s*[,}]/g
  const found = new Map<string, string[]>()
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const text = fs.readFileSync(file, 'utf8')
    const emits = text.split('EventNames.SESSION_SEND,').length - 1
    if (!emits) continue
    const got = [...text.matchAll(pat)].map((m) => (m[1] ?? 'source').trim())
    // Every emit names its source where this scan reads it; one it cannot read fails here.
    expect(got.length, `${rel(file)}: every SESSION_SEND emit names its source as { source: ... } right after ['session-runner']`).toBe(emits)
    for (const g of got) found.set(g, [...(found.get(g) ?? []), rel(file)])
  }
  return found
}

describe('every SESSION_SEND source says what a hold of Mac-tools work on no Mac does with it', () => {
  const found = sendSources()

  it('finds the sends (the scan works)', () => {
    expect(found.get("'auto-recover'")).toContain('src/core/sessions/auto-recover-env.ts')
    expect(found.get("'restart'")).toContain('src/core/sessions/session-lifecycle.ts')
  })

  it('no source is unlisted', () => {
    expect([...found].filter(([s]) => !SEND_SOURCES[s]).map(([s, files]) => `${s} (${files.join(', ')})`)).toEqual([])
  })

  it('each row is what the hold reads it as: a resume starts one, a person\'s ends one, every other waits', () => {
    const literal = (s: string) => /^'[^']+'$/.test(s) ? s.slice(1, -1) : null
    for (const [s, r] of Object.entries(SEND_SOURCES)) {
      const name = literal(s)
      if (r.way === 'resume') expect(name !== null && WALNUT_RESUME_SOURCES.has(name), s).toBe(true)
      else if (name !== null) expect(WALNUT_RESUME_SOURCES.has(name), s).toBe(false)
      if (name !== null) expect(endsHold(name), s).toBe(r.way === 'person')
    }
    // A person's Restart is no resume of Walnut's; the switch's restart and its deliveries are.
    expect(WALNUT_RESUME_SOURCES.has('restart')).toBe(false)
    for (const s of ['leader-switch-restart', 'leader-delivery']) expect(WALNUT_RESUME_SOURCES.has(s), s).toBe(true)
  })

  it('the restart a leader switch makes is Walnut\'s own, and a person\'s keeps its source', () => {
    expect(read('src/core/leader/switch/home-session-runtime.ts')).toContain('restartSession(sid, { byWalnut: true })')
    for (const f of ['src/web/routes/sessions.ts', 'src/web/routes/session-lifecycle-v1.ts', 'src/core/sessions/session-controls.ts']) {
      expect(read(f), f).toMatch(/restartSession\(sessionId\)/)
    }
  })

  it('no listed source is gone', () => {
    expect(Object.keys(SEND_SOURCES).filter((s) => !found.has(s))).toEqual([])
  })

  it('the session runner asks the hold before it resumes anything, and before its leader delivery', () => {
    const runner = read('src/providers/claude-code-session.ts')
    const at = runner.indexOf('case EventNames.SESSION_SEND: {')
    const hold = runner.indexOf('macToolsResumeHeld(sendData.sessionId, sendSource)', at)
    expect(at).toBeGreaterThan(0)
    expect(hold).toBeGreaterThan(at)
    expect(hold).toBeLessThan(runner.indexOf('acpResumeHostOf(sendData.sessionId)', at))
    // The one way it delivers that is no SESSION_SEND (host-handover.ts deliverSessionHere).
    const delivery = runner.indexOf('setLeaderDelivery((sid) => {')
    expect(delivery).toBeGreaterThan(0)
    const asked = runner.indexOf("macToolsResumeHeld(sid, 'leader-delivery')", delivery)
    expect(asked).toBeGreaterThan(delivery)
    expect(asked).toBeLessThan(runner.indexOf('this.processNext(sid)', delivery))
    expect(runner.split('setLeaderDelivery(').length - 1).toBe(1)
  })
})
