/**
 * The gateway's target rules (gateway-identity-core.ts): a session's call goes only to
 * a socket of the Walnut that owns it. 2026-11-10: a host shared by two people's
 * Walnuts sent one person's sessions' calls to the other's bulk socket, which never
 * names a Walnut, whenever the first person's link dropped.
 */
import { describe, it, expect } from 'vitest'
import { createGatewayIdentity } from '../../src/providers/gateway-identity-core.js'

const A = '/Users/alice/.open-walnut'
const B = '/Users/bob/.open-walnut'
type S = string

function facts(...rows: Array<[S, string | undefined, string | undefined]>) {
  return rows.map(([socket, bound, run]) => ({ socket, bound, run }))
}

describe('gateway identity: which socket a call may go to', () => {
  it('a bulk socket speaks for the Walnut its run is bound to', () => {
    const g = createGatewayIdentity()
    expect(g.walnutOf(undefined, 'run-b')).toBeUndefined()
    g.noteRun('run-b', B)
    expect(g.walnutOf(undefined, 'run-b')).toBe(B)
    expect(g.walnutOf(A, 'run-b')).toBe(A)
    expect(g.knowsHome(B)).toBe(true)
    expect(g.knowsHome(A)).toBe(false)
  })

  it('the incident: A\'s sockets gone, B\'s bulk socket named by its run, the call for A goes nowhere', () => {
    const g = createGatewayIdentity()
    g.noteRun('run-b', B)
    const pick = g.pick(facts(['mainB', B, 'run-b'], ['bulkB', undefined, 'run-b']), A, { pinned: true, allowUnidentified: true })
    expect(pick.target).toBeNull()
    expect(pick.otherWalnut).toBe(2)
  })

  it('a pinned Walnut is never served by a socket that names none, an unpinned one may be', () => {
    const g = createGatewayIdentity()
    const sockets = facts(['legacy', undefined, undefined])
    expect(g.pick(sockets, A, { pinned: true, allowUnidentified: true })).toMatchObject({ target: null, unidentified: 1 })
    expect(g.pick(sockets, A, { pinned: false, allowUnidentified: true }).target).toBe('legacy')
    // The caller's own rule (a handover in progress) still wins.
    expect(g.pick(sockets, A, { pinned: false, allowUnidentified: false }).target).toBeNull()
  })

  it('prefers the newest socket bound to the Walnut, then a socket of its run', () => {
    const g = createGatewayIdentity()
    g.noteRun('run-a', A)
    g.noteRun('run-b', B)
    const rows = facts(['bulkA', undefined, 'run-a'], ['oldA', A, 'run-a0'], ['mainB', B, 'run-b'], ['newA', A, 'run-a'])
    expect(g.pick(rows, A, { pinned: true, allowUnidentified: true }).target).toBe('newA')
    expect(g.pick(facts(['mainB', B, 'run-b'], ['bulkA', undefined, 'run-a']), A, { pinned: true, allowUnidentified: true }).target).toBe('bulkA')
  })

  it('a call no Walnut owns goes only to a socket that names none', () => {
    const g = createGatewayIdentity()
    g.noteRun('run-b', B)
    expect(g.pick(facts(['mainB', B, 'run-b'], ['bulkB', undefined, 'run-b']), undefined, { pinned: false, allowUnidentified: true }).target).toBeNull()
    expect(g.pick(facts(['bulkB', undefined, 'run-b'], ['legacy', undefined, undefined]), undefined, { pinned: false, allowUnidentified: true }).target).toBe('legacy')
  })

  it('every combination: the pick is a socket of the call\'s Walnut, or one that names none only when allowed', () => {
    const homes = [A, B, undefined]
    const runs = ['run-a', 'run-b', 'run-x', undefined]
    const g = createGatewayIdentity()
    g.noteRun('run-a', A)
    g.noteRun('run-b', B)
    const all: Array<[S, string | undefined, string | undefined]> = []
    for (const bound of homes) for (const run of runs) all.push([`s:${bound ?? '-'}:${run ?? '-'}`, bound, run])
    // Every subset of up to 4 sockets, in order, for every call home and option.
    const subsets: Array<typeof all> = [[]]
    for (const row of all) for (const sub of subsets.slice()) if (sub.length < 4) subsets.push([...sub, row])
    let checked = 0
    for (const sub of subsets) {
      for (const home of homes) {
        for (const pinned of [true, false]) {
          for (const allowUnidentified of [true, false]) {
            const target = g.pick(facts(...sub), home, { pinned, allowUnidentified }).target
            if (target === null) continue
            const row = sub.find(([s]) => s === target)!
            const walnut = g.walnutOf(row[1], row[2])
            if (walnut !== undefined) expect(walnut).toBe(home)
            else expect(!home || (!pinned && allowUnidentified)).toBe(true)
            checked += 1
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000)
  })

  it('a result for a Walnut\'s call is taken only from a socket of that Walnut', () => {
    const g = createGatewayIdentity()
    g.noteRun('run-a', A)
    g.noteRun('run-b', B)
    expect(g.mayAnswer(A, 'run-a', A, true)).toBe(true)
    expect(g.mayAnswer(undefined, 'run-a', A, true)).toBe(true)
    expect(g.mayAnswer(B, 'run-b', A, true)).toBe(false)
    expect(g.mayAnswer(undefined, 'run-b', A, true)).toBe(false)
    expect(g.mayAnswer(undefined, undefined, A, true)).toBe(false)
    expect(g.mayAnswer(undefined, undefined, A, false)).toBe(true)
    expect(g.mayAnswer(B, 'run-b', A, false)).toBe(false)
    // A call no Walnut owns: any server's answer, as before.
    expect(g.mayAnswer(B, 'run-b', undefined, false)).toBe(true)
  })

  it('a socket between its hello and its bind is nobody\'s target, and not one that names none', () => {
    const g = createGatewayIdentity()
    const rows = [{ socket: 'newA', run: 'run-a', pending: true }]
    expect(g.pick(rows, B, { pinned: false, allowUnidentified: true })).toMatchObject({ target: null, unidentified: 1 })
    // A call no Walnut owns takes it as before (an older server that names its run, never binds).
    expect(g.pick(rows, undefined, { pinned: false, allowUnidentified: true }).target).toBe('newA')
    // Bound: A's, and A's only.
    g.noteRun('run-a', A)
    expect(g.pick(rows, A, { pinned: true, allowUnidentified: true }).target).toBe('newA')
    expect(g.pick(rows, B, { pinned: false, allowUnidentified: true }).target).toBeNull()
  })

  // 2026-11-23: a task_create failed 13 s after the server started, its socket connected and not
  // yet bound. With no target, the pick counts the sockets that may say whose they are in a moment.
  it('with no target, it counts the sockets that may name the Walnut in a moment (pending, or fresh and nameless)', () => {
    const g = createGatewayIdentity()
    const opts = { pinned: true, allowUnidentified: true }
    expect(g.pick([{ socket: 'newA', run: 'run-a', pending: true }], A, opts)).toMatchObject({ target: null, identifying: 1 })
    expect(g.pick([{ socket: 'justOpened', fresh: true }], A, opts)).toMatchObject({ target: null, identifying: 1 })
    // A socket that names none and has been here a while (an older server, another Walnut's bulk
    // socket before it said its run) is no sign of a server starting.
    expect(g.pick(facts(['legacy', undefined, undefined]), A, opts)).toMatchObject({ target: null, unidentified: 1, identifying: 0 })
    // Another Walnut's socket never counts; nor does anything once there is a target.
    g.noteRun('run-b', B)
    expect(g.pick(facts(['mainB', B, 'run-b']), A, opts)).toMatchObject({ target: null, otherWalnut: 1, identifying: 0 })
    expect(g.pick([...facts(['mainA', A, 'run-a0']), { socket: 'newA', run: 'run-a', pending: true }], A, opts)).toMatchObject({ target: 'mainA', identifying: 0 })
    // An unpinned Walnut takes a fresh nameless socket at once (as any nameless one); a pending one still counts.
    expect(g.pick([{ socket: 'justOpened', fresh: true }], A, { pinned: false, allowUnidentified: true })).toMatchObject({ target: 'justOpened', identifying: 0 })
    expect(g.pick([{ socket: 'newA', run: 'run-a', pending: true }], A, { pinned: false, allowUnidentified: true })).toMatchObject({ target: null, identifying: 1 })
    // A call no Walnut owns: nothing to wait for (it takes any nameless socket, a pending one included).
    expect(g.pick([], undefined, opts)).toMatchObject({ target: null, identifying: 0 })
    expect(g.pick([{ socket: 'newA', run: 'run-a', pending: true }], undefined, opts)).toMatchObject({ target: 'newA', identifying: 0 })
  })

  it('one Walnut whatever slashes its dir is written with', () => {
    const g = createGatewayIdentity()
    g.noteRun('run-a', A + '/')
    expect(g.knowsHome(A)).toBe(true)
    expect(g.pick(facts(['bulkA', undefined, 'run-a']), A.replace('/.open', '//.open'), { pinned: true, allowUnidentified: true }).target).toBe('bulkA')
    expect(g.pick(facts(['mainA', A + '/', 'run-x']), A, { pinned: true, allowUnidentified: true }).target).toBe('mainA')
    expect(g.mayAnswer(A + '/', undefined, A, true)).toBe(true)
  })

  it('the one Walnut a set of sockets speaks for, when there is one', () => {
    const g = createGatewayIdentity()
    g.noteRun('run-a', A)
    expect(g.soleWalnut(facts(['mainA', A, 'run-a'], ['bulkA', undefined, 'run-a']))).toBe(A)
    expect(g.soleWalnut(facts(['mainA', A, 'run-a'], ['mainB', B, 'run-b']))).toBeUndefined()
    expect(g.soleWalnut(facts(['mainA', A, 'run-a'], ['legacy', undefined, undefined]))).toBeUndefined()
    expect(g.soleWalnut([{ socket: 'newB', run: 'run-b', pending: true }, ...facts(['mainA', A, 'run-a'])])).toBeUndefined()
    expect(g.soleWalnut([])).toBeUndefined()
  })

  it('keeps a bounded number of runs, the newest', () => {
    const g = createGatewayIdentity()
    for (let i = 0; i < 300; i++) g.noteRun(`run-${i}`, i % 2 ? A : B)
    expect(g.walnutOf(undefined, 'run-0')).toBeUndefined()
    expect(g.walnutOf(undefined, 'run-299')).toBe(A)
    g.noteRun('', A); g.noteRun('r', ''); g.noteRun(3, A)
    expect(g.walnutOf(undefined, 'r')).toBeUndefined()
  })
})

describe('gateway identity: whose call one from outside any session is', () => {
  // 2026-11-12: a dev host held five copies from October test runs beside the real one, so
  // every trigger script's walnut call was nobody's, waited 90 s and failed "no server connected".
  const STALE = '/tmp/walnut-live-test-1/home'
  it('the Walnut of the only copy, or with no copy the one every connected server speaks for', () => {
    const g = createGatewayIdentity()
    expect(g.externalOwner([A], [], facts(['s1', B, 'r1']))).toBe(A)
    expect(g.externalOwner([], [], facts(['s1', A, 'r1'], ['s2', undefined, 'r1']))).toBeUndefined()
    g.noteRun('r1', A)
    expect(g.externalOwner([], [], facts(['s1', A, 'r1'], ['s2', undefined, 'r1']))).toBe(A)
  })

  it('stale copies beside one fresh copy: the fresh one', () => {
    const g = createGatewayIdentity()
    expect(g.externalOwner([STALE, A, `${STALE}2`], [A], facts(['s1', A, 'r1']))).toBe(A)
    // No server connected (the Mac asleep): still that Walnut's, answered from its copy.
    expect(g.externalOwner([STALE, A], [A], [])).toBe(A)
  })

  it('two fresh copies are nobody\'s, whichever server is connected', () => {
    const g = createGatewayIdentity()
    // B's Mac is asleep and only A's server is here: B's script must not reach A's Walnut.
    expect(g.externalOwner([A, B], [A, B], facts(['s1', A, 'r1']))).toBeUndefined()
    expect(g.externalOwner([A, B], [A, B], facts(['s1', A, 'r1'], ['s2', B, 'r2']))).toBeUndefined()
    expect(g.externalOwner([A, B], [A, B], [])).toBeUndefined()
    // Only stale copies: nothing says which.
    expect(g.externalOwner([A, B], [], facts(['s1', A, 'r1']))).toBeUndefined()
  })
})

describe('gateway identity: a link that missed a beat gives way to one of its run that answers', () => {
  const tiered = (...rows: Array<[S, string | undefined, string | undefined, 'fresh' | 'suspect' | 'quiet' | undefined]>) =>
    rows.map(([socket, bound, run, tier]) => ({ socket, bound, run, ...(tier ? { tier } : {}) }))
  const pick = (rows: ReturnType<typeof tiered>) => {
    const g = createGatewayIdentity()
    g.noteRun('run-a', A)
    g.noteRun('run-b', B)
    // Another run of A's server that also spoke for A (its next run, while the old one's link lingers).
    g.noteRun('run-next', A)
    return g.pick(rows, A, { pinned: true, allowUnidentified: true }).target
  }

  it('the incident: the old link, bound and silent past a beat, gives way to the new link of the same run', () => {
    expect(pick(tiered(['old', A, 'run-a', 'suspect'], ['new', undefined, 'run-a', 'fresh']))).toBe('new')
    // The newest of the run that answers, when several do.
    expect(pick(tiered(['old', A, 'run-a', 'suspect'], ['bulk', undefined, 'run-a', 'fresh'], ['new', undefined, 'run-a', 'fresh']))).toBe('new')
  })

  it('a bound main link that answers before the run\'s bulk channel, which names the run too and connects later', () => {
    // The picked link (the newest bound) missed a beat; a main link of its run bound before it answers,
    // and so does the run's bulk channel, newer: the main link takes the call.
    expect(pick(tiered(['main', A, 'run-a', 'fresh'], ['old', A, 'run-a', 'suspect'], ['bulk', undefined, 'run-a', 'fresh']))).toBe('main')
    // The newest bound one is the pick already when it answers; the bulk channel only when no bound link of the run answers.
    expect(pick(tiered(['main', A, 'run-a', 'suspect'], ['bulk', undefined, 'run-a', 'fresh']))).toBe('bulk')
  })

  it('a picked link that answers, or one with nothing of its run answering, stays the pick', () => {
    expect(pick(tiered(['old', A, 'run-a', 'fresh'], ['new', undefined, 'run-a', 'fresh']))).toBe('old')
    expect(pick(tiered(['old', A, 'run-a', 'suspect'], ['new', undefined, 'run-a', 'suspect']))).toBe('old')
    expect(pick(tiered(['old', A, 'run-a', undefined], ['new', undefined, 'run-a', 'fresh']))).toBe('old')
  })

  it('never another Walnut\'s socket, nor another run of the same Walnut, nor a socket that names none', () => {
    expect(pick(tiered(['old', A, 'run-a', 'suspect'], ['otherB', B, 'run-b', 'fresh']))).toBe('old')
    expect(pick(tiered(['old', A, 'run-a', 'suspect'], ['next', undefined, 'run-next', 'fresh']))).toBe('old')
    expect(pick(tiered(['old', A, 'run-a', 'suspect'], ['legacy', undefined, undefined, 'fresh']))).toBe('old')
  })
})

describe('gateway identity: a link over SSH gives way to one of its run that is not', () => {
  const pick = (...rows: Array<[S, string | undefined, string, 'ssh' | 'net' | undefined, 'fresh' | 'suspect']>) => {
    const g = createGatewayIdentity()
    g.noteRun('run-a', A)
    g.noteRun('run-next', A)
    return g.pick(rows.map(([socket, bound, run, way, tier]) => ({ socket, bound, run, tier, viaSsh: way === 'ssh' })), A, { pinned: true, allowUnidentified: true }).target
  }

  it('the incident: the SSH name dialled last, and the host network link keeps the calls', () => {
    expect(pick(['net', A, 'run-a', 'net', 'fresh'], ['ssh', A, 'run-a', 'ssh', 'fresh'])).toBe('net')
    expect(pick(['ssh', A, 'run-a', 'ssh', 'fresh'], ['net', A, 'run-a', 'net', 'fresh'])).toBe('net')
    // The newest of those that are not SSH.
    expect(pick(['net', A, 'run-a', 'net', 'fresh'], ['net-2', A, 'run-a', 'net', 'fresh'], ['ssh', A, 'run-a', 'ssh', 'fresh'])).toBe('net-2')
  })

  it('SSH takes the calls when it is the only link, or the other one does not answer now', () => {
    expect(pick(['ssh', A, 'run-a', 'ssh', 'fresh'])).toBe('ssh')
    expect(pick(['net', A, 'run-a', 'net', 'suspect'], ['ssh', A, 'run-a', 'ssh', 'fresh'])).toBe('ssh')
    expect(pick(['ssh', A, 'run-a', 'ssh', 'fresh'], ['net', A, 'run-a', 'net', 'suspect'])).toBe('ssh')
  })

  it('never a link of another run, nor the bulk channel; servers that say no way keep the newest', () => {
    // A link left from before its server restarted: nobody is behind it.
    expect(pick(['old-net', A, 'run-a', 'net', 'fresh'], ['ssh', A, 'run-next', 'ssh', 'fresh'])).toBe('ssh')
    expect(pick(['ssh', A, 'run-a', 'ssh', 'fresh'], ['bulk', undefined, 'run-a', undefined, 'fresh'])).toBe('ssh')
    expect(pick(['one', A, 'run-a', undefined, 'fresh'], ['two', A, 'run-a', undefined, 'fresh'])).toBe('two')
  })
})
