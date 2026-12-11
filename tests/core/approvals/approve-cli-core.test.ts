/**
 * `walnut approve`'s shared loop (src/core/approvals/cli-core.ts), with scripted op answers:
 * it parses the same words on the Mac and on a host, keeps waiting through a dropped link,
 * stops on a definite refusal, withdraws the ask on Ctrl-C, and never exits 0 without an
 * approved answer.
 */
import { describe, it, expect } from 'vitest'
import { APPROVE_EXIT, SCREEN_PASS_WHAT, parseApproveArgv, parseApproveDuration, runApprove, type OpCallResult } from '../../../src/core/approvals/cli-core.js'

describe('parseApproveArgv', () => {
  it('reads the words, the flags and the durations', () => {
    // An older script's --biometric (and --face-id, --touch-id) is taken and changes nothing: every approval is a tap.
    for (const old of ['--biometric', '--face-id', '--touch-id']) {
      expect(parseApproveArgv(['Deploy', 'to', 'prod', old, '--timeout', '90s', '--detail=notes.md', '--json'])).toEqual({
        ok: true, what: 'Deploy to prod', timeoutMs: 90_000, detailFrom: 'notes.md', json: true,
      })
    }
    // --signing-key is read past with its file, and only goes with --single-use.
    expect(parseApproveArgv(['x', '--single-use', '--detail', 'ctx.json', '--signing-key', 'mac.pem', '--signing-key=phone.pem']))
      .toEqual({ ok: true, what: 'x', singleUse: true, detailFrom: 'ctx.json', json: false, timeoutMs: 300_000 })
    expect(parseApproveArgv(['x', '--signing-key', 'mac.pem'])).toMatchObject({ ok: false })
    expect(parseApproveArgv(['x', '--timeout=2h', '--from', 'release.sh'])).toMatchObject({ timeoutMs: 7_200_000, command: 'release.sh' })
    expect(parseApproveArgv(['--', '--not-a-flag'])).toMatchObject({ ok: true, what: '--not-a-flag' })
    expect(parseApproveDuration('10m')).toBe(600_000)
    expect(parseApproveDuration('1.5h')).toBe(5_400_000)
    expect(parseApproveDuration('soon')).toBeUndefined()
  })

  it('refuses what it cannot honour', () => {
    expect(parseApproveArgv([])).toMatchObject({ ok: false })
    expect(parseApproveArgv(['x', '--timeout', '5s'])).toMatchObject({ ok: false })
    expect(parseApproveArgv(['x', '--timeout', '3d'])).toMatchObject({ ok: false })
    expect(parseApproveArgv(['x', '--detail'])).toMatchObject({ ok: false })
    expect(parseApproveArgv(['x', '--yes'])).toMatchObject({ ok: false, error: 'unknown option --yes' })
    expect(parseApproveArgv(['y'.repeat(301)])).toMatchObject({ ok: false })
  })
})

const pending = { id: 'apr-1', status: 'pending', what: 'Deploy', mode: 'tap' }

function script(answers: Array<OpCallResult | (() => OpCallResult)>) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  let i = 0
  return {
    calls,
    call: async (name: string, args: Record<string, unknown>): Promise<OpCallResult> => {
      calls.push({ name, args })
      if (name === 'approval_request') return { ok: true, result: { approval: pending, waitToken: 'tok' } }
      if (name === 'approval_cancel') return { ok: true, result: { approval: { ...pending, status: 'canceled' } } }
      const a = answers[Math.min(i++, answers.length - 1)]
      return typeof a === 'function' ? a() : a
    },
  }
}

const args = { what: 'Deploy', timeoutMs: 60_000, json: false }
const io = (call: (n: string, a: Record<string, unknown>) => Promise<OpCallResult>, extra: Record<string, unknown> = {}) =>
  ({ call, say: () => undefined, out: () => undefined, sleep: async () => undefined, ...extra })

