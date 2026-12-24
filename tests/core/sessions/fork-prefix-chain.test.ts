/**
 * A fork of a fork: the history it shows is what its CLI holds, each row once (fork-prefix.ts).
 *
 * `claude --resume <parent> --fork-session` starts the fork's transcript as a copy of what it
 * resumed, written with the fork's first turn. So a parent that is a fork itself and ran a turn
 * already holds its own ancestors, and one made by a rewind holds them only up to its rewind
 * point. 2026-12-23: the ancestors' transcripts were laid end to end, whole, and only the newest
 * rewind point cut them. Until its first turn a fork of a fork showed its grandparent twice, with
 * the turns its parent's rewind had taken back.
 *
 * Every kind of fork goes through this one join (a side thread, a chat's copy, a task's fork, a
 * moved session, a rewind's copy): they differ in who starts them, never in what the CLI copies.
 * The transcripts here are written as the CLI writes them, the rows come from the reader itself,
 * and what a fork with no turn yet is started from is asked of the rule that starts it
 * (providers/untouched-fork.ts). The last tests walk every chain of up to three forks, read whole
 * and read as windows: a new shape that shows anything but what its CLI holds fails there.
 */
import { describe, it, expect, vi } from 'vitest'

type Line = Record<string, unknown> & { uuid: string }

const records = vi.hoisted(() => new Map<string, Record<string, unknown>>())
const files = vi.hoisted(() => new Map<string, Array<Record<string, unknown>>>())
/** Sessions whose transcript is too long for one read: sid -> the lines of its end that a read returns. */
const windows = vi.hoisted(() => new Map<string, number>())

vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async (sid: string) => records.get(sid) ?? null }))
vi.mock('../../../src/core/session-history.js', async () => {
  const { parseSessionMessages } = await import('../../../src/core/history-parse.js')
  return {
    rewriteHistoryRemoteImages: async (m: unknown) => m,
    // The head of a transcript: these are short, so the whole of it. None for a session that ran no turn.
    readSessionHistoryRange: async (sid: string) => {
      const lines = files.get(sid)
      return lines ? { messages: parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n'), fileSize: 1 } : null
    },
  }
})
vi.mock('../../../src/core/sessions/session-lifecycle.js', async () => {
  const { parseSessionMessages } = await import('../../../src/core/history-parse.js')
  return {
    // A session's own transcript, as its host reads it: nothing for one that ran no turn.
    readProviderSessionHistory: async (sid: string) => {
      const lines = files.get(sid) ?? []
      const read = windows.has(sid) ? lines.slice(-windows.get(sid)!) : lines
      return { messages: parseSessionMessages(read.map((l) => JSON.stringify(l)).join('\n') + '\n'), windowed: windows.has(sid) }
    },
  }
})

import { forkBeganAt } from '../../../src/core/sessions/fork-join.js'
import { readForkPrefix, joinForkPrefix, sourceHoldsEarlier } from '../../../src/core/sessions/fork-prefix.js'
import { lastRowKeptByRewind } from '../../../src/core/sessions/session-rewind.js'
import { parseSessionMessages } from '../../../src/core/history-parse.js'
import { forkAgainFrom } from '../../../src/providers/untouched-fork.js'

let seq = 0
const uuid = () => `0199dd01-0000-4000-8000-${String(++seq).padStart(12, '0')}`
const stamp = () => new Date(Date.UTC(2026, 11, 23) + seq * 1000).toISOString()
const rowsOf = (lines: readonly Line[]) => parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
const own = (sid: string) => files.get(sid) as Line[] | undefined

/**
 * What a session's CLI holds: its transcript, or before its first turn the copy its start makes,
 * of the session the fork rule names (the nearest ancestor that has a transcript), up to the line
 * its own rewind resumes at.
 */
async function held(sid: string): Promise<Line[]> {
  const mine = own(sid)
  if (mine) return mine
  const again = await forkAgainFrom(records.get(sid) as never, {
    found: async (s) => files.has(s),
    rowOf: async (s) => records.get(s) as never,
  })
  if (!again) return []
  const from = own(again.parent)!
  return again.rewoundAt ? from.slice(0, from.findIndex((l) => l.uuid === again.rewoundAt) + 1) : from
}

/** One turn, filed as the CLI files it: a fork's transcript starts as the copy, with its first turn. */
async function turn(sid: string, ask: string): Promise<void> {
  const lines = own(sid) ?? (await held(sid)).map((l) => ({ ...l, sessionId: sid }))
  const asked = uuid()
  lines.push({ type: 'user', uuid: asked, parentUuid: lines.at(-1)?.uuid ?? null, sessionId: sid, timestamp: stamp(), message: { role: 'user', content: ask } })
  lines.push({ type: 'assistant', uuid: uuid(), parentUuid: asked, sessionId: sid, timestamp: stamp(), message: { id: `msg_${seq}`, role: 'assistant', content: [{ type: 'text', text: `re: ${ask}` }] } })
  files.set(sid, lines)
}
const turns = async (sid: string, ...asks: string[]) => { for (const ask of asks) await turn(sid, ask) }

const root = (sid: string) => { records.set(sid, { claudeSessionId: sid, cwd: '/work/a' }) }
/** A copy with nothing taken back: a side thread, a chat's copy, a task's fork, a moved session. */
const fork = (sid: string, from: string, extra: Record<string, unknown> = {}) => {
  records.set(sid, { claudeSessionId: sid, forkedFromSessionId: from, cwd: '/work/a', ...extra })
}
/** A rewind's copy, as session-rewind.ts records it: the line its CLI resumes at and the last row it keeps. */
function rewindCopy(sid: string, from: string, backTo?: string): void {
  const lines = own(from)!
  const rows = rowsOf(lines)
  const asks = rows.filter((r) => r.role === 'user')
  const target = backTo ? asks.find((r) => r.text === backTo)! : asks.at(-1)!
  const at = lines.findIndex((l) => l.uuid === target.msgId)
  fork(sid, from, { rewoundAtMessageUuid: lines[at - 1]!.uuid, rewoundAtRowId: lastRowKeptByRewind(rows, target) })
}

/** What the session's panel is given: its own rows under what it inherits (the join every history read makes). */
async function answered(sid: string): Promise<Pick<ReturnType<typeof joinForkPrefix>, 'messages' | 'earlierInSource'>> {
  const rec = records.get(sid)!
  const mine = rowsOf(own(sid) ?? [])
  if (!rec.forkedFromSessionId) return { messages: mine }
  const prefix = await readForkPrefix(rec as never, sid)
  return joinForkPrefix(prefix.messages, mine)
}
const shown = async (sid: string): Promise<string[]> => (await answered(sid)).messages.map((r) => r.text)
const holds = async (sid: string) => rowsOf(await held(sid)).map((r) => r.text)
const re = (...asks: string[]) => asks.flatMap((a) => [a, `re: ${a}`])

type Step = { kind: 'plain' | 'rewind'; turned: boolean }
/** Every chain of one to three forks under a root: the last one is looked at, each above it ran turns of its own or none. */
function everyChain(): Step[][] {
  const chains: Step[][] = []
  const grow = (above: Step[]): void => {
    for (const kind of ['plain', 'rewind'] as const) {
      // A rewind reads its source's transcript: a source that ran no turn has none to go back in.
      if (kind === 'rewind' && above.length && !above.at(-1)!.turned) continue
      chains.push([...above, { kind, turned: false }])
      if (above.length < 2) for (const turned of [true, false]) grow([...above, { kind, turned }])
    }
  }
  grow([])
  return chains
}
const labelOf = (chain: Step[]) => chain.map((s, i) => `${s.kind}${i < chain.length - 1 ? (s.turned ? ' (ran turns)' : ' (no turn)') : ''}`).join(' > ')
/** Builds `chain` under a root of three turns, its sessions named `<tag>-<depth>`; answers the last one's id. */
async function build(tag: string, chain: Step[]): Promise<string> {
  const name = (i: number) => `${tag}-${i}`
  root(name(0))
  await turns(name(0), `${name(0)} one`, `${name(0)} two`, `${name(0)} three`)
  for (const [i, step] of chain.entries()) {
    const sid = name(i + 1)
    if (step.kind === 'rewind') rewindCopy(sid, name(i)); else fork(sid, name(i))
    if (step.turned) await turns(sid, `${sid} one`, `${sid} two`)
  }
  return name(chain.length)
}

describe('the history a fork of a fork shows', () => {
  it('a copy of a copy that ran a turn shows its grandparent once, before its first turn and after', async () => {
    root('a'); await turns('a', 'a one', 'a two')
    fork('b', 'a'); await turn('b', 'b one')
    fork('c', 'b')
    expect(await shown('c')).toEqual(re('a one', 'a two', 'b one'))
    await turn('c', 'c one')
    expect(await shown('c')).toEqual(re('a one', 'a two', 'b one', 'c one'))
  })

  it('a rewind\'s copy of a rewind\'s copy shows nothing either rewind took back', async () => {
    root('r'); await turns('r', 'r one', 'r two', 'r taken back')
    rewindCopy('s', 'r', 'r taken back'); await turns('s', 's one', 's taken back')
    rewindCopy('t', 's', 's taken back')
    expect(await shown('t')).toEqual(re('r one', 'r two', 's one'))
    await turn('t', 't one')
    expect(await shown('t')).toEqual(re('r one', 'r two', 's one', 't one'))
  })

  it('a rewind back to a row the copy inherited ends there', async () => {
    root('p'); await turns('p', 'p one', 'p two')
    fork('q', 'p'); await turn('q', 'q one')
    rewindCopy('u', 'q', 'p two')
    expect(await shown('u')).toEqual(re('p one'))
  })

  it('a fork of a copy that ran no turn shows what its CLI is started from: what that copy shows, cut at its rewind point', async () => {
    // The copy has no transcript to fork, so its fork is started from the copy's own source, at the
    // copy's rewind point (untouched-fork.ts). 2026-12-23: the point was left behind, and the fork
    // held and showed the turn the rewind had taken back.
    root('k'); await turns('k', 'k one', 'k taken back')
    rewindCopy('l', 'k', 'k taken back')
    expect(await shown('l')).toEqual(re('k one'))
    fork('m', 'l')
    expect(await holds('m')).toEqual(re('k one'))
    expect(await shown('m')).toEqual(re('k one'))
    await turn('m', 'm one')
    expect(await shown('m')).toEqual(re('k one', 'm one'))
    // The same two forks deep, and for a fork of that fork before either ran.
    fork('n', 'm2'); fork('m2', 'l')
    expect(await holds('n')).toEqual(re('k one'))
    expect(await shown('n')).toEqual(re('k one'))
  })

  it('a parent too long for one read: what it inherited, then the window read of it, each row once', async () => {
    root('g'); await turns('g', 'g one', 'g two')
    fork('w', 'g'); await turns('w', 'w one', 'w two')
    fork('x', 'w')
    // The window begins after the copy: the rows between are not read, and nothing is there twice.
    windows.set('w', 2)
    let prefix = await readForkPrefix(records.get('x') as never, 'x')
    expect(prefix.messages.map((r) => r.text)).toEqual(re('g one', 'g two', 'w two'))
    expect(prefix.windowed).toBe(true)
    // The window begins inside the copy: it takes over from the first row both hold, and the rows are whole.
    windows.set('w', 6)
    prefix = await readForkPrefix(records.get('x') as never, 'x')
    expect(prefix.messages.map((r) => r.text)).toEqual(re('g one', 'g two', 'w one', 'w two'))
    windows.delete('w')
  })

  it('a source read from after the fork was made gives the chain below it nothing, the join of the fork that shares no row with it marks that, and a fork that copied from the first message is found whole', async () => {
    root('v'); await turns('v', 'v one', 'v two')
    fork('v1', 'v'); await turn('v1', 'v1 one')
    fork('v2', 'v1')
    await turns('v', 'v three', 'v four', 'v five')
    windows.set('v', 4)
    // The join cannot tell a copy of the whole conversation from one of its later part; the heads of the sources can.
    const earlierPart = (sid: string) => sourceHoldsEarlier(records.get(sid) as never, sid, forkBeganAt(rowsOf(own(sid)!)))
    // The fork's copy holds what it was made from; "v four" and "v five" were written after it.
    const first = await answered('v1')
    expect(first.messages.map((r) => r.text)).toEqual(re('v one', 'v two', 'v1 one'))
    expect(first.earlierInSource).toBe(true)
    expect(await earlierPart('v1'), 'the fork holds the first message: nothing is above it').toBe(false)
    // A fork of that fork reads as its parent does, before its first turn and after. Its parent's
    // rows are its earlier part, so it says nothing of the sort.
    for (const turned of [false, true]) {
      if (turned) await turn('v2', 'v2 one')
      const second = await answered('v2')
      expect(second.messages.map((r) => r.text)).toEqual(re('v one', 'v two', 'v1 one', ...(turned ? ['v2 one'] : [])))
      expect(second.earlierInSource).toBeUndefined()
    }
    // The parent goes on too, and is read from after its fork was made: nothing of either is the fork's.
    await turns('v1', 'v1 two', 'v1 three')
    windows.set('v1', 2)
    const third = await answered('v2')
    expect(third.messages.map((r) => r.text)).toEqual(re('v one', 'v two', 'v1 one', 'v2 one'))
    expect(third.earlierInSource).toBe(true)
    expect(await earlierPart('v2')).toBe(false)
    windows.delete('v'); windows.delete('v1')
  })

  it('a copy that went back to a row above its parent\'s window is still cut there', async () => {
    // The parent went on until a read of it no longer reaches the row: the row is among what the
    // parent inherited, which stays above its window.
    root('h'); await turns('h', 'h one', 'h two', 'h three')
    fork('i', 'h'); await turns('i', 'i one', 'i two')
    rewindCopy('j', 'i', 'h two')
    await turns('i', 'i three', 'i four')
    windows.set('i', 4)
    expect(await shown('j')).toEqual(re('h one'))
    windows.delete('i')
  })

  it('a window that begins in the middle of a reply shows the reply whole: the row that was inherited', async () => {
    // A read begins at any line, and a reply of several lines is one row. The parent copied a reply
    // of two lines (its words, then a tool call), and the read of the parent begins at the second.
    root('n'); await turn('n', 'n one')
    const lines = own('n')!
    const asked = uuid()
    lines.push({ type: 'user', uuid: asked, parentUuid: lines.at(-1)!.uuid, sessionId: 'n', timestamp: stamp(), message: { role: 'user', content: 'n two' } })
    const reply = `msg_${seq}`
    const words = uuid()
    lines.push({ type: 'assistant', uuid: words, parentUuid: asked, sessionId: 'n', timestamp: stamp(), message: { id: reply, role: 'assistant', content: [{ type: 'text', text: 're: n two' }] } })
    lines.push({ type: 'assistant', uuid: uuid(), parentUuid: words, sessionId: 'n', timestamp: stamp(), message: { id: reply, role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_n2', name: 'Bash', input: { command: 'ls' } }] } })
    fork('o', 'n'); await turn('o', 'o one')
    fork('z', 'o')
    // The parent's seven lines end with the reply's second line and its own turn.
    expect(own('o')!.length).toBe(7)
    windows.set('o', 3)
    const prefix = await readForkPrefix(records.get('z') as never, 'z')
    expect(prefix.messages.map((r) => r.text)).toEqual(re('n one', 'n two', 'o one'))
    expect(prefix.messages.filter((r) => r.msgId === reply).length).toBe(1)
    windows.delete('o')
  })

  it('a window that reaches above what was inherited is kept whole: its source went on and is read from later', async () => {
    root('d'); await turns('d', 'd one', 'd two', 'd three')
    fork('e', 'd'); await turn('e', 'e one')
    fork('f', 'e')
    rewindCopy('f2', 'e', 'd three')
    await turns('d', 'd four', 'd five')
    // The source is read from its third turn, its fork from the second.
    windows.set('d', 6); windows.set('e', 6)
    expect(await shown('f')).toEqual(re('d two', 'd three', 'e one'))
    // A copy that went back to a row only the fork's window holds is cut there.
    expect(await shown('f2')).toEqual(re('d two'))
    windows.delete('d'); windows.delete('e')
  })

  it('every chain of up to three forks shows what its CLI holds, each row once, before the first turn and after', async () => {
    const chains = everyChain()
    expect(chains.length).toBe(26)
    const wrong: string[] = []
    for (const [n, chain] of chains.entries()) {
      const leaf = await build(`c${n}`, chain)
      const check = async (when: string): Promise<void> => {
        const got = await shown(leaf)
        const want = await holds(leaf)
        if (JSON.stringify(got) !== JSON.stringify(want) || new Set(got).size !== got.length) {
          wrong.push(`${labelOf(chain)}, ${when}: shows ${JSON.stringify(got)}, holds ${JSON.stringify(want)}`)
        }
      }
      await check('before its first turn')
      await turn(leaf, `${leaf} first`)
      await check('after its first turn')
    }
    expect(wrong).toEqual([])
  })

  it('the same chains with every transcript read as a window show the same, less only what no read reached', async () => {
    // Each read lacks its transcript's first turn, which is the root's first turn in every one of
    // them (a fork's transcript starts as the copy): that turn is the one thing no read reaches.
    const wrong: string[] = []
    for (const [n, chain] of everyChain().entries()) {
      const tag = `v${n}`
      const leaf = await build(tag, chain)
      const unread = re(`${tag}-0 one`)
      const windowed = [...files.keys()].filter((sid) => sid.startsWith(`${tag}-`))
      for (const sid of windowed) windows.set(sid, own(sid)!.length - 2)
      const got = await shown(leaf)
      const want = (await holds(leaf)).filter((w) => !unread.includes(w))
      if (JSON.stringify(got) !== JSON.stringify(want) || new Set(got).size !== got.length) {
        wrong.push(`${labelOf(chain)}, before its first turn: shows ${JSON.stringify(got)}, holds (less the unread turn) ${JSON.stringify(want)}`)
      }
      for (const sid of windowed) windows.delete(sid)
    }
    expect(wrong).toEqual([])
  })
})
