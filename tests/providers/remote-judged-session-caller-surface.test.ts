/**
 * Every ClaudeCodeSession member a leader-side caller uses on a session lookup's result exists on
 * RemoteJudgedSession, the proxy those lookups return for a session its host runs and judges
 * (host-judged-runner.ts wraps findByClaudeId, findSessionByClaudeId and getOrAttachLiveSession).
 *
 * The type says ClaudeCodeSession, so a member the proxy lacks type-checks and fails only at run
 * time, and only for a host-run session: 2026-11-24, the "/" palette of a session clouddev ran
 * answered 500 on every open ("live?.seedCliSlashCommands is not a function"). This test reads
 * the callers in src/ (a variable assigned from a lookup, within its function, and a member read
 * straight off a lookup call) and fails on any public ClaudeCodeSession member the proxy has not.
 * A new one: add it to RemoteJudgedSession (mirrored from `live`, forwarded to the host, or a
 * no-op where the host does it itself), never a cast at the caller.
 *
 * SessionRunner's own calls count too (it shares claude-code-session.ts): 2026-12-04, its
 * `session:reply-sent-back` subscriber threw "dropSentBack is not a function" for a session a host
 * ran. Only a runner method host-judged routing takes over (forwarded, gated or mirrored) is
 * skipped, and a member reached only through a bus event routeHostJudgedEvent hands to the host.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { RemoteJudgedSession } from '../../src/providers/remote-judged-session.js'
import { HOST_JUDGED_RUNNER_METHODS } from '../../src/providers/host-judged-runner.js'

const ROOT = path.resolve(__dirname, '../..')
const OWN = /(?:claude-code-session|remote-judged-session|host-judged-runner)\.ts$/
const LOOKUP = '(?:findByClaudeId|findSessionByClaudeId|getOrAttachLiveSession)'

/** Public members of ClaudeCodeSession, read from its class body (methods, getters, fields). */
function sessionSource(): string {
  return fs.readFileSync(path.join(ROOT, 'src/providers/claude-code-session.ts'), 'utf8')
}