describe('runApprove', () => {
  it('waits through pending reads and a dropped link, then exits 0 only on approved', async () => {
    const s = script([
      { ok: true, result: { approval: pending } },
      { ok: false, message: 'Walnut request timed out' },
      { ok: true, result: { approval: { ...pending, status: 'approved', answer: { decision: 'approve', mode: 'tap', at: 'now', device: { name: 'iPhone', kind: 'iphone' } } }, used: true } },
    ])
    expect(await runApprove(args, io(s.call))).toBe(APPROVE_EXIT.approved)
    expect(s.calls.map((c) => c.name)).toEqual(['approval_request', 'approval_wait', 'approval_wait', 'approval_wait'])
    expect(s.calls[1].args).toMatchObject({ id: 'apr-1', token: 'tok', wait_ms: 12_000 })
    expect(s.calls[0].args).toMatchObject({ what: 'Deploy', timeout_ms: 60_000 })
    // No mode and no device key go with the ask: any signed-in device answers it with a tap.
    for (const k of ['mode', 'signing_key_id', 'signing_key_ids']) expect(s.calls[0].args).not.toHaveProperty(k)
  })

  it('denied is 1, expired and withdrawn are 2, a used answer is 1, a refusal is 3', async () => {
    const decided = (status: string) => script([{ ok: true, result: { approval: { ...pending, status } } }])
    expect(await runApprove(args, io(decided('denied').call))).toBe(APPROVE_EXIT.denied)
    expect(await runApprove(args, io(decided('expired').call))).toBe(APPROVE_EXIT.timeout)
    expect(await runApprove(args, io(decided('canceled').call))).toBe(APPROVE_EXIT.timeout)
    const used = script([{ ok: false, status: 400, code: 'approval_used', message: 'used' }])
    expect(await runApprove(args, io(used.call))).toBe(APPROVE_EXIT.denied)
    const bad = script([{ ok: false, status: 400, code: 'bad_token', message: 'no' }])
    expect(await runApprove(args, io(bad.call))).toBe(APPROVE_EXIT.error)
  })

  it('exits 3 when it cannot ask at all, having asked again as the same call until its deadline', async () => {
    let t = 0
    const asked: Array<Record<string, unknown>> = []
    const r = await runApprove(args, io(async (_name, a) => { asked.push(a); return { ok: false, message: 'Walnut server not running' } }, { now: () => (t += 5_000) }))
    expect(r).toBe(APPROVE_EXIT.error)
    expect(asked.length).toBeGreaterThan(1)
    expect(new Set(asked.map((a) => a._call_id)).size).toBe(1)
  })

  it('an ask whose answer was lost on the way is sent again as the same call, and that one ask is waited on', async () => {
    // 2026-12-02: the server's own call to its API gave up after 10.9 s, the ask was made, the
    // asker heard nothing and asked anew, and the person approved the same push twice.
    const calls: Array<{ name: string; args: Record<string, unknown> }> = []
    const lost = [
      { ok: false, message: 'hub_timeout: the Walnut server\'s own call to its API got no answer, so approval_request may have run' },
      { ok: false, message: 'lost Walnut for a moment' },
    ]
    const call = async (name: string, a: Record<string, unknown>): Promise<OpCallResult> => {
      calls.push({ name, args: a })
      if (name === 'approval_request') return lost.shift() ?? { ok: true, result: { approval: pending, waitToken: 'tok-again' } }
      return { ok: true, result: { approval: { ...pending, status: 'approved', answer: { decision: 'approve', mode: 'tap', at: 'now', device: { name: 'Mac app', kind: 'mac-app' } } }, used: true } }
    }
    const says: string[] = []
    expect(await runApprove(args, io(call, { say: (l: string) => says.push(l) }))).toBe(APPROVE_EXIT.approved)
    const asks = calls.filter((c) => c.name === 'approval_request')
    expect(asks).toHaveLength(3)
    expect(asks[0].args._call_id).toMatch(/^oc-[A-Za-z0-9_-]{8,48}$/)
    for (const c of asks) expect(c.args).toEqual(asks[0].args)
    expect(calls.find((c) => c.name === 'approval_wait')?.args).toMatchObject({ id: 'apr-1', token: 'tok-again' })
    expect(says.filter((l) => /lost Walnut for a moment/.test(l))).toHaveLength(1)
  })

  it('Ctrl-C while the ask is sent again stops at once, mid-call: nothing more is sent, exit 130', async () => {
    let interrupt: () => void = () => undefined
    const names: string[] = []
    const call = async (name: string): Promise<OpCallResult> => {
      names.push(name)
      if (names.length === 1) return { ok: false, message: 'hub_timeout: no answer' }
      setTimeout(() => interrupt(), 5)
      return new Promise(() => undefined)
    }
    const says: string[] = []
    const r = await runApprove(args, io(call, { say: (l: string) => says.push(l), onInterrupt: (fn: () => void) => { interrupt = fn; return () => undefined } }))
    expect(r).toBe(APPROVE_EXIT.interrupted)
    expect(names).toEqual(['approval_request', 'approval_request'])
    expect(says.at(-1)).toMatch(/^Stopped before Walnut answered the ask/)
  })

  it('Ctrl-C mid-call, and the ask\'s answer comes after all: that ask is withdrawn with its token', async () => {
    let interrupt: () => void = () => undefined
    let answer: (r: OpCallResult) => void = () => undefined
    const calls: Array<{ name: string; args: Record<string, unknown> }> = []
    let cancelled: () => void = () => undefined
    const withdrawn = new Promise<void>((resolve) => { cancelled = resolve })
    const call = async (name: string, a: Record<string, unknown>): Promise<OpCallResult> => {
      calls.push({ name, args: a })
      if (name === 'approval_cancel') { cancelled(); return { ok: true, result: { approval: { ...pending, status: 'canceled' } } } }
      setTimeout(() => interrupt(), 5)
      return new Promise((resolve) => { answer = resolve })
    }
    const r = await runApprove(args, io(call, { onInterrupt: (fn: () => void) => { interrupt = fn; return () => undefined } }))
    expect(r).toBe(APPROVE_EXIT.interrupted)
    expect(calls.map((c) => c.name)).toEqual(['approval_request'])
    answer({ ok: true, result: { approval: pending, waitToken: 'tok-late' } })
    await withdrawn
    expect(calls.at(-1)).toMatchObject({ name: 'approval_cancel', args: { id: 'apr-1', token: 'tok-late' } })
  })

  it('a definite refusal of the ask is not sent again', async () => {
    const calls: string[] = []
    const r = await runApprove(args, io(async (name) => { calls.push(name); return { ok: false, status: 400, code: 'strict_approval_required', message: 'Walnut API error (strict_approval_required): no' } }))
    expect(r).toBe(APPROVE_EXIT.error)
    expect(calls).toEqual(['approval_request'])
  })

  it('gives up at its own deadline when the server never answers', async () => {
    let t = 0
    const s = script([{ ok: false, message: 'hub_timeout' }])
    const r = await runApprove({ ...args, timeoutMs: 10_000 }, io(s.call, { now: () => (t += 5_000) }))
    expect(r).toBe(APPROVE_EXIT.timeout)
  })

  it('Ctrl-C withdraws the ask at once, mid-wait', async () => {
    let interrupt: () => void = () => undefined
    const s = {
      calls: [] as string[],
      call: async (name: string): Promise<OpCallResult> => {
        s.calls.push(name)
        if (name === 'approval_request') return { ok: true, result: { approval: pending, waitToken: 'tok' } }
        if (name === 'approval_wait') { setTimeout(() => interrupt(), 5); return new Promise(() => undefined) }
        return { ok: true, result: { approval: { ...pending, status: 'canceled' } } }
      },
    }
    const r = await runApprove(args, io(s.call, { onInterrupt: (fn: () => void) => { interrupt = fn; return () => undefined } }))
    expect(r).toBe(APPROVE_EXIT.interrupted)
    expect(s.calls).toEqual(['approval_request', 'approval_wait', 'approval_cancel'])
  })
})

