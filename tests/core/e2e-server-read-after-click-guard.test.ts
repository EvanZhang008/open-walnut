/**
 * A browser spec never reads the server once, right after a UI action, to check what that action
 * wrote, with only UI expectations in between. The web app draws most writes at once and sends
 * them after (an optimistic update: useTasks `update` sets the row, then PATCHes), so the UI line
 * the spec waited for proves nothing about the server: under load the read beats the write and
 * gets the old value (2026-12-11: background-section.spec.ts read `background_at` right after
 * "Take out of Background" and still got the old timestamp on a loaded host).
 *
 * Wait for the write itself: `page.waitForResponse` on the page's own request, set up before the
 * action and awaited before the read, or `expect.poll` on the server's state.
 *
 * The scan, per spec file under tests/e2e/browser: after a line with a Playwright UI action
 * (click, fill, press, selectOption, check, a drag, a mouse up, a key), the lines that follow
 * are skipped while they are only `await expect(<locator>)`, a `const` that builds a locator, a
 * comment or blank; the first other line that is a one-shot server read (`request.get(` or a
 * `fetch(` with no write method) whose value an `expect` checks on that line or the 3 after it
 * is a site. A `waitForResponse`, an `expect.poll`/`toPass`, a reload or goto, or any other
 * statement ends the window. Sites that are right as they are (the UI line is drawn only after
 * the write's answer, the action writes nothing to what is read, the read checks that nothing
 * changed) are listed in e2e-server-read-after-click-allowlist.ts with a reason. The list only
 * shrinks: an entry that no longer matches a site must go.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { SERVER_READ_AFTER_CLICK_ALLOWLIST } from './e2e-server-read-after-click-allowlist.js'

const ACTION = /\.(?:click|dblclick|fill|press|pressSequentially|type|selectOption|check|uncheck|setChecked|dragTo|tap|setInputFiles)\(|\bmouse\.(?:up|click|dblclick)\(|\bkeyboard\.(?:press|type|insertText)\(/
const READ = /\brequest\.get\(|\bfetch\(/
const WRITE_READ = /method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]|\bfinally\b/
const SYNC = /waitForResponse|expect\.poll\(|\.toPass\(|waitForEvent\(|\breload\(|\bgoto\(|^\s*(?:test|it)(?:\.\w+)?\(|^\s*\}\)\s*$/
/** Lines that keep the window open: a UI expectation, a locator built, a comment, a blank. */
const QUIET = /^\s*(?:\/\/.*|\*.*|await expect(?:\.soft)?\((?!.*request\.).*|const \w+ = (?:page|panel|\w+)\.(?:locator|getBy\w+)\(.*|)$/
const EXPECT = /\bexpect(?:\.soft)?\(/

/** Each site in one spec's text: the line of the read and its trimmed text. */
export function serverReadAfterClickSites(text: string): Array<{ line: number; read: string }> {
  const lines = text.split('\n')
  const sites: Array<{ line: number; read: string }> = []
  let open = false
  let poll = false
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    // A multi-line expect.poll / toPass body is a wait on the server: it ends the window.
    if (/expect\.poll\(|\.toPass\(/.test(l) && !/\)\.(?:not\.)?to\w+\(/.test(l.split('expect.poll(')[1] ?? '')) poll = true
    if (poll) {
      if (/^\s*\}[^{]*\)\.(?:not\.)?to\w+/.test(l)) poll = false
      open = false
      continue
    }
    if (SYNC.test(l)) { open = false; continue }
    const isRead = READ.test(l) && !WRITE_READ.test(l)
    if (isRead && open && !ACTION.test(l) && (EXPECT.test(l) || lines.slice(i + 1, i + 4).some((n) => EXPECT.test(n)))) {
      sites.push({ line: i + 1, read: l.trim() })
      open = false
      continue
    }
    if (ACTION.test(l) && !isRead) { open = true; continue }
    if (!QUIET.test(l)) open = false
  }
  return sites
}

describe('a browser spec reads the server after a click only once the write landed', () => {
  it('finds the shape', () => {
    const racy = [
      "  await out.click()",
      "  await expect(page.locator('.row')).toHaveCount(0)",
      "  expect((await (await page.request.get(`/api/tasks/${id}`)).json()).task.background_at).toBeFalsy()",
    ].join('\n')
    expect(serverReadAfterClickSites(racy).map((s) => s.line)).toEqual([3])
    const twoLine = "await sw.click()\nconst res = await request.get('/api/config')\nexpect((await res.json()).on).toBe(true)"
    expect(serverReadAfterClickSites(twoLine).map((s) => s.line)).toEqual([2])
    // Waiting for the page's own write, or polling the server, closes the window.
    const waited = "const saved = page.waitForResponse((r) => r.request().method() === 'PATCH')\nawait out.click()\nawait saved\nexpect((await (await page.request.get('/x')).json()).a).toBe(1)"
    expect(serverReadAfterClickSites(waited)).toEqual([])
    const polled = "await out.click()\nawait expect.poll(async () => (await (await request.get('/x')).json()).a).toBe(1)\nexpect((await (await request.get('/x')).json()).b).toBe(2)"
    expect(serverReadAfterClickSites(polled)).toEqual([])
    const multiPoll = "await out.click()\nawait expect.poll(async () => {\n  const r = await request.get('/x')\n  return (await r.json()).a\n}).toBe(1)"
    expect(serverReadAfterClickSites(multiPoll)).toEqual([])
    // A cleanup write and a read nobody checks are not reads of what the click wrote.
    expect(serverReadAfterClickSites("await b.click()\n} finally { await fetch(`${API}/x`, { method: 'DELETE' }) }")).toEqual([])
    expect(serverReadAfterClickSites("await b.click()\nawait request.get('/warm')\nfoo()\nbar()\nbaz()\nexpect(1).toBe(1)")).toEqual([])
    // Another statement between them ends the window (a helper may wait on its own).
    expect(serverReadAfterClickSites("await b.click()\nawait settle(page)\nexpect((await (await request.get('/x')).json()).a).toBe(1)")).toEqual([])
  })

  it('no spec reads the server right after a UI action without waiting for the write', () => {
    const repo = path.resolve(__dirname, '../..')
    const dir = path.join(repo, 'tests/e2e/browser')
    const allowed = new Map<string, number>()
    const key = (file: string, read: string) => `${file}\t${read}`
    for (const entry of SERVER_READ_AFTER_CLICK_ALLOWLIST) {
      expect(entry.reason.trim().length, `reason for ${entry.file}: ${entry.read}`).toBeGreaterThanOrEqual(10)
      allowed.set(key(entry.file, entry.read), (allowed.get(key(entry.file, entry.read)) ?? 0) + 1)
    }
    const offenders: string[] = []
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.spec.ts')).sort()) {
      const file = `tests/e2e/browser/${name}`
      for (const site of serverReadAfterClickSites(fs.readFileSync(path.join(dir, name), 'utf8'))) {
        const k = key(file, site.read)
        const left = allowed.get(k) ?? 0
        if (left > 0) allowed.set(k, left - 1)
        else offenders.push(`${file}:${site.line}  ${site.read}`)
      }
    }
    expect(offenders, 'the UI line drawn after a click does not mean the server has the write: wait for the page\'s '
      + 'own request (page.waitForResponse set up before the click, awaited before the read) or expect.poll the '
      + 'server; a read that is right as it is goes in e2e-server-read-after-click-allowlist.ts with its reason').toEqual([])
    const stale = [...allowed].filter(([, n]) => n > 0).map(([k, n]) => `${k.replace('\t', ': ')} (x${n})`)
    expect(stale, 'these allowlist entries match no site any more: remove them').toEqual([])
  })
})
