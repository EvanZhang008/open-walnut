/**
 * The stopping leader's notice to its hosts' daemons is the stop's first awaited step, and it waits
 * for their answers (src/web/server.ts stopServer, src/core/leader/stop-notice.ts).
 *
 * The class: a planned restart's notice that does not reach a host, so its sessions' calls that need
 * the leader are answered `needs_leader`, marked final, for the seconds the server is away. Members so
 * far: 2026-11-30, no notice at all; 2026-12-06, a notice sent unawaited at the stop's entry, beside
 * the stop of the daemon run in the server's process: that stop ends the host network program
 * (providers/net-core.ts) whose loopback ports carry every `transport: net` host link, so the links
 * closed 1 to 10 ms after the signal (one host got no notice for 21 hours of deploys, three calls failed).
 *
 * This guard fails when the notice is no longer awaited or is made conditional, when any awaited or
 * started work of the stop is put before it, when what may close a daemon link (the in-process
 * daemon's stop first of all) moves ahead of it, when its step's budget no longer covers the wait for
 * the answers, when a link's notice no longer has a bound of its own, or when another place starts
 * sending it. It reads text: what a link really sees is tests/e2e/leader-stop-notice-e2e.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const REPO = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8')

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
}

/** `export async function <name>(` or `async function <name>(` up to the first line that closes it at column 0. */
function topLevelFunction(text: string, name: string): string {
  const start = text.search(new RegExp(`(?:export )?async function ${name}\\(`))
  expect(start, `${name} not found`).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n}\n', start))
}

// At the stop's own level (two spaces): never inside a condition.
const NOTICE_STEP = "\n  await shutdownStep('leader stop notice'"
/** What ends or may end a daemon link in a stop: each must come after the notice's answers. */
const MAY_CLOSE_A_LINK = ['stopInProcessDaemon(', 'disconnectAllDaemons(', 'closeAllDaemonTunnels(', 'sessionRunner.destroy(', 'stopFeatureNodes(', 'stopHostSessions(']

