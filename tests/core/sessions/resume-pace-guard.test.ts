/**
 * No message starts a stopped session past the gate of a full host (src/core/sessions/resume-pace.ts).
 * Two classes, each enumerated from the source, so a new member fails here until it says which way it goes:
 *   1. every SESSION_SEND source in src/: 'goes' (it never waits, sourceGoes) or 'gated';
 *   2. every call in the session runner that starts or resumes a session's process: gated, or why it is
 *      no message to a stopped session.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { sourceGoes } from '../../../src/core/sessions/resume-pace.js'
import { FIX_SEND_SOURCE } from '../../../src/core/health-monitor/fix-task.js'
import { callsNamed } from '../../helpers/source-calls.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const RUNNER = 'src/providers/claude-code-session.ts'

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? sourceFiles(p) : /\.(ts|tsx|mts)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : []
  })
}

/** By the expression the emit names. A variable source is its sender's own: the gate reads it as it arrives. */
const SOURCES: Record<string, { way: 'goes' | 'gated'; why: string }> = {
  "'restart'": { way: 'goes', why: 'a person\'s Restart' },
  "'engine-switch'": { way: 'goes', why: 'Walnut\'s own move of the task' },
  "'web-ui-retry'": { way: 'goes', why: 'a person\'s Start now on a message its host keeps' },
  "'auto-recover'": { way: 'gated', why: 'a restart\'s recovery asks for its room first (recoveryMayGo), so its send passes; without that it waits' },
  "'leader-switch-restart'": { way: 'gated', why: 'a leader switch wakes many sessions at once' },
  "'folder-moved'": { way: 'gated', why: 'Walnut resumes it, no person waits on it' },
  "'mac-hold-continue'": { way: 'gated', why: 'a person\'s Start now on a hold for a Mac was let go before it (personLetsGo); a hold that ended by itself waits' },
  "'retry'": { way: 'gated', why: 'a message someone sent, tried again: a person\'s row lets it go' },
  "'delivery-retry'": { way: 'gated', why: 'a message someone sent, tried again' },
  "'lane-redeliver'": { way: 'gated', why: 'a message someone sent, put back in line' },
  "'queue-transit'": { way: 'gated', why: 'a queued message on its way' },
  "'queue-spool'": { way: 'gated', why: 'a queued message on its way' },
  "'session-runner'": { way: 'gated', why: 'the session\'s own queue after its turn: it runs' },
  "'config-changed'": { way: 'gated', why: 'a running session told its settings changed' },
  "'config-copy'": { way: 'gated', why: 'a running session told its settings changed' },
  "'stop-refused'": { way: 'gated', why: 'queued messages back in line' },
  "'agent-ready'": { way: 'gated', why: 'an answer a waiting session asked for' },
  "r.source ?? 'cold-hold'": { way: 'gated', why: 'held rows with their senders\' own source' },
  'input.source': { way: 'gated', why: 'Send now: a person\'s click goes (web-ui-retry), an agent\'s waits' },
  HELD_NOTES_SOURCE: { way: 'gated', why: 'quiet notes' },
  source: { way: 'gated', why: 'the queue: its sender\'s own source' },
  'pick.source': { way: 'gated', why: 'the pacer\'s own release, which let the session go first' },
}

