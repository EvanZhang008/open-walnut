/**
 * An e2e test waits for a session to finish with untilSessionSettled (tests/helpers/session-settled.ts),
 * never on the row's process_status alone.
 *
 * The bug (2026-12-11, tests/e2e/plugin-job-send-sender-e2e.test.ts): a test sent a message to an
 * idle session and waited for `process_status` to match /idle|stopped/. The send had only queued the
 * message, the row still read `idle` from the turn before, so the wait returned at once and the next
 * test's task_start hit the session while its new turn was starting (409 session_exists). About 50
 * waits did the same, through vi.waitFor or a file's own until/waitFor/waitUntil; they failed only
 * on a loaded host. A session is settled once its row reads idle or stopped AND its queue holds no
 * row it still has to answer: the helper checks both.
 *
 * The scan, over tests/e2e/ (its Playwright specs in browser/ excluded) and tests/helpers/:
 * - a call to a waiter: `vi.waitFor`, `expect.poll`, a function the file defines, or a name it imports
 *   from a relative path (a shared helper), whose arguments read `process_status` and test it for a
 *   turn's end: idle (alone, in a list, in any regex, or through a constant of the file) or "not running";
 * - a function the file defines that loops or sleeps (its own poll) and tests process_status that way.
 * A wait for 'stopped' alone is a stop's outcome under test, not a turn's end, and is not counted.
 * A site that reads the status on purpose is listed in KEPT with its reason, as its file and the
 * exact trimmed line that reads process_status; an entry that matches no site fails.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

interface Kept { file: string; line: string; why: string }

const REMOTE = 'reads another server\'s copy of the row (over HTTP or a host\'s process), which the helper, reading this process\'s row and queue, cannot'
const PROJECTION = 'the wait is the subject under test: the record converging to idle from the host\'s snapshot (shadow or enforce), checked against the daemon\'s fold'
const KEPT: Kept[] = [
  {
    file: 'tests/e2e/session-folder-gone-e2e.test.ts',
    line: "await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).not.toBe('running'), { timeout: 10_000 })",
    why: 'the message is parked on purpose (its folder is gone) and the check is the status itself: the record must stop claiming to run although nothing was delivered',
  },
  {
    file: 'tests/e2e/trigger-host-resume-server-e2e.test.ts',
    line: "return r && (r.process_status === 'idle' || r.process_status === 'running') ? r : null",
    why: 'waits for the row to read live again (idle or running) after a server restart, not for a turn to end',
  },
  { file: 'tests/e2e/cloud-host-hop-e2e.test.ts', line: "&& (await macRecord(SID_A)).process_status === 'idle'", why: `${REMOTE}; it checks its own queue row there too` },
  { file: 'tests/e2e/host-judged-session-commands-e2e.test.ts', line: "await waitFor(async () => (await macRow(s))?.process_status === 'idle', 60_000, 'the Mac to read it idle').catch((err) => { throw new Error(say(String(err))) })", why: REMOTE },
  { file: 'tests/e2e/host-judged-session-rewind-e2e.test.ts', line: "await waitFor(async () => (await steps.macRow(s))?.process_status === 'idle', 60_000, 'the Mac to read it idle').catch(steps.fail)", why: `${REMOTE}; the answer itself is awaited just before` },
  { file: 'tests/e2e/host-judged-session-rewind-e2e.test.ts', line: "await waitFor(async () => (await steps.macRow(sid))?.process_status === 'idle', 60_000, 'the Mac to read it idle').catch(steps.fail)", why: `${REMOTE}; the first turn is the only one sent` },
  { file: 'tests/e2e/host-judged-session-pick-e2e.test.ts', line: "await waitFor(async () => (await steps.macRow(s))?.process_status === 'idle', 60_000, 'the Mac to read it idle').catch((err) => about(err, s))", why: `${REMOTE}; the answer itself is awaited just before` },
  { file: 'tests/e2e/host-judged-every-connection-e2e.test.ts', line: "await waitFor(async () => (await hostRow(sid))?.process_status !== 'running', 60_000, 'the interrupted turn to end on the host').catch(fail)", why: REMOTE },
  {
    file: 'tests/e2e/replica-cluster-stopped-session-send-e2e.test.ts',
    line: "return states.every((t) => ['idle', 'running'].includes(String(t?.session_status?.process_status ?? t?.exec_session_status?.process_status ?? ''))) || null",
    why: 'waits for the Mac\'s rows to read live again (idle or running) once it is back, not for a turn to end; the next step is taken by the host, not by those rows',
  },
  { file: 'tests/helpers/away-own-sessions-scene.ts', line: "await rowIs(t.sid, (r) => r.process_status !== 'running', 'the turn to be over')", why: `${REMOTE}; the interrupt was answered just before, and the host's own word of it is what the case checks` },
  { file: 'tests/e2e/session-snapshot-live.test.ts', line: "return r?.process_status === 'idle' ? r : undefined", why: PROJECTION },
  { file: 'tests/e2e/session-snapshot-live.test.ts', line: "if (r?.process_status !== 'idle') return undefined", why: PROJECTION },
  { file: 'tests/e2e/session-snapshot-live.test.ts', line: "if (r?.process_status !== 'running') return undefined", why: 'waits for the second turn to run (it keeps waiting while the row is not running), not for one to end' },
  { file: 'tests/e2e/session-snapshot-live.test.ts', line: "if (current.process_status === 'idle' && current.status_reason === 'snapshot_projection') return current", why: `${PROJECTION}; it pulls a snapshot on every look` },
  { file: 'tests/e2e/session-snapshot-stress.test.ts', line: "return recs.every((r) => r?.process_status === 'idle') ? true : undefined", why: PROJECTION },
  { file: 'tests/e2e/session-snapshot-stress.test.ts', line: "return r?.process_status === 'idle' ? r : undefined", why: PROJECTION },
]

// A test (not a write) for idle, alone or among other states, or for "not running": `=== 'idle'`,
// `.toBe('idle')`, any regex with idle as a word (`/idle|stopped/`, `/^(?:stopped|idle)$/`),
// `['idle', 'stopped'].includes(...)`, `expect(['idle', ...]).toContain(...)`, `!== 'running'`,
// `.not.toEqual('running')`, or a constant of the file holding one of those values. A wait for
// 'stopped' alone is a stop's outcome under test, not a turn's end.
const IDLE_LIST = String.raw`\[[^\]\n]*['"]idle['"][^\]\n]*\]`
const IDLE_RE = String.raw`\/(?:[^\/\n\\]|\\.)*\bidle\b(?:[^\/\n\\]|\\.)*\/[a-z]*`
const IDLE_SET = String.raw`new Set(?:<[^>\n]*>)?\(\s*${IDLE_LIST}\s*\)`
const SETTLED_FORMS = [
  String.raw`[!=]==?\s*['"]idle['"]`,
  String.raw`['"]idle['"]\s*[!=]==?`,
  String.raw`\.to(?:Be|Equal|StrictEqual)\(\s*['"]idle['"]`,
  String.raw`\.toMatch\(\s*${IDLE_RE}`,
  String.raw`${IDLE_RE}\.test\(`,
  String.raw`${IDLE_LIST}\s*\.(?:includes|indexOf)\(`,
  String.raw`${IDLE_SET}\.has\(`,
  String.raw`${IDLE_LIST}\s*\)\s*\.toContain\(`,
  String.raw`\.toBeOneOf\(\s*${IDLE_LIST}`,
  String.raw`not\.to(?:Be|Equal|StrictEqual)\(\s*['"]running['"]`,
  String.raw`!==?\s*['"]running['"]`,
  String.raw`['"]running['"]\s*!==?`,
]
// A constant whose value is one of those (`const DONE = 'idle'`, `const ENDED = ['idle', 'stopped'] as const`),
// and the helper's own list when a file imports it to test the status by hand.
const IDLE_CONST = new RegExp(String.raw`\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:['"]idle['"]|${IDLE_LIST}|${IDLE_RE}|${IDLE_SET})`, 'g')
const HELPER_LIST = /\bSETTLED_PROCESS_STATUSES(?:\s+as\s+([A-Za-z_$][\w$]*))?/g

/** The test for a turn's end in one file: the forms above, and each constant of the file that holds one. */
export function settledValue(text: string): RegExp {
  const names = new Set<string>()
  for (const m of text.matchAll(IDLE_CONST)) names.add(m[1]!)
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]*)['"]/g)) {
    for (const h of m[1]!.matchAll(HELPER_LIST)) names.add(h[1] ?? 'SETTLED_PROCESS_STATUSES')
  }
  const forms = [...SETTLED_FORMS]
  for (const n of names) {
    const name = n.replace(/\$/g, '\\$')
    forms.push(
      String.raw`[!=]==?\s*${name}\b`, String.raw`(?<![\w$.])${name}\s*[!=]==?`,
      String.raw`\.to(?:Be|Equal|StrictEqual|Match|BeOneOf)\(\s*${name}\b`,
      String.raw`(?<![\w$.])${name}\.(?:includes|indexOf|has|test)\(`,
      String.raw`(?<![\w$.])${name}\s*\)\s*\.toContain\(`,
    )
  }
  return new RegExp(forms.join('|'))
}
const OWN_POLL = /\bwhile\s*\(|\bfor\s*\(\s*;\s*;|\bsetTimeout\(|\bsetInterval\(|\b(?:sleep|delay)\(/
const HELPER = 'untilSessionSettled'

/** The text with its comments blanked (lines kept), so a comment quoting the old way is not a site. */
function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, (c) => ' '.repeat(c.length))
}

/** The index just past the bracket that closes the one opening before `from`, or -1. */
function closeOf(text: string, from: number, open: string, close: string): number {
  let depth = 1
  for (let i = from; i < text.length && i - from < 6000; i++) {
    if (text[i] === open) depth++
    else if (text[i] === close && --depth === 0) return i + 1
  }
  return -1
}

/** The names a file defines as functions, and those it imports from a relative path. */
export function waiterNames(text: string): Set<string> {
  const names = new Set<string>()
  for (const m of text.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*[<(]/g)) names.add(m[1]!)
  for (const m of text.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/g)) names.add(m[1]!)
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]*)['"]/g)) {
    for (const part of m[1]!.split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()!.trim()
      if (name) names.add(name)
    }
  }
  names.delete(HELPER)
  return names
}