/** What is wrong with a stop's body, as text; empty when the notice is its first awaited step. */
function problems(body: string): string[] {
  const out: string[] = []
  const notice = body.indexOf(NOTICE_STEP)
  if (notice < 0) return ['the stop does not await a "leader stop notice" step']
  // The steps of a server that leads start at the second beginShutdownSteps (the first is a handed-over standby's, which returns).
  const begins = [...body.matchAll(/beginShutdownSteps\(/g)].map((m) => m.index!)
  const begin = begins.filter((at) => at < notice).pop()
  if (begin === undefined) return ['the notice runs before the steps began (no bail names it)']
  const between = body.slice(begin, notice)
  if (/\bawait\b/.test(between)) out.push('something is awaited between the steps\' start and the notice')
  if (/shutdownStep\(/.test(between)) out.push('another step runs before the notice')
  if (/\bimport\(/.test(between)) out.push('work is started between the steps\' start and the notice')
  // Before the steps began: the stop's entry. Its standby branch aside, nothing there is awaited or may close a link.
  const standby = body.indexOf('if (handedOverServer) {')
  const standbyEnd = standby < 0 ? -1 : body.indexOf('\n  }\n', standby)
  const entry = standby < 0 ? body.slice(0, begin) : body.slice(0, standby) + body.slice(standbyEnd, begin)
  if (/\bawait\b/.test(entry)) out.push('the stop awaits something at its entry, before the notice')
  for (const name of MAY_CLOSE_A_LINK) {
    const at = body.indexOf(name)
    if (at >= 0 && at < notice && !(standby >= 0 && at > standby && at < standbyEnd)) out.push(`${name} runs before the notice`)
  }
  return out
}

describe('the stopping leader\'s notice is the stop\'s first awaited step', () => {
  const server = stripComments(read('src/web/server.ts'))
  const body = topLevelFunction(server, 'stopServer')
  const helper = topLevelFunction(server, 'noticeHostsOfThisRestart')
  const gate = stripComments(read('src/core/leader/stop-notice.ts'))
  const link = stripComments(read('src/providers/daemon-connection.ts'))

  it('nothing of the stop that is awaited, started or may close a daemon link comes before it', () => {
    expect(problems(body)).toEqual([])
    // Each of these is really in the stop, after the notice (a renamed one must be renamed here too).
    for (const name of ['stopInProcessDaemon(', 'sessionRunner.destroy(', 'stopFeatureNodes(']) {
      expect(body.indexOf(name), name).toBeGreaterThan(body.indexOf(NOTICE_STEP))
    }
  })

  it('the step waits for the answers: the gate is awaited, and its budget covers the wait', () => {
    expect(body).toMatch(/await shutdownStep\('leader stop notice', \(\) => noticeHostsOfThisRestart\(opts\.reason\), \{ budgetMs: [\d_]+ \}\)/)
    expect(helper).toMatch(/await noticeHostsOfRestart\(/)
    expect(helper).toMatch(/noticeLeaderStoppingToAllHosts\(STOP_NOTICE_ACK_MS\)/)
    const budget = Number(/'leader stop notice'[^\n]*budgetMs: ([\d_]+)/.exec(body)![1]!.replace(/_/g, ''))
    const ack = Number(/export const STOP_NOTICE_ACK_MS = ([\d_]+)/.exec(gate)![1]!.replace(/_/g, ''))
    expect(ack).toBeGreaterThan(0)
    expect(budget).toBeGreaterThan(ack)
    // The steps share 5 s (a 7 s bail less its reserve): the notice never takes more than 1.5 s of it.
    expect(budget).toBeLessThanOrEqual(1_500)
  })

  it('each link\'s notice is a command whose answer is awaited, and all links are asked at once', () => {
    const at = link.indexOf('async noticeLeaderStopping(')
    expect(at).toBeGreaterThanOrEqual(0)
    const one = link.slice(at, link.indexOf('\n  }\n', at))
    expect(one).toMatch(/stopNoticeGoesOn\(/)
    expect(one).toMatch(/await this\.send\(LEADER_STOPPING_COMMAND, \{\}, timeoutMs\)/)
    // The rule's four inputs are wired, the own-sessions link's among them (a replica's link that pushes no leader state).
    for (const input of ['connected: this._connected', 'pushesNoLeaderState: this.pushesNoLeaderState', 'takesNotice: this.hasCapability(LEADER_STOP_NOTICE_CAPABILITY)', 'inProcess: isInProcessDaemonSocket(this.ws)']) {
      expect(one, input).toContain(input)
    }
    const from = link.indexOf('export async function noticeLeaderStoppingToAllHosts(')
    const all = link.slice(from, link.indexOf('\n}\n', from))
    expect(all).toMatch(/await Promise\.all\(\[\.\.\.new Set\(connectionPool\.values\(\)\)\]/)
    // Each link is given up after the wait whatever its send waits on (a send's timer starts after the link's gates).
    expect(all).toMatch(/setTimeout\(\(\) => resolve\('unanswered'\), timeoutMs\)/)
    expect(all).toMatch(/Promise\.race\(\[conn\.noticeLeaderStopping\(timeoutMs\)/)
  })

  it('the notice goes out through the restart gate only: nothing else in src/ sends it', () => {
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) walk(rel)
        else if (rel.endsWith('.ts') && stripComments(read(rel)).includes('noticeLeaderStoppingToAllHosts(')) callers.push(rel)
      }
    }
    walk('src')
    // Its definition, and the one call the gate makes from stopServer's step.
    expect(callers.sort()).toEqual(['src/providers/daemon-connection.ts', 'src/web/server.ts'])
    expect(server.match(/noticeLeaderStoppingToAllHosts\(/g)).toHaveLength(1)
    expect(server.match(/noticeHostsOfThisRestart\(/g)).toHaveLength(2)
  })

  it('the scan finds a notice that is not awaited, one that follows other work, and a link closed first', () => {
    const good = `
  markServerStopping()
  if (handedOverServer) {
    beginShutdownSteps({})
    await shutdownStep('handed-over standby', () => s.close())
    return
  }
  closeDaemonDials()
  beginShutdownSteps({ bailMs: opts.bailMs })
  await shutdownStep('leader stop notice', () => noticeHostsOfThisRestart(opts.reason), { budgetMs: 1_500 })
  const inProcessStop = import('x').then((m) => m.stopInProcessDaemon('r'))
  await shutdownStep('feature nodes', async () => stopFeatureNodes())
`
    expect(problems(good)).toEqual([])
    expect(problems(good.replace("await shutdownStep('leader stop notice'", "void shutdownStep('leader stop notice'"))).toEqual(['the stop does not await a "leader stop notice" step'])
    const late = good.replace(/\n {2}await shutdownStep\('leader stop notice'[^\n]*/, '').replace("  await shutdownStep('feature nodes'", "  await shutdownStep('leader stop notice', () => noticeHostsOfThisRestart(opts.reason), { budgetMs: 1_500 })\n  await shutdownStep('feature nodes'")
    expect(problems(late)).toEqual(expect.arrayContaining(['work is started between the steps\' start and the notice', 'stopInProcessDaemon( runs before the notice']))
    const stepFirst = good.replace("  await shutdownStep('leader stop notice'", "  await shutdownStep('solo send ledger', () => close())\n  await shutdownStep('leader stop notice'")
    expect(problems(stepFirst)).toEqual(expect.arrayContaining(['another step runs before the notice']))
    const conditional = good.replace("  await shutdownStep('leader stop notice'", "  if (leads) await shutdownStep('leader stop notice'")
    expect(problems(conditional)).toEqual(['the stop does not await a "leader stop notice" step'])
    const entryAwait = good.replace('  closeDaemonDials()', '  await disconnectAllDaemons()')
    expect(problems(entryAwait)).toEqual(expect.arrayContaining(['the stop awaits something at its entry, before the notice', 'disconnectAllDaemons( runs before the notice']))
  })
})
