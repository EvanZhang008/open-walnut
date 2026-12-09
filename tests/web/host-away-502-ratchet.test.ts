/**
 * Every 502 a route that reads through a host answers itself first asks whether its host is away,
 * or is listed with why no host-away error reaches it.
 *
 * 2026-12-09: the history route answered 502 for a read whose request never reached clouddev (its
 * link was reconnecting): the catch asked `err instanceof HostReconnectingError` only, the error
 * was another class, and 26 page reads in two minutes rang the real-use alarm as the route's own
 * server errors. The one test a catch asks is hostAwayAnswer (core/hosts/remote-read-bound.ts; a
 * link failure, a reader's `unreachable` error, a request that never left), or hostAwayKind /
 * sendLinkFailure / handsToAppErrorHandler (web/middleware/link-failure-answer.ts), which the app
 * error handler asks too. The behavior is pinned in tests/web/routes/history-host-away-never-5xx.test.ts;
 * a 503 is classified in tests/web/host-away-503-ratchet.test.ts, a 500 in tests/web/link-failure-answer.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

/** A 502 that no host-away error reaches, by file and words, with why. */
const NOT_HOST_AWAY_502: Record<string, string> = {
  "files.ts|reference search failed": "the host answered the search itself (`ok: false`); a host away is answered 503 above",
  'hosts-net.ts|net_unavailable': "the private network's own setup refused; it reads no session host",
  "leader-switch.ts|the target job's state": "a leader switch's job polls this every 300 ms machine to machine; no page reads it",
  "replicas-status.ts|reply.errorKind": "the host answered the logs read itself (`ok: false`); a host away is answered 503 above",
  'sessions.ts|Session runner is not available': "this machine's own session runner, no host read",
  'sessions.ts|Execution session failed to start': "a start on this machine's runner that failed or timed out, no host read",
}

/** The routes that read through a host (the same test as link-failure-answer.test.ts uses for its 500s). */
const TALKS_TO_HOST = /DaemonConnection|daemon-connection|\bconn\.send\(|boundHostRead|remote-read-bound|core\/hosts\/link/
const SITE_502 = /status\(502\)|\b502\s*,\s*'|status: 502\b/
const ASKS_HOST_AWAY = /hostAwayAnswer\(|hostAwayKind\(|sendLinkFailure\(|handsToAppErrorHandler\(/

/** Source lines with comment-only lines blanked. */
function codeOnly(text: string): string[] {
  return text.split('\n').map((line) => (/^\s*(\/\/|\*|\/\*)/.test(line) ? '' : line))
}

const sites: Array<{ key: string; file: string; line: string; context: string; near: string }> = []
for (const name of fs.readdirSync(path.join(ROOT, 'src/web/routes')).filter((n) => n.endsWith('.ts'))) {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/routes', name), 'utf8')
  if (!TALKS_TO_HOST.test(src)) continue
  const lines = codeOnly(src)
  lines.forEach((line, i) => {
    if (!SITE_502.test(line) || /^\s*status: 502 \| /.test(line)) return
    // What the site's own catch asked before it (from the nearest `catch (` within 120 lines), or
    // the 14 lines before it for a helper that maps an error to its answer.
    let from = Math.max(0, i - 14)
    for (let j = i; j >= Math.max(0, i - 120); j--) {
      if (/\bcatch\s*\(/.test(lines[j]!)) { from = Math.min(from, j); break }
    }
    sites.push({ key: `${name}:${i + 1}`, file: name, line: line.trim(), context: lines.slice(from, i + 1).join('\n'), near: lines.slice(Math.max(0, i - 3), i + 4).join('\n') })
  })
}
/** An exemption names words on the site's own lines (three either side). */
const exemptFor = (site: { file: string; near: string }) => Object.keys(NOT_HOST_AWAY_502).find((k) => {
  const [file, words] = k.split('|')
  return file === site.file && site.near.includes(words!)
})

describe('every 502 a host-reading route answers asks whether the host is away first', () => {
  it('finds the sites', () => {
    // The history route's own three, the find route, the save helper, and the listed ones.
    expect(sites.length).toBeGreaterThanOrEqual(10)
    expect(sites.filter((s) => s.file === 'sessions.ts' && !exemptFor(s)).length).toBeGreaterThanOrEqual(3)
  })

  it.each(sites.map((s) => [s.key, s]))('%s', (_key, site) => {
    if (exemptFor(site)) return
    expect(ASKS_HOST_AWAY.test(site.context),
      `${site.line}: ask hostAwayAnswer(err, host) in its catch first (a host away answers the designed 503 or a stale copy), or list it in NOT_HOST_AWAY_502 with why no host-away error reaches it`).toBe(true)
  })

  it('every exemption still names a real site', () => {
    for (const key of Object.keys(NOT_HOST_AWAY_502)) {
      const [file, words] = key.split('|')
      expect(sites.some((s) => s.file === file && s.near.includes(words!)), key).toBe(true)
    }
  })
})
