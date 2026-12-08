/**
 * A call to a session its host runs waits for the member's own time budget, never only callHost's
 * 60 s default (remote-judged-session.ts OWN_BUDGET_ARG). 2026-12-08, the log.spike alarm on
 * "status question failed": the status question gave a host-run session 3 minutes, the leader's link
 * gave up after 60 s ("the host server did not answer within 60s"), and the answer the host was
 * still waiting for was lost.
 *
 * The members are enumerated from the source, so a new one fails here: every allowlisted member of
 * the session, acp and runner targets (host-calls.ts) whose method takes a time budget parameter is
 * named in OWN_BUDGET_ARG with that parameter's index in `args` and its default. The link never
 * waits less than callHost's own default.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HOST_CALL_ALLOWLIST } from '../../src/core/session-channel/host-calls.js'
import { BUDGET_SLACK_MS, OWN_BUDGET_ARG, RemoteJudgedSession, linkWaitFor, setRemoteJudgedCaller } from '../../src/providers/remote-judged-session.js'

const SRC = path.resolve(__dirname, '../../src/providers')
const read = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8')
const cc = read('claude-code-session.ts')
const runnerAt = cc.indexOf('export class SessionRunner')
/** The class body each target's members are methods of. */
const BODY: Record<'session' | 'acp' | 'runner', string> = {
  session: cc.slice(cc.indexOf('export class ClaudeCodeSession'), runnerAt),
  runner: cc.slice(runnerAt),
  acp: read('acp-session.ts').slice(read('acp-session.ts').indexOf('export class AcpSession')),
}

type Param = { name: string; byDefault?: number }
/** The parameters (name, numeric default) of each definition of `member` in `body` (balanced parentheses). */
function paramsOf(body: string, member: string): Param[][] {
  const out: Param[][] = []
  const def = new RegExp(`\\n\\s+(?:public\\s+|private\\s+|protected\\s+)?(?:async\\s+)?${member}\\s*\\(`, 'g')
  for (const m of body.matchAll(def)) {
    let depth = 0
    let i = m.index! + m[0].length - 1
    const start = i + 1
    for (; i < body.length; i++) {
      if (body[i] === '(') depth++
      else if (body[i] === ')' && --depth === 0) break
    }
    const text = body.slice(start, i)
    // Top-level commas only (a default or a type may hold its own).
    const parts: string[] = []
    let d = 0, from = 0
    for (let j = 0; j < text.length; j++) {
      const c = text[j]
      if ('([{<'.includes(c)) d++
      else if (')]}>'.includes(c)) d--
      else if (c === ',' && d === 0) { parts.push(text.slice(from, j)); from = j + 1 }
    }
    parts.push(text.slice(from))
    out.push(parts.map((p) => p.trim().replace(/^\.\.\./, '')).filter(Boolean).map((p) => {
      const def = p.match(/=\s*([\d_]+)\s*$/)
      return { name: p.split(/[?:=\s]/)[0], ...(def ? { byDefault: Number(def[1].replace(/_/g, '')) } : {}) }
    }))
  }
  return out
}

const BUDGET = /^(timeoutMs|timeout|budgetMs|deadlineMs|waitMs|maxWaitMs)$/

describe('a host call waits for its member\'s own budget', () => {
  it('every allowlisted member with a time budget is named in OWN_BUDGET_ARG at its index', () => {
    const found: Record<string, { at: number; byDefault?: number }> = {}
    for (const target of ['session', 'acp', 'runner'] as const) {
      for (const member of HOST_CALL_ALLOWLIST[target]) {
        for (const params of paramsOf(BODY[target], member)) {
          // A runner member's session id rides the body, never `args`.
          const args = target === 'runner' ? params.slice(1) : params
          const at = args.findIndex((p) => BUDGET.test(p.name))
          if (at >= 0) found[member] = { at, ...(args[at].byDefault !== undefined ? { byDefault: args[at].byDefault } : {}) }
        }
      }
    }
    // The known members, so a lost scan (a renamed class) fails here instead of passing empty.
    expect(found).toMatchObject({ askSideQuestion: { at: 1, byDefault: 60_000 }, requestTurnCompleteSelfReport: { at: 1 } })
    expect({ ...OWN_BUDGET_ARG }).toEqual(found)
  })

  it('the link waits for the budget and the slack; a member without one keeps callHost\'s default', () => {
    expect(linkWaitFor('requestTurnCompleteSelfReport', ['ask', 180_000])).toBe(180_000 + BUDGET_SLACK_MS)
    expect(linkWaitFor('askSideQuestion', ['ask', 90_000])).toBe(90_000 + BUDGET_SLACK_MS)
    // Left out, the method's own default is the budget: 60 s there is more than the link's 60 s.
    expect(linkWaitFor('askSideQuestion', ['ask'])).toBe(60_000 + BUDGET_SLACK_MS)
    // Never shorter than callHost's default: a short budget keeps it.
    expect(linkWaitFor('getUsage', [])).toBeUndefined()
    expect(linkWaitFor('getSettingsSnapshot', [5_000])).toBeUndefined()
    expect(linkWaitFor('getUsage', [120_000])).toBe(120_000 + BUDGET_SLACK_MS)
    expect(linkWaitFor('reattachWatcher', [])).toBeUndefined()
  })

  describe('through a host-run session', () => {
    afterEach(() => setRemoteJudgedCaller(null))

    it('a self-report asked for 3 minutes is waited for past 60 s', async () => {
      const waits: Array<number | undefined> = []
      setRemoteJudgedCaller(async (_host, _body, timeoutMs) => { waits.push(timeoutMs); return 'ok' })
      const s = new RemoteJudgedSession('budget-sid', 'devbox', 'native')
      await s.askSideQuestion('where does it stand', 180_000)
      await s.getUsage()
      expect(waits).toEqual([180_000 + BUDGET_SLACK_MS, undefined])
    })
  })
})
