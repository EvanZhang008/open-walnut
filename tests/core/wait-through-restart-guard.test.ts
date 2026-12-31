/**
 * Class guard: a wait on a person crosses a Walnut restart (2026-11-20: a deploy restarted the
 * server during `walnut browser request-sign-in`; the ask lived in memory only and the command gave
 * up on the first refused call, so the person was asked again). Production restarts about 60 times
 * a day, so both halves of every such wait must hold, enumerated from the source:
 *
 *  1. Every place that answers a wait on a person (`status: 'needs_ok'`, or `status: 'pending'`
 *     with a requestId) is known here with the modules that hold its asks, and those modules keep
 *     their asks with keptMap (src/core/kept-asks.ts). A module-level Map or Set there that stays
 *     in memory is listed with why a restart may forget it.
 *     The kept folder is never git-synced, and no kept value holds a token, code, secret or password
 *     in the clear (a field named so must be a hash).
 *  2. Every command loop that polls Walnut for a person's answer (the wait ops, a needs_ok) goes
 *     through src/lib/wait-through-restart.ts, and none says "lost Walnut" with words of its own.
 *  3. What a waiting `walnut approve` meets while the leader that keeps its ask is away is never a
 *     definite refusal (2026-12-11: the wait ended "not approved" and the ask had nobody waiting on
 *     it): every refusal the approvals routes and the box that leads meanwhile answer for want of
 *     the leader carries a code the loops wait out. The word that lets the command ask the step
 *     again rides on such a code, so a command that does not know it waits as before; the ask it
 *     then makes goes out as one call however often its answer is lost (askOnce), and only a host's
 *     CLI ever reads that word.
 *
 * A new wait fails here until it keeps its asks and waits through a restart, or says why not.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NO_ANSWER_NOW_CODES, definiteRefusal, opFailure } from '../../src/lib/wait-through-restart.js'
import { askAgainRefusal } from '../../src/core/leader/led-asks-gateway.js'
import { saysAskAgain } from '../../src/providers/follower-gateway-core.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')
/** Files under src/ matching `re`, a new file not yet committed included (git grep exits 1 on none). */
function grepFiles(re: string): string[] {
  try {
    return execFileSync('git', ['grep', '--untracked', '-lE', re, '--', 'src/*.ts'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean).sort()
  } catch (err) {
    if ((err as { status?: number }).status === 1) return []
    throw err
  }
}

/** Each place that answers a wait on a person, and the modules holding its asks. */
const ASK_HOLDERS: Record<string, string[]> = {
  // request_sign_in, trusted uploads, new sites (its own siteAsks), and the acts below.
  'src/web/routes/browser-v1.ts': ['src/web/routes/browser-v1.ts', 'src/core/browser-control/sign-in-ask.ts', 'src/core/browser-control/upload-grants.ts'],
  'src/core/browser-control/outward-asks.ts': ['src/core/browser-control/outward-asks.ts'],
  'src/core/browser-control/fresh-sign-in.ts': ['src/core/browser-control/fresh-sign-in.ts'],
  'src/core/browser-control/fill-login.ts': ['src/core/browser-control/fill-login.ts', 'src/core/vault/agent.ts'],
  'src/core/vault/agent.ts': ['src/core/vault/agent.ts'],
  // password_trash: its approvals and its brake (agent-trash.ts).
  'src/core/vault/agent-trash.ts': ['src/core/vault/agent-trash.ts'],
  // password_save: its approvals and its brake (agent-save.ts).
  'src/core/vault/agent-save.ts': ['src/core/vault/agent-save.ts'],
  // password_bitwarden_ask: its approvals (bitwarden-switch-ask.ts).
  'src/core/vault/bitwarden-switch-ask.ts': ['src/core/vault/bitwarden-switch-ask.ts'],
  // password_use / password_wait (only its header names the answer).
  'src/web/routes/vault-agent-v1.ts': ['src/core/vault/agent.ts'],
  // locked_note_ask / locked_note_wait (docs/reference/locked-notes.md).
  'src/core/notes/locked-note-ask.ts': ['src/core/notes/locked-note-ask.ts'],
  'src/web/routes/vault-notes-v1.ts': ['src/core/notes/locked-note-ask.ts'],
}

/** Module-level state in an ask holder that a restart may forget, and why. */
const MEMORY_OK: Record<string, Record<string, string>> = {
  'src/web/routes/browser-v1.ts': {
    lastTab: 'which browser a next command goes to: the next call picks again',
    handed: 'a tab the person handed over in the side panel: lives on the hub\'s holding, which the extension reports again',
    shareWakers: 'in-process wakers of waiting calls, which end with the process',
    lastRequester: 'who last acted for an owner, for the words of the ring of a sign-in ask (sign-in-ring.ts): until the task\'s next step, its name stands in',
  },
  'src/core/browser-control/sign-in-ask.ts': {
    waiters: 'in-process wakers of waiting calls, which end with the process',
    enders: 'listeners the code registers as it starts, again after a restart',
  },
  'src/core/browser-control/fill-login.ts': {
    fillTokens: 'the approval\'s wait token itself, never on disk: a restored fill waits by its hash',
  },
}

/** Loops that name a wait op or a needs_ok but wait on no person through Walnut, and why. */
const NOT_A_WAIT: Record<string, string> = {
  'src/lib/history-session-envelope.ts': 'reads a task_get call out of a transcript',
  'src/ops/tasks.ts': 'defines task_get',
  'src/providers/daemon-standalone.ts': 'lists task_get among the reads an agent\'s call may have answered by the companion first; it polls for no answer itself',
  'src/providers/offline-host-core.ts': 'answers task_get from a host\'s offline copy',
}

describe('every wait on a person keeps its asks across a restart', () => {
  it('every place that answers a wait on a person is known, with the modules holding its asks', () => {
    const producers = grepFiles("status: 'needs_ok'|status: 'pending'( as const)?, requestId")
    const unknown = producers.filter((f) => !ASK_HOLDERS[f])
    expect(unknown, `${unknown.join(', ')} answer a wait on a person. Keep their asks with keptMap (src/core/kept-asks.ts) so the same request id is the same ask after a restart, then add them to ASK_HOLDERS here.`).toEqual([])
    // A stale entry is dropped here too.
    expect(Object.keys(ASK_HOLDERS).filter((f) => !producers.includes(f))).toEqual([])
  })

  it('the modules holding asks keep them, and say why any other state may be forgotten', () => {
    const holders = [...new Set(Object.values(ASK_HOLDERS).flat())].sort()
    const problems: string[] = []
    for (const f of holders) {
      const src = read(f)
      if (!/\bkeptMap(<[^>]*>)?\(/.test(src)) problems.push(`${f}: holds asks but keeps none with keptMap`)
      // Module-level state: `const x = new Map(...)` / `new Set(...)` at the start of a line,
      // except a constant set of words (`new Set<...>([`).
      for (const m of src.matchAll(/^(?:export )?(?:const|let) (\w+)\s*(?::[^=]+)?=\s*new (?:Map|Set)\b(?:<[^\n]*?>)?\((?!\[)/gm)) {
        if (!MEMORY_OK[f]?.[m[1]]) problems.push(`${f}: ${m[1]} lives in memory only: make it a keptMap, or add it to MEMORY_OK with why a restart may forget it`)
      }
    }
    expect(problems).toEqual([])
  })
})

describe('what is kept stays on this server and holds no secret', () => {
  it('the kept folder is in the data repo\'s ignore template and its critical dirs (existing repos untrack it)', () => {
    const dir = /path\.join\(WALNUT_HOME, '([a-z-]+)'/.exec(read('src/core/kept-asks.ts'))?.[1]
    expect(dir).toBe('kept-asks')
    const sync = read('src/integrations/git-sync.ts')
    expect(sync.split('\n')).toContain(`/${dir}/`)
    const critical = /const CRITICAL_IGNORE_DIRS = \[([^\]]*)\]/.exec(sync)?.[1] ?? ''
    expect(critical).toContain(`'${dir}/'`)
  })

  it('no kept map\'s value has a field named like a token, code, secret or password unless it is a hash', () => {
    const problems: string[] = []
    for (const f of grepFiles('keptMap<')) {
      if (f === 'src/core/kept-asks.ts') continue
      const src = read(f)
      for (const m of src.matchAll(/keptMap<([\s\S]*?)>\(\s*'([a-z0-9-]+)'/g)) {
        // The value's type, and the bodies of the types it names in this file.
        let text = m[1]
        for (const name of m[1].match(/\b[A-Z]\w*/g) ?? []) {
          const body = new RegExp(`(?:interface ${name}\\b[^{]*\\{|type ${name}\\b[^=]*=)([^\\n]*(?:\\n(?!\\}|\\S)[^\\n]*)*)`).exec(src)?.[1]
          if (body) text += `\n${body}`
        }
        for (const field of text.matchAll(/\b(\w*(?:token|code|secret|password|passcode|totp)\w*)\??\s*:/gi)) {
          if (!/hash$/i.test(field[1])) problems.push(`${f} keptMap '${m[2]}': field ${field[1]} would be written in the clear: keep its hash, or keep it in memory only`)
        }
      }
    }
    expect(problems).toEqual([])
  })
})

describe('a wait on an approval whose leader is away is waited out, and asked again only as one call', () => {
  it('the companion\'s "ask again" rides on a code every CLI waits out: one that does not know it waits as before', () => {
    const said = askAgainRefusal()
    expect(NO_ANSWER_NOW_CODES).toContain(said.code)
    const read = opFailure(said.message, { gatewayCode: said.code })
    expect(read.noAnswerNow).toBe('needs_leader')
    expect(definiteRefusal(read)).toBe(false)
    expect(saysAskAgain({ ok: false, error: { code: said.code, detail: said.detail } })).toBe(true)
    // Under any code that is a definite refusal it is not that word: nothing asks again on a refusal.
    expect(saysAskAgain({ ok: false, error: { code: 'internal', detail: said.detail } })).toBe(false)
    expect(saysAskAgain({ ok: true })).toBe(false)
  })

  it('every refusal the approvals routes answer for want of the store that keeps the ask is one the loops wait out', () => {
    // The owner rule's refusals (a follower, a box that keeps led asks asked for the leader's ask) and the leader's relay.
    const codes = new Set<string>()
    for (const f of ['src/web/routes/approvals-led.ts', 'src/core/approvals/led-relay.ts']) {
      for (const m of read(f).matchAll(/status: 503,[^\n]*?code: '([a-z_]+)'/g)) codes.add(m[1]!)
      for (const m of read(f).matchAll(/code: '([a-z_]+)'[^\n]*?status: 503/g)) codes.add(m[1]!)
    }
    expect([...codes].sort()).toEqual(['leader_only'])
    for (const c of [...codes, 'owner_unreachable']) expect(NO_ANSWER_NOW_CODES, c).toContain(c)
    expect(read('src/core/approvals/led-relay.ts')).toContain('owner_unreachable')
  })

  it('the loop asks only through askOnce, the first time and again; only a host\'s CLI sets the word, beside its one reading of a failure', () => {
    const loop = read('src/core/approvals/cli-core.ts')
    // The asking half of the loop (the same step asked again) lives beside it.
    const asking = read('src/core/approvals/cli-ask-again.ts')
    for (const text of [loop, asking]) {
      expect(text).not.toMatch(/\.call\(\s*'approval_request'/)
      expect(text.match(/name: 'approval_request'/g)).toHaveLength(1)
      expect(text.match(/\baskOnce\(\{/g)).toHaveLength(1)
    }
    // An ask made again that nobody takes now, or that no server took, ends the try at once: the run is back on its wait.
    expect(asking).toMatch(/settled: \(r\) => r\.noAnswerNow !== undefined \|\| r\.unreachable === true,/)
    // Asked again at most once in a run, and never for a run that was not told to.
    expect(loop).toMatch(/if \(r\.askAgain === true && !askedAgain\) \{\n\s*askedAgain = true/)
    const setters = grepFiles('askAgain: true').filter((f) => !f.startsWith('src/core/leader/'))
    expect(setters).toEqual(['src/providers/wn-cli.ts'])
    expect(read('src/providers/wn-cli.ts')).toMatch(/if \(failure\.noAnswerNow && saysAskAgain\(resp\)\) return \{ \.\.\.failure, askAgain: true \}/)
    // The Mac's own CLI talks to the store that keeps its ask: it never asks again.
    expect(read('src/commands/approve.ts')).not.toMatch(/askAgain/)
  })
})

describe('every command that waits on a person waits through a restart', () => {
  it('every loop that polls a wait op or a needs_ok goes through wait-through-restart.ts', () => {
    const waitOps = [...new Set(execFileSync('git', ['grep', '--untracked', '-hoE', "name: '[a-z_]+_wait'", '--', 'src/ops'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter(Boolean).map((l) => l.slice("name: '".length, -1)))].sort()
    // The person-answer wait ops, read from the op registry, plus the reply and task reads `wait` polls.
    expect(waitOps).toEqual(['approval_wait', 'locked_note_wait', 'password_wait'])
    const named = grepFiles(`'(${[...waitOps, 'request_get', 'task_get'].join('|')})'|=== 'needs_ok'`)
    const loops = named.filter((f) => /for \(;;\)|while \(/.test(read(f)))
    const problems: string[] = []
    for (const f of loops) {
      if (NOT_A_WAIT[f]) continue
      if (!read(f).includes('lib/wait-through-restart.js')) problems.push(`${f}: polls Walnut for an answer: wait through a restart with waitThroughRestart (src/lib/wait-through-restart.ts), or add it to NOT_A_WAIT with why it is no wait`)
    }
    expect(problems).toEqual([])
    expect(Object.keys(NOT_A_WAIT).filter((f) => !loops.includes(f))).toEqual([])
  })

  it('no copy of the helper: only it says "lost Walnut for a moment"', () => {
    expect(grepFiles('lost Walnut for a moment')).toEqual(['src/lib/wait-through-restart.ts'])
  })

  // 2026-12-11: the Mac's CLI and a host's each read an op's failure their own way, and the host's
  // took the follower's "the leader is away" (needs_leader) for the person's refusal.
  it('one reading of an op failure: every command that feeds a CLI loop its calls reads a failure with opFailure', () => {
    // The loops' own modules, and what only calls a command's function with no `call` of its own.
    const LOOPS = ['src/core/approvals/cli-core.ts', 'src/core/browser-control/browser-cli.ts', 'src/core/vault/pass-cli.ts']
    const feeders = grepFiles('\\b(runApprove|runPass|runBrowser)\\(').filter((f) => !LOOPS.includes(f) && /\bcall:/.test(read(f)))
    expect(feeders).toEqual(['src/commands/approve.ts', 'src/commands/browser.ts', 'src/commands/pass.ts', 'src/providers/wn-cli.ts'])
    for (const f of feeders) expect(read(f), `${f}: reads an op's failure with opFailure (src/lib/wait-through-restart.ts)`).toMatch(/\bopFailure\(/)
    // Nobody else turns a "Walnut API error (<code>)" into a definite refusal for a loop.
    const own = grepFiles('NO_ANSWER_NOW_CODES').filter((f) => /status: 400, code/.test(read(f)) && /Walnut API error/.test(read(f)))
    expect(own).toEqual(['src/lib/wait-through-restart.ts'])
    for (const f of feeders) expect(read(f), `${f}: no list of its own of the codes that pass`).not.toMatch(/'leader_only'/)
  })
})