function sendSources(): Map<string, string[]> {
  const pat = /\[\s*['"]session-runner['"]\s*\]\s*,\s*\{\s*source(?:\s*:\s*([^,}\n]+))?\s*[,}]/
  const found = new Map<string, string[]>()
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const text = fs.readFileSync(file, 'utf8')
    const name = path.relative(ROOT, file).split(path.sep).join('/')
    const emits = text.split('EventNames.SESSION_SEND,').length - 1
    if (!emits) continue
    const got = callsNamed(text, ['emit'], file).filter((call) => call.includes('EventNames.SESSION_SEND,')).flatMap((call) => {
      const m = pat.exec(call)
      return m ? [(m[1] ?? 'source').trim()] : []
    })
    expect(got.length, `${name}: every SESSION_SEND emit names its source right after ['session-runner']`).toBe(emits)
    for (const g of got) found.set(g, [...(found.get(g) ?? []), name])
  }
  return found
}

describe('every SESSION_SEND source says whether it waits for room', () => {
  const found = sendSources()

  it('finds the sends (the scan works)', () => {
    expect(found.get("'delivery-retry'")).toContain('src/core/sessions/delivery-retry.ts')
  })

  it('no source is unlisted, and no listed one is gone', () => {
    expect([...found].filter(([s]) => !SOURCES[s]).map(([s, files]) => `${s} (${files.join(', ')})`), 'say in SOURCES whether it goes past a full host or waits').toEqual([])
    expect(Object.keys(SOURCES).filter((s) => !found.has(s))).toEqual([])
  })

  it('each row is what the gate does with it', async () => {
    for (const [s, row] of Object.entries(SOURCES)) {
      const literal = /^'([^']+)'$/.exec(s)?.[1]
      if (literal) expect(await sourceGoes(literal), s).toBe(row.way === 'goes')
    }
    for (const s of ['ui', 'mobile', 'cli', 'human-inbox', FIX_SEND_SOURCE, 'transfer', 'recovery']) expect(await sourceGoes(s), s).toBe(true)
    for (const s of ['peer', 'api-agent', 'cron', 'background-work-ended', undefined]) expect(await sourceGoes(s), String(s)).toBe(false)
  })
})

