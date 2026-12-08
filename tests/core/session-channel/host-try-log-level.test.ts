/**
 * A try toward a host that fails because no link to it is up (HostRequestNotSent: the request never
 * left this server) is the link's outage, and the try goes again by itself: it is logged at info
 * (hostTryLevel, leader-links.ts), never a warn per try, and it never stops other work.
 *
 * 2026-11-28, the log.spike alarm on "host-run session: its lines did not reach its host; they go
 * again": a Mac in clamshell sleep dark-woke every 10 to 17 minutes, each retry fired before the
 * host's link came back, and each try warned (30 an hour). Its twin, "reconnect redelivery failed":
 * the cancelled-line recovery of a host-judged session called its host 3 ms after the daemon
 * connected, before the server link was up, and its throw skipped every other session's redelivery.
 *
 * The members are enumerated from the source, so a new one fails here:
 *  - every catch, in a file that sends to a host through the leader side, that schedules a retry
 *    and logs a failure, takes its level from hostTryLevel;
 *  - every loop over the sessions with cancelled lines goes through recoverCancelledOf (one
 *    session's failure never stops the rest).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HostRequestNotSent, hostTryLevel } from '../../../src/core/session-channel/leader-links.js'

const SRC = path.resolve(__dirname, '../../../src')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

/** The text of the block that opens at the first `{` at or after `from` (braces balanced). */
function blockAt(text: string, from: number): string {
  const open = text.indexOf('{', from)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(open, i + 1)
  }
  return text.slice(open)
}

const files = walk(SRC).map((f) => ({ f: path.relative(SRC, f), text: fs.readFileSync(f, 'utf8') }))
const HOST_SEND = /\.(sendToHost|startOnHost|interruptOnHost|callHost)\(|startOnHostCatchingUp\(/
const RETRY = /\bscheduleRedeliver\w*\(|\bredeliver\w*\(/

describe('hostTryLevel', () => {
  it('a request that never left is info; any other failure is a warn', () => {
    expect(hostTryLevel(new HostRequestNotSent('devbox', new Error('the host devbox is not connected')))).toBe('info')
    expect(hostTryLevel(new Error('the host did not answer in 60000 ms'))).toBe('warn')
    expect(hostTryLevel('x')).toBe('warn')
  })
})

describe('every retry toward a host logs a link outage at info', () => {
  it('the catches that retry a leader-side host request take their level from hostTryLevel', () => {
    const senders = files.filter(({ f, text }) => HOST_SEND.test(text) && !f.endsWith(path.join('session-channel', 'leader-side.ts')))
    // The known senders, so a lost scan (a renamed method) fails here instead of passing empty.
    expect(senders.map((s) => s.f)).toEqual(expect.arrayContaining([path.join('providers', 'host-judged-send.ts')]))
    const bad: string[] = []
    let retrying = 0
    // A `catch (err) {` statement or a `.catch((err) => {` handler: its block.
    const CATCH = /\bcatch\s*(?:\(\s*\w+\s*\))?\s*\{|\.catch\(\s*\(?\s*\w*\s*(?::\s*unknown)?\s*\)?\s*=>\s*\{/g
    for (const { f, text } of senders) {
      for (const m of text.matchAll(CATCH)) {
        const block = blockAt(text, m.index!)
        const logs = /\blog\.(\w+(\.\w+|\[)|warn\(|error\()/.test(block)
        if (!RETRY.test(block) || !logs) continue
        retrying++
        const bare = block.match(/\blog\.(?:\w+\.)?(warn|error)\(\s*'([^']*)/)
        if (bare) bad.push(`${f}: '${bare[2]}' logs a ${bare[1]} on a try that goes again; take its level from hostTryLevel(err)`)
        else if (!/hostTryLevel\(/.test(block)) bad.push(`${f}: a retrying catch logs without hostTryLevel`)
      }
    }
    expect(retrying).toBeGreaterThan(0)
    expect(bad).toEqual([])
  })

  // 2026-12-08, the log.spike alarm on "status question failed": the Mac's network dropped several
  // times an hour, and every reconcile pass warned once per session on the unreachable host.
  it('every catch around a status or self-report question takes its level from hostTryLevel', () => {
    const ASK = /\.requestTurnCompleteSelfReport\(/g
    const bad: string[] = []
    let asks = 0
    for (const { f, text } of files) {
      if (f.startsWith('providers' + path.sep)) continue
      for (const m of text.matchAll(ASK)) {
        // The body of a function handed on (`ask: (q) => runner.requestTurnCompleteSelfReport(...)`)
        // is caught where that function is called, not by a try around the hand-off.
        if (/=>\s*\(?\s*(?:await\s+)?[\w.]*$/.test(text.slice(Math.max(0, m.index! - 120), m.index!))) continue
        // The innermost `try {` whose block holds the call, and the catch after it.
        let at = m.index!
        let end = -1
        while ((at = text.lastIndexOf('try {', at - 1)) >= 0) {
          const open = text.indexOf('{', at)
          const close = open + blockAt(text, at).length
          if (close > m.index!) { end = close; break }
        }
        if (end < 0) continue
        if (!/^\s*catch\s*(?:\(\s*\w+\s*\))?\s*\{/.test(text.slice(end))) continue
        asks++
        const handler = blockAt(text, end)
        const bare = handler.match(/\blog\.(?:\w+\.)?(warn|error)\(\s*'([^']*)/)
        if (bare) bad.push(`${f}: '${bare[2]}' logs a ${bare[1]} for a question that may never have left; take its level from hostTryLevel(err)`)
      }
    }
    // The known askers, so a lost scan fails here instead of passing empty.
    expect(asks).toBeGreaterThanOrEqual(4)
    expect(bad).toEqual([])
  })

  it('the sessions with cancelled lines are recovered one by one through recoverCancelledOf', () => {
    const loops = files.flatMap(({ f, text }) => [...text.matchAll(/cancelledSessionIds\(\)/g)].map((m) => ({ f, at: m.index! })))
    const outside = loops.filter(({ f, at }) => {
      if (f.endsWith('session-queue-lines.ts')) return false
      const text = files.find((x) => x.f === f)!.text
      const owner = text.lastIndexOf('private async recoverCancelledOf(', at)
      return owner < 0 || blockAt(text, owner).length + owner < at
    })
    expect(loops.length).toBeGreaterThan(0)
    expect(outside).toEqual([])
    const runner = files.find((x) => x.f === path.join('providers', 'claude-code-session.ts'))!.text
    const body = blockAt(runner, runner.indexOf('private async recoverCancelledOf('))
    // One session at a time, each in its own try: a failure never stops the rest.
    expect(body).toMatch(/for \(const sid of await cancelledSessionIds\(\)\) \{\s*try \{/)
    expect(body).toMatch(/hostTryLevel\(err\)/)
    // A session its host judges is recovered on its link, and only there.
    const boot = files.find((x) => x.f === path.join('core', 'session-channel', 'leader-boot.ts'))!.text
    expect(blockAt(boot, boot.indexOf('onLinked: (host) =>'))).toMatch(/recoverCancelledJudgedBy\(host\)/)
    expect([...runner.matchAll(/this\.recoverCancelledOf\((.+), '[\w-]+'\)/g)].map((m) => m[1].trim()).sort()).toEqual([
      '(sid) => recoversCancelled(sid)',
      'async (sid) => recoversCancelled(sid) && cliHostOf(await cancelledRecord(sid)) === hostKey',
      '(sid) => recoversCancelled(sid, host)',
    ].sort())
  })
})
