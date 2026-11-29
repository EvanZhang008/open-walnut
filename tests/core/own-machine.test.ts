/**
 * The server's own machine in a person's words (src/core/own-machine.ts): "this Mac" on macOS,
 * "this computer" anywhere else, on the server, in an op shaped on another machine (the answer's
 * x-walnut-platform, src/ops/answer-platform.ts) and in the web console (the platform GET
 * /api/config names, web/src/utils/host-display-label.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hostWords, isOwnMachineHost, ownPlatform, SERVER_PLATFORM_HEADER, setFollowerLeaderPlatform, thisMachine, thisMachineLabel,
} from '../../src/core/own-machine.js'
import { leaderOnMac, noteLeaderMachine } from '../../src/core/replication/needs-leader.js'
import { answerPlatform, noteAnswerPlatform, withAnswerPlatform } from '../../src/ops/answer-platform.js'
import { getOp } from '../../src/ops/index.js'
import { localHostLabel, localHostWords, hostDisplayLabel, noteServerPlatform, getServerPlatform } from '../../web/src/utils/host-display-label'

afterEach(() => {
  vi.unstubAllEnvs()
  noteServerPlatform({ platform: 'darwin' })
  setFollowerLeaderPlatform(null)
})

describe('the words for the server\'s own machine', () => {
  it('a Mac is "this Mac", any other platform "this computer"', () => {
    expect(thisMachine('darwin')).toBe('this Mac')
    expect(thisMachineLabel('darwin')).toBe('This Mac')
    for (const p of ['linux', 'win32', 'freebsd', 'other']) {
      expect(thisMachine(p)).toBe('this computer')
      expect(thisMachineLabel(p)).toBe('This computer')
    }
  })

  it('the platform is this process\'s, unless WALNUT_LEADER_PLATFORM names one', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', '')
    expect(ownPlatform()).toBe(process.platform)
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    expect(ownPlatform()).toBe('linux')
    expect(thisMachine()).toBe('this computer')
    vi.stubEnv('WALNUT_LEADER_PLATFORM', ' darwin ')
    expect(thisMachine()).toBe('this Mac')
    expect(ownPlatform({ WALNUT_LEADER_PLATFORM: 'linux' })).toBe('linux')
  })

  it('a follower (a host replica, the companion) names its leader\'s machine, never its own; a pin still wins', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', '')
    // A replica on a Linux box of a Mac leader: its copy names no leader machine, so a Mac.
    noteLeaderMachine(undefined)
    expect(ownPlatform()).toBe('darwin')
    expect(thisMachine()).toBe('this Mac')
    expect(leaderOnMac()).toBe(true)
    // A replica (on a Mac, say) of a Linux leader: its copy says linux.
    noteLeaderMachine({ platform: 'linux' })
    expect(ownPlatform()).toBe('linux')
    expect(thisMachine()).toBe('this computer')
    expect(leaderOnMac()).toBe(false)
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    expect(ownPlatform()).toBe('darwin')
    vi.stubEnv('WALNUT_LEADER_PLATFORM', '')
    // The same on a replica that runs on a Mac: its own platform never names the leader's machine.
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      expect(ownPlatform()).toBe('linux')
      noteLeaderMachine(undefined)
      expect(ownPlatform()).toBe('darwin')
    } finally {
      Object.defineProperty(process, 'platform', real)
    }
    // A leader is no follower: its own process's platform.
    vi.stubEnv('WALNUT_LEADER_PLATFORM', '')
    setFollowerLeaderPlatform(null)
    noteLeaderMachine(undefined)
    setFollowerLeaderPlatform(null)
    expect(ownPlatform()).toBe(process.platform)
  })

  it('no host, `local` and `__local__` are the server\'s machine; another host is its name', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    for (const h of [undefined, null, '', 'local', '__local__']) {
      expect(isOwnMachineHost(h)).toBe(true)
      expect(hostWords(h)).toBe('this computer')
    }
    expect(hostWords('__local__', String, 'darwin')).toBe('this Mac')
    expect(hostWords('devbox')).toBe('devbox')
    expect(hostWords('devbox', (h) => `Build box (${h})`)).toBe('Build box (devbox)')
  })
})

describe('an op shaped on another machine words the server\'s machine by the answer\'s platform', () => {
  const headers = (platform?: string) => new Headers(platform ? { [SERVER_PLATFORM_HEADER]: platform } : {})
  const move = getOp('task_move')!
  const pending = { taskId: 't-1', host: '__local__', state: 'pending' }

  it('a Linux server\'s answer reads "this computer", whatever machine the caller is on', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    const out = withAnswerPlatform(() => {
      noteAnswerPlatform(headers('linux'))
      return move.mapResult!({ body: pending, args: {} }) as { outcome?: { said?: string } }
    })
    expect(JSON.stringify(out)).toContain('The move of task t-1 to this computer waits for its running turn to end')
    expect(JSON.stringify(out)).not.toMatch(/\bthis Mac\b/)
  })

  it('an answer that names no platform (a Mac, or an older server) keeps today\'s words, on a caller that is no Mac too', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    const out = withAnswerPlatform(() => {
      noteAnswerPlatform(headers())
      return move.mapResult!({ body: pending, args: {} })
    })
    expect(JSON.stringify(out)).toContain('The move of task t-1 to this Mac waits for its running turn to end')
  })

  it('an op that reaches the server through the ops it calls words it by their answer, and a nested op by its caller\'s', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    const outer = withAnswerPlatform(() => {
      const inner = withAnswerPlatform(() => { noteAnswerPlatform(headers('linux')); return answerPlatform() })
      return { inner, outer: answerPlatform(), nested: withAnswerPlatform(() => answerPlatform()) }
    })
    expect(outer).toEqual({ inner: 'linux', outer: 'linux', nested: 'linux' })
  })

  it('outside an op call it is this process\'s platform', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    expect(answerPlatform()).toBe('linux')
    expect(withAnswerPlatform(() => answerPlatform())).toBe('darwin')
  })
})

describe('the web console words its server\'s machine by the platform GET /api/config names', () => {
  it('a Mac until the server says otherwise; a replica names its leader\'s machine, so its answer is taken too', () => {
    expect(localHostLabel()).toBe('This Mac')
    expect(hostDisplayLabel('__local__')).toBe('This Mac')
    noteServerPlatform({ config: {} })
    expect(getServerPlatform()).toBe('darwin')
    // A replica of a Mac leader on a Linux box answers darwin (ownPlatform reads its leader), and
    // one of a Linux leader answers linux: either way the answer is the leader's machine.
    noteServerPlatform({ platform: 'darwin', role: 'replica' })
    expect(localHostWords()).toBe('this Mac')
    noteServerPlatform({ platform: 'linux', role: 'replica' })
    expect(localHostWords()).toBe('this computer')
    noteServerPlatform({ platform: 'darwin' })
    noteServerPlatform({ platform: 'linux', role: 'leader' })
    expect(localHostLabel()).toBe('This computer')
    expect(localHostWords()).toBe('this computer')
    expect(hostDisplayLabel(undefined)).toBe('This computer')
    expect(hostDisplayLabel('devbox')).toBe('devbox')
  })
})