describe('a lost link and Ctrl-C', () => {
  it('Ctrl-C during the pause after a dropped link withdraws at once', async () => {
    let interrupt: () => void = () => undefined
    const calls: string[] = []
    const call = async (name: string): Promise<OpCallResult> => {
      calls.push(name)
      if (name === 'approval_request') return { ok: true, result: { approval: pending, waitToken: 'tok' } }
      if (name === 'approval_wait') return { ok: false, message: 'Walnut request timed out' }
      return { ok: true, result: { approval: { ...pending, status: 'canceled' } } }
    }
    const sleep = () => { setTimeout(() => interrupt(), 5); return new Promise<void>(() => undefined) }
    const r = await runApprove(args, io(call, { sleep, onInterrupt: (fn: () => void) => { interrupt = fn; return () => undefined } }))
    expect(r).toBe(APPROVE_EXIT.interrupted)
    expect(calls).toEqual(['approval_request', 'approval_wait', 'approval_cancel'])
  })

  it('a server fault is the link, not a refusal: the CLI keeps waiting', async () => {
    const { opFailure } = await import('../../../src/commands/approve.js')
    expect(opFailure('Walnut API error (internal): boom')).toEqual({ ok: false, message: 'Walnut API error (internal): boom', noAnswerNow: 'internal' })
    expect(opFailure('Walnut API error (leader_only): away').code).toBeUndefined()
    expect(opFailure('Walnut API error (approval_used): used')).toMatchObject({ status: 400, code: 'approval_used' })
  })
})

