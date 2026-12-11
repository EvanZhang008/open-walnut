/**
 * An e2e test waits for a session to finish with untilSessionSettled (tests/helpers/session-settled.ts),
 * never on the row's process_status alone.
 *
 * The bug (2026-12-11, tests/e2e/plugin-job-send-sender-e2e.test.ts): a test sent a message to an
 * idle session and waited for `process_status` to match /idle|stopped/. The send had only queued the
 * message, the row still read `idle` from the turn before, so the wait returned at once and the next
 * test's task_start hit the session while its new turn was starting (409 session_exists). About 30
 * files waited the same way; they failed only on a loaded host. A session is settled once its row
 * reads idle or stopped AND its queue holds no row it still has to answer: the helper checks both.
 *
 * The scan: every `vi.waitFor(` and `expect.poll(` call in a file under tests/e2e/ (the Playwright
 * specs in tests/e2e/browser/ excluded: they use neither) whose body reads `process_status` and
 * tests it for a settled value: idle (alone or as /idle|stopped/) or "not running". A site that checks the status alone
 * on purpose is listed in KEPT below with its reason, as its file and the exact trimmed line that reads
 * process_status; an entry that matches no site fails, so the list only shrinks.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

interface Kept { file: string; line: string; why: string }

const KEPT: Kept[] = [
  {
    file: 'tests/e2e/session-folder-gone-e2e.test.ts',
    line: "await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).not.toBe('running'), { timeout: 10_000 })",
    why: 'the message is parked on purpose (its folder is gone) and the check is the status itself: the record must stop claiming to run although nothing was delivered',
  },
]

const WAIT_CALL = /\b(?:vi\.waitFor|expect\.poll)\(/g
// Idle (alone or in /idle|stopped/) or "not running". A wait for 'stopped' alone is a stop's outcome under test, not a turn's end.
const SETTLED_VALUE = /\/\^?\(?idle\b|['"]idle['"]|(?:not\.toBe\(\s*|!==?\s*)['"]running['"]/

/** The text of the call opening at `open` (the index just past its `(`), up to the end of the line it closes on. */
function callSpan(text: string, start: number, open: number): string {
  let depth = 1
  let i = open
  while (depth > 0 && i < text.length && i - start < 4000) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    i++
  }
  const eol = text.indexOf('\n', i)
  return text.slice(start, eol === -1 ? text.length : eol)
}

/** Each wait in one file's text that settles on process_status alone: the trimmed line that reads it. */
export function statusOnlyWaits(text: string): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = []
  for (const m of text.matchAll(WAIT_CALL)) {
    const span = callSpan(text, m.index!, m.index! + m[0].length)
    const at = span.indexOf('process_status')
    if (at === -1 || !SETTLED_VALUE.test(span)) continue
    const offset = m.index! + at
    const lineStart = text.lastIndexOf('\n', offset) + 1
    const lineEnd = text.indexOf('\n', offset)
    out.push({ line: text.slice(0, offset).split('\n').length, text: text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd).trim() })
  }
  return out
}

function e2eFiles(repo: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(repo, full).split(path.sep).join('/')
      if (entry.isDirectory()) { if (rel !== 'tests/e2e/browser') walk(full); continue }
      if (/\.(?:ts|mts|js|mjs)$/.test(entry.name)) out.push(rel)
    }
  }
  walk(path.join(repo, 'tests/e2e'))
  return out.sort()
}

describe('e2e session waits use untilSessionSettled', () => {
  it('finds a wait written the old way', () => {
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

  it('leaves the helper and waits for other states alone', () => {
    expect(statusOnlyWaits('  await untilSessionSettled(sid, { timeout: 30_000 })')).toEqual([])
    expect(statusOnlyWaits("await vi.waitFor(async () => { expect((await getSessionByClaudeId(sid))?.process_status).toBe('running') }, { timeout: 5000 })")).toEqual([])
    expect(statusOnlyWaits("await expect.poll(async () => (await getSessionsForTask(id))[0]?.process_status, { timeout: 30_000 }).toBe('error')")).toEqual([])
    // A stop's outcome under test, not a turn's end.
    expect(statusOnlyWaits("await vi.waitFor(async () => { expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped') }, { timeout: 5000 })")).toEqual([])
    expect(statusOnlyWaits("await vi.waitFor(async () => expect((await getQueue(sid)).map((m) => m.status)).toEqual(['idle']))")).toEqual([])
  })

  it('no e2e file waits on process_status alone, outside the kept sites', () => {
    const repo = path.resolve(__dirname, '../..')
    const found: string[] = []
    const seen = new Set<Kept>()
    for (const file of e2eFiles(repo)) {
      for (const site of statusOnlyWaits(fs.readFileSync(path.join(repo, file), 'utf8'))) {
        const kept = KEPT.find((k) => k.file === file && k.line === site.text)
        if (kept) seen.add(kept)
        else found.push(`${file}:${site.line}: ${site.text}`)
      }
    }
    expect(found, 'wait with untilSessionSettled(sid) from tests/helpers/session-settled.ts: a session that reads idle may still hold a queued message it has not answered').toEqual([])
    expect(KEPT.filter((k) => !seen.has(k)).map((k) => `${k.file}: ${k.line}`), 'stale KEPT entries: remove them').toEqual([])
  })
})