/** Each wait in one file's text that settles on process_status alone: the line that reads it, trimmed. */
export function statusOnlyWaits(source: string): Array<{ line: number; text: string }> {
  const text = withoutComments(source)
  const lines = source.split('\n')
  const hits = new Map<number, string>()
  const settled = settledValue(text)
  const note = (span: string, spanAt: number): void => {
    if (!settled.test(span)) return
    for (const m of span.matchAll(/process_status/g)) {
      const line = text.slice(0, spanAt + m.index!).split('\n').length
      // The line that reads it and tests it, else the first that reads it.
      if (settled.test(lines[line - 1]!) || ![...hits.keys()].some((l) => l >= line - 3 && l <= line)) {
        hits.set(line, lines[line - 1]!.trim())
        if (settled.test(lines[line - 1]!)) return
      }
    }
  }
  const names = waiterNames(text)
  const call = /(?<![\w$.])(vi\.waitFor|expect\.poll|[A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\(/g
  for (const m of text.matchAll(call)) {
    const name = m[1]!
    if (name !== 'vi.waitFor' && name !== 'expect.poll' && !names.has(name)) continue
    // A definition `function name(` is not a call.
    if (/\bfunction\s*$/.test(text.slice(Math.max(0, m.index! - 12), m.index!))) continue
    const open = m.index! + m[0].length
    const end = closeOf(text, open, '(', ')')
    if (end === -1) continue
    // expect.poll(fn).toBe(x): the value it waits for follows the call.
    const eol = text.indexOf('\n', end)
    const tail = name === 'expect.poll' ? text.slice(end, eol === -1 ? text.length : eol) : ''
    const span = text.slice(open, end) + tail
    if (span.includes('process_status')) note(span, open)
  }
  // A function of the file's own that polls: its body loops or sleeps and tests the status.
  const named = /\bfunction\s+[A-Za-z_$][\w$]*\s*(?:<[^()]*>)?\([^)]*\)[^{;]*\{|\b(?:const|let)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=>\s*\{/g
  for (const m of text.matchAll(named)) {
    const open = m.index! + m[0].length
    const end = closeOf(text, open, '{', '}')
    if (end === -1) continue
    const body = text.slice(open, end)
    if (body.includes('process_status') && OWN_POLL.test(body) && !body.includes(`${HELPER}(`)) note(body, open)
  }
  return [...hits].sort((a, b) => a[0] - b[0]).map(([line, t]) => ({ line, text: t }))
}

function scannedFiles(repo: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(repo, full).split(path.sep).join('/')
      if (entry.isDirectory()) { if (rel !== 'tests/e2e/browser' && entry.name !== 'node_modules') walk(full); continue }
      if (/\.(?:ts|mts|js|mjs)$/.test(entry.name) && rel !== 'tests/helpers/session-settled.ts') out.push(rel)
    }
  }
  walk(path.join(repo, 'tests/e2e'))
  walk(path.join(repo, 'tests/helpers'))
  return out.sort()
}

describe('e2e session waits use untilSessionSettled', () => {
  it('finds a wait written the old way through vi.waitFor or expect.poll', () => {
    const oneLine = "  await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/), { timeout: 20_000 })"
    expect(statusOnlyWaits(oneLine)).toEqual([{ line: 1, text: oneLine.trim() }])
    const multiLine = [
      'async function idle(sid: string) {',
      '  await vi.waitFor(async () => {',
      "    expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/)",
      '  }, { timeout: 20_000 })',
      '}',
    ].join('\n')
    expect(statusOnlyWaits(multiLine)).toEqual([{ line: 3, text: "expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/)" }])
    expect(statusOnlyWaits("await vi.waitFor(async () => { expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle') })")).toHaveLength(1)
    expect(statusOnlyWaits("await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).not.toBe('running'))")).toHaveLength(1)
    expect(statusOnlyWaits("await expect.poll(async () => (await getSessionByClaudeId(sid))?.process_status, { timeout: 5_000 }).toBe('idle')")).toHaveLength(1)
    expect(statusOnlyWaits("await expect.poll(async () => (await getQueue(sid)).length === 0 && (await getSessionByClaudeId(sid))?.process_status !== 'running').toBe(true)")).toHaveLength(1)
  })

  it('finds a wait through a helper the file defines or imports from a relative path', () => {
    const until = [
      'async function until<T>(what: string, probe: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 30_000): Promise<T> {',
      '  const deadline = Date.now() + timeoutMs',
      '  let v = await probe()',
      '  while (!ok(v) && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 100)); v = await probe() }',
      '  return v',
      '}',
      "  await until('idle again', () => getSessionByClaudeId(sid), (r) => r?.process_status === 'idle')",
    ].join('\n')
    expect(statusOnlyWaits(until)).toEqual([{ line: 7, text: "await until('idle again', () => getSessionByClaudeId(sid), (r) => r?.process_status === 'idle')" }])
    const arrow = [
      'const waitUntil = async (pred: () => Promise<boolean>, ms: number) => { /* polls */ }',
      "await waitUntil(async () => (await getSessionByClaudeId(sid))?.process_status !== 'running', 10000)",
    ].join('\n')
    expect(statusOnlyWaits(arrow)).toHaveLength(1)
    const imported = [
      "import { waitFor as eventually } from '../helpers/wait.js'",
      'await eventually(async () => {',
      '  const r = await getSessionByClaudeId(sid)',
      "  return r?.process_status === 'idle' ? r : undefined",
      '}, 15_000)',
    ].join('\n')
    expect(statusOnlyWaits(imported)).toEqual([{ line: 4, text: "return r?.process_status === 'idle' ? r : undefined" }])
    // A name from a package is not the file's: its call is not read as a wait.
    expect(statusOnlyWaits("import { pollUntil } from 'some-package'\nawait pollUntil(async () => (await getSessionByClaudeId(sid))?.process_status === 'idle')")).toEqual([])
  })

  it('finds a test for idle written as a list, any regex, a constant, or not equal to running', () => {
    const wait = (test: string) => `await vi.waitFor(async () => { const r = await getSessionByClaudeId(sid); ${test} })`
    expect(statusOnlyWaits(wait("expect(['idle', 'stopped'].includes(r!.process_status)).toBe(true)"))).toHaveLength(1)
    expect(statusOnlyWaits(wait("expect(['stopped', 'idle']).toContain(r?.process_status)"))).toHaveLength(1)
    expect(statusOnlyWaits(wait('expect(r?.process_status).toMatch(/stopped|idle/)'))).toHaveLength(1)
    expect(statusOnlyWaits(wait('expect(r?.process_status).toMatch(/^(?:idle|stopped)$/)'))).toHaveLength(1)
    expect(statusOnlyWaits(wait('expect(r?.process_status).toMatch(/(?:idle)/)'))).toHaveLength(1)
    expect(statusOnlyWaits(wait('expect(/^(idle|stopped)$/.test(r?.process_status ?? "")).toBe(true)'))).toHaveLength(1)
    expect(statusOnlyWaits(wait("expect(r?.process_status).not.toEqual('running')"))).toHaveLength(1)
    expect(statusOnlyWaits(wait("expect('running' !== r?.process_status).toBe(true)"))).toHaveLength(1)
    // The value kept in a constant of the file, as a string, a list or a Set.
    expect(statusOnlyWaits(`const DONE = 'idle'\n${wait('expect(r?.process_status).toBe(DONE)')}`)).toHaveLength(1)
    expect(statusOnlyWaits(`const ENDED: readonly string[] = ['idle', 'stopped'] as const\n${wait('expect(ENDED.includes(r!.process_status)).toBe(true)')}`)).toHaveLength(1)
    expect(statusOnlyWaits(`const ENDED = new Set(['idle', 'stopped'])\n${wait('expect(ENDED.has(r!.process_status)).toBe(true)')}`)).toHaveLength(1)
    expect(statusOnlyWaits(`import { SETTLED_PROCESS_STATUSES as ENDED } from '../helpers/session-settled.js'\n${wait('expect(ENDED).toContain(r?.process_status)')}`)).toHaveLength(1)
    // A constant of another state, and a list without idle, are not a turn's end.
    expect(statusOnlyWaits(`const GONE = 'stopped'\n${wait('expect(r?.process_status).toBe(GONE)')}`)).toEqual([])
    expect(statusOnlyWaits(wait("expect(['stopped', 'error'].includes(r!.process_status)).toBe(true)"))).toEqual([])
    expect(statusOnlyWaits(wait('expect(r?.process_status).toMatch(/stopped|error/)'))).toEqual([])
  })

  it('finds a helper of the file that polls the status itself', () => {
    const loop = [
      'async function waitIdle(sid: string): Promise<void> {',
      '  for (;;) {',
      "    if ((await getSessionByClaudeId(sid))?.process_status === 'idle') return",
      '    await new Promise((r) => setTimeout(r, 50))',
      '  }',
      '}',
    ].join('\n')
    expect(statusOnlyWaits(loop)).toEqual([{ line: 3, text: "if ((await getSessionByClaudeId(sid))?.process_status === 'idle') return" }])
  })

  it('leaves the helper, plain assertions, comments and waits for other states alone', () => {
    expect(statusOnlyWaits('  await untilSessionSettled(sid, { timeout: 30_000 })')).toEqual([])
    expect(statusOnlyWaits("await vi.waitFor(async () => { expect((await getSessionByClaudeId(sid))?.process_status).toBe('running') }, { timeout: 5000 })")).toEqual([])
    expect(statusOnlyWaits("await expect.poll(async () => (await getSessionsForTask(id))[0]?.process_status, { timeout: 30_000 }).toBe('error')")).toEqual([])
    expect(statusOnlyWaits("await vi.waitFor(async () => expect((await getQueue(sid)).map((m) => m.status)).toEqual(['idle']))")).toEqual([])
    // A stop's outcome under test, not a turn's end.
    expect(statusOnlyWaits("await vi.waitFor(async () => { expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped') }, { timeout: 5000 })")).toEqual([])
    // A plain assertion on a row a helper of the file reads: no wait.
    expect(statusOnlyWaits("async function macRow(sid: string) { return {} }\nexpect((await macRow(sid))?.process_status).toBe('idle')")).toEqual([])
    // A comment that quotes the old way.
    expect(statusOnlyWaits("/**\n * `vi.waitFor(() => expect(row.process_status).toMatch(/idle|stopped/))` was the old way\n */\n// await vi.waitFor(() => expect(r.process_status).toBe('idle'))")).toEqual([])
    // A wait for the turn to run, not to end.
    expect(statusOnlyWaits("await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status === 'running').toBe(true))")).toEqual([])
    // A write of the status, in a test body that also sleeps.
    expect(statusOnlyWaits("it('x', async () => {\n  await updateSessionRecord(sid, { process_status: 'idle' })\n  await new Promise((r) => setTimeout(r, 10))\n})")).toEqual([])
    // A function that only reads the status, with no poll of its own.
    expect(statusOnlyWaits("function isIdle(r: { process_status: string }) { return r.process_status === 'idle' }")).toEqual([])
  })

  it('no e2e file waits on process_status alone, outside the kept sites', () => {
    const repo = path.resolve(__dirname, '../..')
    const found: string[] = []
    const seen = new Set<Kept>()
    for (const file of scannedFiles(repo)) {
      for (const site of statusOnlyWaits(fs.readFileSync(path.join(repo, file), 'utf8'))) {
        const kept = KEPT.filter((k) => k.file === file && k.line === site.text)
        if (kept.length > 0) kept.forEach((k) => seen.add(k))
        else found.push(`${file}:${site.line}: ${site.text}`)
      }
    }
    expect(found, 'wait with untilSessionSettled(sid) from tests/helpers/session-settled.ts: a session that reads idle may still hold a queued message it has not answered').toEqual([])
    expect(KEPT.filter((k) => !seen.has(k)).map((k) => `${k.file}: ${k.line}`), 'stale KEPT entries: remove them').toEqual([])
  })
})

/**
 * A live status written by hand on a session the file started: the mock CLI's own exit writes `stopped` over it
 * at any moment (tests/helpers/session-settled.ts liveOnceCliGone waits for that exit first).
 */
export function liveOverRunningCli(source: string): string[] {
  const text = withoutComments(source)
  if (!/\bsessionRunner\.startSession\(/.test(text)) return []
  const made = new Set([...text.matchAll(/\bcreateSessionRecord\(\s*([\w.$]+)/g)].map((m) => m[1]!))
  return [...text.matchAll(/\bupdateSessionRecord\(\s*([\w.$]+)\s*,\s*\{\s*process_status:\s*'(?:idle|running)'/g)]
    .filter((m) => !made.has(m[1]!)).map((m) => m[0])
}
/** Files whose own CLI outlives the test, so no exit writes over the status. */
const CLI_STAYS = new Set(['tests/e2e/subtask-notice-delivery.test.ts'])

describe('a live status is written on a started session only once its CLI is gone', () => {
  it('finds a planted one, not one on a row the file made, nor the helper', () => {
    const start = 'const sid = (await sessionRunner.startSession({ taskId })).claudeSessionId\n'
    expect(liveOverRunningCli(`${start}await updateSessionRecord(lead.sid, { process_status: 'idle' })`)).toHaveLength(1)
    expect(liveOverRunningCli(`${start}await createSessionRecord(leadSid, t, 'G')\nawait updateSessionRecord(leadSid, { process_status: 'idle' })`)).toEqual([])
    expect(liveOverRunningCli(`${start}await liveOnceCliGone(lead.sid, 'idle')`)).toEqual([])
  })
  it('no e2e test writes one over a CLI that still runs', () => {
    const dir = path.join(process.cwd(), 'tests/e2e')
    const found = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !CLI_STAYS.has(`tests/e2e/${f}`))
      .flatMap((f) => liveOverRunningCli(fs.readFileSync(path.join(dir, f), 'utf8')).map((site) => `tests/e2e/${f}: ${site}`))
    expect(found, 'use liveOnceCliGone (tests/helpers/session-settled.ts)').toEqual([])
  })
})