describe('a host CLI carries its test run', () => {
  it('rides WALNUT_TEST_RUN as testRun, and nothing without one', async () => {
    const { testRunArg } = await import('../../../src/providers/wn-cli.js')
    expect(testRunArg({ WALNUT_TEST_RUN: 'demo-1' } as NodeJS.ProcessEnv)).toEqual({ testRun: 'demo-1' })
    expect(testRunArg({} as NodeJS.ProcessEnv)).toEqual({})
    expect(testRunArg({ WALNUT_TEST_RUN: '0' } as NodeJS.ProcessEnv)).toEqual({})
  })
})

describe('--screen-pass: the person\'s yes to an agent acting on the screen they are using (screen-gate.ts)', () => {
  const approved = { ok: true, result: { approval: { ...pending, status: 'approved', answer: { decision: 'approve', mode: 'tap', at: 'now' } }, used: true } } as OpCallResult

  it('asks in words that say what the yes allows, in one run', () => {
    expect(parseApproveArgv(['--screen-pass', 'tap', 'through', 'iPhone', 'Settings'])).toMatchObject({
      ok: true, screenPass: true, what: `${SCREEN_PASS_WHAT}tap through iPhone Settings`,
    })
    expect(SCREEN_PASS_WHAT).toMatch(/screen while you use it/)
    expect(parseApproveArgv(['x'])).not.toHaveProperty('screenPass')
    for (const more of [['--request-only'], ['--approval', 'apr-Ab3_x'], ['--single-use', '--detail', 'c.json']]) {
      expect(parseApproveArgv(['--screen-pass', 'x', ...more])).toMatchObject({ ok: false, error: expect.stringContaining('--screen-pass asks and waits in one run') })
    }
    expect(parseApproveArgv(['--screen-pass'])).toMatchObject({ ok: false, error: 'say what is to be approved' })
  })

  it('writes the pass only after a yes', async () => {
    let wrote = 0
    const said: string[] = []
    const pass = (call: (n: string, a: Record<string, unknown>) => Promise<OpCallResult>) => io(call, { writeScreenPass: () => { wrote++ }, say: (l: string) => said.push(l) })
    const yes = script([{ ok: true, result: { approval: pending } }, approved])
    expect(await runApprove({ ...args, screenPass: true }, pass(yes.call))).toBe(APPROVE_EXIT.approved)
    expect(wrote).toBe(1)
    expect(said.at(-1)).toBe('This task may act on this machine\'s screen for 30 minutes.')
    // Denied, unanswered, or an error: no pass.
    for (const answer of [
      { ok: true, result: { approval: { ...pending, status: 'denied' } } },
      { ok: true, result: { approval: { ...pending, status: 'expired' } } },
      { ok: false, status: 400, code: 'bad_token', message: 'no' },
    ] as OpCallResult[]) {
      expect(await runApprove({ ...args, screenPass: true }, pass(script([answer]).call))).not.toBe(APPROVE_EXIT.approved)
    }
    expect(wrote).toBe(1)
    // A yes to any other ask writes none.
    expect(await runApprove(args, pass(script([{ ok: true, result: { approval: pending } }, approved]).call))).toBe(APPROVE_EXIT.approved)
    expect(wrote).toBe(1)
  })
})