/** Every call that starts or resumes a session's process in the runner, by the line's own words. */
const STARTS = /this\.(?:maybeAttachAcpSession|findOrAttachAcpSession|acpResumesOnHost|nativeResumeWrapper|drainAcpQueue)\(|\bresumeAtRestOnHost\(|\b(?:session|targetSession|target)\.send\(/
const SPAWNS: Record<string, string> = {
  'await this.findOrAttachAcpSession(sendData.sessionId).catch((err) => {': 'an open panel attaches a session a person stopped: no message goes in',
  'if (acpResumeHost && await this.acpResumesOnHost(sendData.sessionId, acpResumeHost, sendSource)) {': 'gated: SESSION_SEND asks above it',
  'acpSession = await this.maybeAttachAcpSession(sendData.sessionId)': 'gated: SESSION_SEND asks above it',
  'await this.drainAcpQueue(acpSession, providerSessionId, { asked: true })': 'gated: SESSION_SEND asks above it',
  'await this.drainAcpQueue(drainTarget, establishedId).catch((err) => {': 'a worker that just came up; one that holds nothing asks in drainAcpQueueNow',
  'await this.drainAcpQueue(session, sid).catch((err) => {': 'a worker that just came up; one that holds nothing asks in drainAcpQueueNow',
  'void keepRunning(runnerWork, this.drainAcpQueue(session, sid)).catch(() => {})': 'a worker that just came up; one that holds nothing asks in drainAcpQueueNow',
  'if (aside.length > 0 && !this.acpDestroyed) void keepRunning(runnerWork, this.drainAcpQueue(': 'what waits behind a message a Stop kept back; a worker that holds nothing asks in drainAcpQueueNow',
  'const ask = this.acpResumesOnHost(sessionId, host, undefined, { attaching: true })': 'a read of an open panel attaches: no message starts it',
  'return found ?? await this.maybeAttachAcpSession(sessionId) ?? this.hostProxyOf(sessionId)': 'a read of an open panel attaches: no message starts it',
  'const acp = this.findAcpSession(sessionId) ?? await this.maybeAttachAcpSession(sessionId)': 'a control of an open panel: no message starts it',
  'await this.drainAcpQueue(session, sid)': 'after a worker\'s turn; one that holds nothing asks in drainAcpQueueNow',
  'if (host && await this.acpResumesOnHost(sid, host, undefined)) return': 'gated: drainAcpQueueNow asks above it',
  'await this.drainAcpQueue(session, deliverySessionId)': 'the drain goes on with the next row of a worker that runs',
  'session.send(message, cwd, resumeId, mode, resolvedModel, appendSystemPrompt, data.host,': 'a task start (session:start): host-admission.ts admits it',
  'const session = this.findAcpSession(sessionId) ?? await this.maybeAttachAcpSession(sessionId)': 'a Restart, a person\'s or a leader switch\'s: no message starts it',
  'const got = await this.nativeResumeWrapper(record, key)': 'a Restart, a person\'s or a leader switch\'s: no message starts it',
  'target.send(\'\', record.cwd ?? undefined, sessionId, resumeMode, model, resumePrompt,': 'a Restart, a person\'s or a leader switch\'s: no message starts it',
  'if (resumeHost && await resumeAtRestOnHost(sessionId, resumeHost, this.restView(stopFence, sendSource),': 'gated: processNextNow asks above it',
  '?? await this.maybeAttachAcpSession(sessionId)': 'gated: processNextNow asks above it',
  'return this.drainAcpQueue(acpSession, acpSession.sessionId ?? sessionId, { asked: true })': 'gated: processNextNow asks above it',
  'const got = await this.nativeResumeWrapper(record, record.taskId)': 'gated: processNextNow asks above it',
  'session.send(combined, record.cwd ?? undefined, sessionId, resumeMode, resolvedModel, spawnPrompt,': 'gated: processNextNow asks above it',
  'targetSession.send(combined, targetSession.cwd ?? undefined, sessionId, existingResumeMode, resolvedModel,': 'gated: a refused write asks again above it',
  'return resumeAtRestOnHost(sid, host, this.restView(fence, sendSource), { attaching: o.attaching ?? !this.findAcpSession(sid) })': 'acpResumesOnHost itself: its callers are listed',
}

describe('every way the runner starts a stopped session asks the gate, or says why not', () => {
  const src = read(RUNNER)
  const lines = src.split('\n').map((l) => l.trim()).filter((l) => STARTS.test(l) && !/^(\*|\/\/)/.test(l))

  it('no call is unlisted, and no listed one is gone', () => {
    const rows = Object.keys(SPAWNS)
    expect(lines.length).toBeGreaterThan(15)
    expect(lines.filter((l) => !rows.some((r) => l.startsWith(r))), 'ask this.resumeWaits before it, then list it here with why').toEqual([])
    expect(rows.filter((r) => !lines.some((l) => l.startsWith(r)))).toEqual([])
  })

  /** `first` comes before every one of `then` between `from` and its end. */
  const inOrder = (from: string, to: string, first: string, then: string[]) => {
    const at = src.indexOf(from)
    expect(at, from).toBeGreaterThan(0)
    const body = src.slice(at, src.indexOf(to, at))
    const gate = body.indexOf(first)
    expect(gate, `${from}: ${first}`).toBeGreaterThan(0)
    for (const t of then) expect(body.indexOf(t), `${from}: ${t}`).toBeGreaterThan(gate)
  }

  it('SESSION_SEND, every delivery and a refused write ask before they start anything', () => {
    inOrder('case EventNames.SESSION_SEND: {', 'case EventNames.SESSION_PERMISSION_RESOLVED', 'this.resumeWaits(sendData.sessionId, sendSource)', ['acpResumeHostOf(sendData.sessionId)', 'this.maybeAttachAcpSession(', 'this.handleSend({'])
    inOrder('private async processNextNow(', "log.session.warn('processNext failed'", 'this.resumeWaits(sessionId, sendSource)) return', ['resumeAtRestOnHost(', 'this.maybeAttachAcpSession(', 'markProcessing(', 'session.send(combined'])
    inOrder("log.session.info('processNext: writeMessage failed", "log.session.warn('processNext failed'", 'this.resumeWaits(sessionId, sendSource, true)', ['gracefulStop()', 'targetSession.send(combined'])
    inOrder('// Session not in memory', "log.session.warn('processNext failed'", 'this.resumeWaits(sessionId, sendSource, true)', ['this.nativeResumeWrapper(', 'session.send(combined'])
    inOrder('private async drainAcpQueueNow(', 'awaitNativeReinitialization', 'this.resumeWaits(sid, undefined)', ['this.acpResumesOnHost('])
  })

  it('no other module spawns a session: it sends through the runner (cold resume is built in one place)', () => {
    const others = sourceFiles(path.join(ROOT, 'src')).filter((f) => /ClaudeCodeSession\.forResume\(/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f))
    expect(others).toEqual([RUNNER])
  })

  it('a restart\'s recovery asks for its room before it counts an attempt', () => {
    const recover = read('src/core/session-auto-recover.ts')
    expect(recover.indexOf('this.deps.takeRoom(sid)')).toBeGreaterThan(0)
    expect(recover.indexOf('this.deps.takeRoom(sid)')).toBeLessThan(recover.indexOf('deps.noteAttempt(sid, attempts,'))
  })
})