function publicSessionMembers(): Set<string> {
  const src = sessionSource()
  const start = src.indexOf('\nexport class ClaudeCodeSession {')
  const end = src.indexOf('\nexport class SessionRunner')
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const names = new Set<string>()
  const member = /^ {2}(?!private |protected |static )(?:async |get |set |readonly |public |declare )*([A-Za-z]\w*)[?!]?\s*[(<:=]/gm
  for (const m of src.slice(start, end).matchAll(member)) names.add(m[1])
  names.delete('constructor')
  names.delete('if')
  return names
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(p, out)
    else if (entry.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/** The session members `text` reads on a lookup's result; `end` closes a variable's scope. */
function membersUsedIn(text: string, members: Set<string>, end: string): Set<string> {
  const assigned = new RegExp(`\\b(?:const|let)\\s+(\\w+)\\s*=\\s*(?:await\\s+)?[\\w.?]*\\b${LOOKUP}\\s*\\(`, 'g')
  const inline = new RegExp(`\\b${LOOKUP}\\s*\\([^()]*\\)\\)?\\??\\.(\\w+)`, 'g')
  const used = new Set<string>()
  for (const a of text.matchAll(assigned)) {
    // The variable's own function: up to the closing brace at its level.
    const close = text.indexOf(end, a.index!)
    const scope = text.slice(a.index!, close < 0 ? undefined : close)
    for (const m of scope.matchAll(new RegExp(`\\b${a[1]}\\??\\.(\\w+)`, 'g'))) if (members.has(m[1])) used.add(m[1])
  }
  for (const m of text.matchAll(inline)) if (members.has(m[1])) used.add(m[1])
  return used
}

/** `<file>: <member>` for each public session member a caller reads on a lookup's result. */
function membersCallersUse(members: Set<string>): Set<string> {
  const used = new Set<string>()
  for (const abs of walk(path.join(ROOT, 'src'))) {
    if (OWN.test(abs)) continue
    const rel = path.relative(ROOT, abs).split(path.sep).join('/')
    for (const m of membersUsedIn(fs.readFileSync(abs, 'utf8'), members, '\n}')) used.add(`${rel}: ${m}`)
  }
  return used
}

/**
 * `<method>: <member>` reads of SessionRunner on a lookup's result that a host-judged session never
 * reaches here, each with the path that keeps it away. A pair no longer read must leave this list.
 */
const RUNNER_ROUTED_AWAY: Record<string, string> = {
  'init: hasUserPrompt': 'its SESSION_PERMISSION_RESOLVED case: routeHostJudgedEvent leaves that event to the host',
  'init: hasCarriedSessionId': 'its SESSION_RESULT case: routeHostJudgedEvent leaves that event to the host',
  'init: processPid': 'its SESSION_RESULT/ERROR case: routeHostJudgedEvent leaves those events to the host',
  'handleSend: processPid': 'SESSION_SEND: routeHostJudgedEvent forwards it to the host',
  'interruptNativeSession: interrupt': 'runs from SESSION_INTERRUPT and SESSION_SEND, which routeHostJudgedEvent forwards',
  'armHeldSendRetry: stopEpoch': 'returns first on hasPipe, false on the proxy',
  'resolveResumeArgs: areaId': 'a resume on this server; a host-judged session resumes on its host',
}

/** `<method>: <member>` for each session member a SessionRunner method reads on a lookup's result. */
function membersRunnerUses(members: Set<string>): Map<string, string[]> {
  const src = sessionSource()
  const start = src.indexOf('\nexport class SessionRunner')
  expect(start).toBeGreaterThan(0)
  const body = src.slice(start)
  const routing = new Set(HOST_JUDGED_RUNNER_METHODS)
  const header = /^ {2}(?:private |protected |public |static |async |get |set )*([A-Za-z_]\w*)\s*[(<]/gm
  const heads = [...body.matchAll(header)]
  const used = new Map<string, string[]>()
  heads.forEach((h, i) => {
    if (routing.has(h[1])) return
    const chunk = body.slice(h.index!, i + 1 < heads.length ? heads[i + 1].index : undefined)
    for (const m of membersUsedIn(chunk, members, '\n  }')) used.set(m, [...(used.get(m) ?? []), h[1]])
  })
  return used
}

describe('RemoteJudgedSession stands where a ClaudeCodeSession stands', () => {
  it('has every session member a leader-side caller uses on a lookup result', () => {
    const members = publicSessionMembers()
    expect(members.size).toBeGreaterThan(50) // the class body was read, not an empty slice
    const proxy = new RemoteJudgedSession('sid-surface', 'devbox', 'native') as unknown as Record<string, unknown>
    const used = membersCallersUse(members)
    expect(used.size).toBeGreaterThan(10) // the callers were found
    const missing = [...used].filter((u) => !(u.split(': ')[1] in proxy)).sort()
    expect(missing).toEqual([])
  })

  it("has every session member SessionRunner's own methods use on a lookup result", () => {
    const members = publicSessionMembers()
    const proxy = new RemoteJudgedSession('sid-runner', 'devbox', 'native') as unknown as Record<string, unknown>
    const used = membersRunnerUses(members)
    expect(used.size).toBeGreaterThan(10) // the runner's methods were read
    const pairs = [...used].flatMap(([m, at]) => at.map((method) => ({ m, key: `${method}: ${m}` })))
    const missing = pairs.filter(({ m, key }) => !(m in proxy) && !(key in RUNNER_ROUTED_AWAY)).map(({ key }) => key).sort()
    expect(missing).toEqual([])
    const live = new Set(pairs.filter(({ m }) => !(m in proxy)).map(({ key }) => key))
    const stale = Object.keys(RUNNER_ROUTED_AWAY).filter((key) => !live.has(key))
    expect(stale).toEqual([])
  })

  it('a reply sent back for its language reaches a host-run session without a throw', () => {
    const proxy = new RemoteJudgedSession('sid-sent-back', 'devbox', 'native')
    expect(() => proxy.dropSentBack()).not.toThrow()
    expect(proxy.hasUnreadFirstLine()).toBe(false)
  })

  it('the palette backfill is a no-op on the proxy: the CLI list stays what its host reported', () => {
    const proxy = new RemoteJudgedSession('sid-palette', 'devbox', 'native')
    proxy.noteLive({ cliSlashCommands: { names: ['review'], at: 1 } } as never)
    expect(() => proxy.seedCliSlashCommands()).not.toThrow()
    expect(proxy.cliSlashCommands).toEqual({ names: ['review'], at: 1 })
  })
})
