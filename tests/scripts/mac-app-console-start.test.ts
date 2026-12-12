/**
 * The Mac app never holds the console's first paint on a server answer (2026-12-12: after a wake
 * the window showed the launch logo for about 34 s while a stalled server answered slowly).
 *   - attachExistingServer opens the console first and runs the /api/config login-session check
 *     beside it, never before it (it waited up to three asks of 10 s);
 *   - every console load goes through loadConsole, which takes WebKit's cached index.html when the
 *     server's has not committed within a short wait;
 *   - a committed page cancels that fallback.
 * The behaviour of the attach order is replayed in tests/scripts/mac-app-replay.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const swiftMain = fs.readFileSync(path.resolve(__dirname, '../../desktop/main.swift'), 'utf8')
const fn = (start: string, end: string) => swiftMain.slice(swiftMain.indexOf(start), swiftMain.indexOf(end, swiftMain.indexOf(start) + 1))

describe('the Mac app console start', () => {
  it('attaches before it asks the server for its login session', () => {
    const attach = fn('    func attachExistingServer(port: Int) {', '\n    }\n')
    // Past the guard line (which attaches plainly once a launch already replaced a server).
    const opened = attach.indexOf('attachServer(port: port)', attach.indexOf('\n', attach.indexOf('ownSessionWorks')))
    const asked = attach.indexOf('askLoginSession(')
    expect(opened).toBeGreaterThan(0)
    expect(asked).toBeGreaterThan(opened)
    // The answer arrives after the console opened: it must not attach a second time.
    expect(attach.slice(asked)).not.toMatch(/attachServer\(port:/)
  })

  it('every console load in loadWebUI goes through loadConsole', () => {
    const load = fn('    func loadWebUI(', '    func loadConsole(')
    expect(load).not.toMatch(/\.load\(/)
    expect(load.match(/loadConsole\(/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('loadConsole falls back to the cached page within 2 s, and a commit cancels it', () => {
    const consoleLoad = fn('    func loadConsole(', '\n    }\n')
    expect(consoleLoad).toContain('cachePolicy: .returnCacheDataElseLoad')
    expect(consoleLoad).toContain('!self.consoleCommitted')
    const after = Number(/static let cachedStartAfter: TimeInterval = ([\d.]+)/.exec(swiftMain)?.[1])
    expect(after).toBeGreaterThan(0)
    expect(after).toBeLessThanOrEqual(2)
    const commit = fn('    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {', '\n    }\n')
    expect(commit).toContain('consoleCommitted = true')
    expect(commit).toContain('cachedStart?.cancel()')
    // The person's own navigation is never replaced by the cached start.
    expect(fn('    @objc func openSettings() {', '\n    }\n')).toContain('cachedStart?.cancel()')
  })
})
