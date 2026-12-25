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
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type Line = Record<string, unknown> & { uuid: string }

const records = vi.hoisted(() => new Map<string, Record<string, unknown>>())
const files = vi.hoisted(() => new Map<string, Array<Record<string, unknown>>>())
/** Sessions whose transcript is too long for one read: sid -> the lines of its end that a read returns. */
const windows = vi.hoisted(() => new Map<string, number>())
/** The reads of a transcript up to a time (a source read at a fork point), in the order they were made. */
const partReads = vi.hoisted(() => [] as Array<{ sid: string; before: string }>)
/** Sessions such a read cannot serve: 'unreadable' (it went back in place, a journal) or 'away' (its host). */
const partFails = vi.hoisted(() => new Map<string, 'unreadable' | 'away'>())
/** The most rows such a read brings of a session (a page's worth); every row before the time when not set. */
const partRows = vi.hoisted(() => new Map<string, number>())
/** Sessions whose transcript is kept only in remote storage on this machine. */
const remoteOnly = vi.hoisted(() => new Set<string>())
/** The rows given to the picture rewrite (a source on another host, drawn by the session that shows it), in the order they were asked. */
const drawn = vi.hoisted(() => [] as Array<{ rows: number; host: unknown; sid: unknown; shownBy: unknown }>)

vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async (sid: string) => records.get(sid) ?? null }))
vi.mock('../../../src/core/session-history.js', async () => {
  const { parseSessionMessages } = await import('../../../src/core/history-parse.js')
  return {
    rewriteHistoryRemoteImages: async (m: unknown[], host: unknown, sid: unknown, _cwd: unknown, o?: { shownBy?: unknown }) => { drawn.push({ rows: m.length, host, sid, shownBy: o?.shownBy }); return m },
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
vi.mock('../../../src/core/history-remote/loading.js', () => ({ remoteOnlyHere: async (sid: string) => remoteOnly.has(sid) }))
vi.mock('../../../src/core/session-history-pages.js', async () => {
  const { parseSessionMessages } = await import('../../../src/core/history-parse.js')
  return {
    // One older page of a transcript, cut by stamp as the reader cuts it: its newest rows older than `before`.
    readSessionHistoryBefore: async (sid: string, _cwd: unknown, _host: unknown, before: string) => {
      partReads.push({ sid, before })
      const fails = partFails.get(sid)
      if (fails === 'away') throw new Error('the host is away')
      if (fails === 'unreadable') return null
      const lines = files.get(sid) ?? []
      const older = parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n').filter((m) => m.timestamp < before)
      const most = partRows.get(sid) ?? older.length
      return { messages: older.slice(Math.max(0, older.length - most)), reachedStart: most >= older.length, windowsRead: 1 }
    },
  }
})

import { forkBeganAt } from '../../../src/core/sessions/fork-join.js'
import { readForkPrefix, joinForkPrefix, sourceHoldsEarlier, olderPageSource, _resetSourcePartsForTests } from '../../../src/core/sessions/fork-prefix.js'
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
/**
 * A rewind's copy, as session-rewind.ts records it: the line its CLI resumes at and the last row it keeps.
 * Answers where the message it went back to stands among its source's lines: its copy ends before it.
 */
function rewindCopy(sid: string, from: string, backTo?: string): number {
  const lines = own(from)!
  const rows = rowsOf(lines)
  const asks = rows.filter((r) => r.role === 'user')
  const target = backTo ? asks.find((r) => r.text === backTo)! : asks.at(-1)!
  const at = lines.findIndex((l) => l.uuid === target.msgId)
  fork(sid, from, { rewoundAtMessageUuid: lines[at - 1]!.uuid, rewoundAtRowId: lastRowKeptByRewind(rows, target) })
  return at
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

/** A root of `n` turns, named `<sid> 1` to `<sid> n`. */
async function longRoot(sid: string, n: number): Promise<void> {
  root(sid)
  for (let i = 1; i <= n; i++) await turn(sid, `${sid} ${i}`)
}
/** The rows of the turns `from` to `to` of a session whose turns are named by their number. */
const span = (sid: string, from: number, to: number): string[] => re(...Array.from({ length: to - from + 1 }, (_, k) => `${sid} ${from + k}`))
const texts = (rows: ReadonlyArray<{ text: string }>): string[] => rows.map((r) => r.text)

/**
 * A fork of a source that was compacted before it was made, as its CLI writes it: the line it
 * queued (its first message, sent before the CLI wrote anything), the copy (what the CLI holds:
 * the source's lines from `copyFrom` on, ids kept), then that message's turn. The copy is long
 * enough that the parser reads the queued line as a row of its own, as in a real fork.
 * `queued: false`: a fork whose first message was not queued above its copy.
 * `backTo`: a rewind's copy that went back to that message of its source: its copy ends at the line before it.
 */
async function forkAfterCompaction(sid: string, from: string, copyFrom: number, ask: string, o: { queued?: boolean; backTo?: string } = {}): Promise<void> {
  let upTo: number | undefined
  if (o.backTo) upTo = rewindCopy(sid, from, o.backTo); else fork(sid, from)
  const copy = own(from)!.slice(copyFrom, upTo).map((l) => ({ ...l, sessionId: sid }))
  const above: Array<Record<string, unknown>> = []
  if (o.queued !== false) {
    seq++
    above.push({ type: 'queue-operation', operation: 'enqueue', timestamp: stamp(), sessionId: sid, content: ask })
    above.push({ type: 'queue-operation', operation: 'dequeue', timestamp: stamp(), sessionId: sid })
  }
  files.set(sid, [...above, ...copy])
  await turn(sid, ask)
}

/**
 * A fork whose first send is the first line of its transcript, a user line under an id of its own
 * (no queue line), then its copy, then the reply. 2026-12-24: one real fork, and the source of
 * another, begin so.
 */
function forkWithSendAboveCopy(sid: string, from: string, copyFrom: number, ask: string): void {
  fork(sid, from)
  const copy = own(from)!.slice(copyFrom).map((l) => ({ ...l, sessionId: sid }))
  const sent = uuid()
  const first = { type: 'user', uuid: sent, parentUuid: null, sessionId: sid, timestamp: stamp(), message: { role: 'user', content: ask } }
  const reply = { type: 'assistant', uuid: uuid(), parentUuid: sent, sessionId: sid, timestamp: stamp(), message: { id: `msg_${seq}`, role: 'assistant', content: [{ type: 'text', text: `re: ${ask}` }] } }
  files.set(sid, [first, ...copy, reply])
}

/** What the session's panel is given when its page pages on into a fork's source: the sources read at the fork point. */
async function answeredAtForkPoint(sid: string): Promise<ReturnType<typeof joinForkPrefix> & { prefix: Awaited<ReturnType<typeof readForkPrefix>> }> {
  const mine = rowsOf(own(sid) ?? [])
  const prefix = await readForkPrefix(records.get(sid) as never, sid, { rows: mine })
  return { ...joinForkPrefix(prefix.messages, mine), prefix }
}

describe('a source too long to read whole, read at the fork point (2026-12-24)', () => {
  beforeEach(() => { _resetSourcePartsForTests(); partReads.length = 0; partFails.clear(); partRows.clear(); remoteOnly.clear() })
  afterEach(() => { windows.clear() })

  it('a source read as its end, written after the fork was made, is read up to when the fork was made: the rows it copied last, joined by their ids', async () => {
    await longRoot('la', 40)
    await forkAfterCompaction('lb', 'la', 20, 'lb one')
    await turns('la', 'la later one', 'la later two', 'la later three')
    windows.set('la', 4)
    partRows.set('la', 30)
    // The fork's rows as its transcript reads: the line it queued, the copy, that message's turn.
    const mine = rowsOf(own('lb')!)
    expect(mine[0]!.msgId).toMatch(/^queue-/)
    expect(texts(mine)).toEqual(['lb one', ...span('la', 11, 40), 'lb one', 're: lb one'])
    // A reader that cannot page on into the source (a page open since before this): the fork's own
    // rows, its first message there twice, and the word that the earlier part is in the source.
    const asEver = await answered('lb')
    expect(asEver.earlierInSource).toBe(true)
    expect(texts(asEver.messages)).toEqual(texts(mine))
    expect(partReads).toEqual([])

    const at = await answeredAtForkPoint('lb')
    expect(partReads).toEqual([{ sid: 'la', before: mine[0]!.timestamp }])
    expect(texts(at.prefix.messages)).toEqual(span('la', 26, 40))
    expect(at.prefix).toMatchObject({ windowed: true, older: { sid: 'la' } })
    // Nothing the source wrote later, the first message once, and the fork's own part begins after its copy.
    expect(texts(at.messages)).toEqual([...span('la', 11, 40), 'lb one', 're: lb one'])
    expect(at.forkBoundaryIndex).toBe(60)
    expect(at.earlierInSource).toBeUndefined()

    // A read that reaches above where the copy begins: those rows come first, each row once.
    _resetSourcePartsForTests()
    partRows.set('la', 70)
    const more = await answeredAtForkPoint('lb')
    expect(texts(more.messages)).toEqual([...span('la', 6, 40), 'lb one', 're: lb one'])
    expect(more.forkBoundaryIndex).toBe(70)
  })

  it('the part read there crosses to its host once: the same read again, and the one at the fork\'s next turn, read nothing of the source there', async () => {
    await longRoot('ma', 40)
    await forkAfterCompaction('mb', 'ma', 20, 'mb one')
    await turns('ma', 'ma later one', 'ma later two')
    windows.set('ma', 4)
    partRows.set('ma', 30)
    const first = await answeredAtForkPoint('mb')
    expect(partReads.length).toBe(1)
    await answeredAtForkPoint('mb')
    await turn('mb', 'mb two')
    const next = await answeredAtForkPoint('mb')
    expect(partReads.length).toBe(1)
    expect(texts(next.messages)).toEqual([...texts(first.messages), 'mb two', 're: mb two'])
    expect(next.forkBoundaryIndex).toBe(first.forkBoundaryIndex)
    // What is kept is bounded, so a part can be gone: it costs its read again and reads the same.
    _resetSourcePartsForTests()
    const again = await answeredAtForkPoint('mb')
    expect(partReads.length).toBe(2)
    expect(texts(again.messages)).toEqual(texts(next.messages))
  })

  // 2026-12-24: a part was kept by its points alone, and it ends at the last row the fork copied. A read made
  // while the CLI still wrote the copy kept a part that ended in the middle of it, and every later read got it.
  it('a part read while the fork\'s copy was still being written is not the part of the finished copy: that one is read anew', async () => {
    await longRoot('na', 40)
    fork('nb', 'na')
    const copy = own('na')!.slice(20).map((l) => ({ ...l, sessionId: 'nb' }))
    seq++
    const above = [
      { type: 'queue-operation', operation: 'enqueue', timestamp: stamp(), sessionId: 'nb', content: 'nb one' },
      { type: 'queue-operation', operation: 'dequeue', timestamp: stamp(), sessionId: 'nb' },
    ]
    await turns('na', 'na later one', 'na later two')
    windows.set('na', 4)
    partRows.set('na', 60)
    // Half of the copy is written (the turns 11 to 25 of 11 to 40): the part ends at the last row copied so far.
    files.set('nb', [...above, ...copy.slice(0, 30)] as Line[])
    const during = await answeredAtForkPoint('nb')
    expect(partReads.length).toBe(1)
    expect(texts(during.prefix.messages).at(-1)).toBe('re: na 25')
    // The copy is whole and its turn ran: the part ends at the copy's last row, as a first read gives it.
    files.set('nb', [...above, ...copy] as Line[])
    await turn('nb', 'nb one')
    const after = await answeredAtForkPoint('nb')
    expect(partReads.length).toBe(2)
    expect(texts(after.prefix.messages).at(-1)).toBe('re: na 40')
    _resetSourcePartsForTests()
    const fresh = await answeredAtForkPoint('nb')
    expect(texts(after.messages)).toEqual(texts(fresh.messages))
    expect(after.forkBoundaryIndex).toBe(fresh.forkBoundaryIndex)
    // The finished copy's part is kept as any other: the next turn reads nothing of the source.
    await turn('nb', 'nb two')
    await answeredAtForkPoint('nb')
    expect(partReads.length).toBe(3)
  })

  it('a part kept is drawn for the session that shows it at every read: its pictures are planned again, and its host is not asked again', async () => {
    await longRoot('va', 40)
    // The source runs on another host; the fork on this machine.
    records.set('va', { ...records.get('va'), host: 'acme-box' })
    await forkAfterCompaction('vb', 'va', 20, 'vb one')
    await turns('va', 'va later one', 'va later two')
    windows.set('va', 4)
    partRows.set('va', 30)
    drawn.length = 0
    await answeredAtForkPoint('vb')
    await answeredAtForkPoint('vb')
    expect(partReads.length).toBe(1)
    // The part's 30 rows, at both reads (beside the source's end as read, 4 rows each time).
    expect(drawn.filter((d) => d.rows === 30)).toEqual([1, 2].map(() => ({ rows: 30, host: 'acme-box', sid: 'va', shownBy: { sessionId: 'vb', host: '' } })))
    expect(drawn.length).toBe(4)
  })

  it('at most eight parts are kept: the one read longest ago goes, and costs its read again', async () => {
    await longRoot('na', 40)
    const forks = Array.from({ length: 9 }, (_, k) => `nb${k}`)
    for (const sid of forks) await forkAfterCompaction(sid, 'na', 20, `${sid} one`)
    await turns('na', 'na later one', 'na later two')
    windows.set('na', 4)
    partRows.set('na', 30)
    for (const sid of forks) await answeredAtForkPoint(sid)
    expect(partReads.length).toBe(9)
    await answeredAtForkPoint(forks[8]!)
    expect(partReads.length).toBe(9)
    await answeredAtForkPoint(forks[0]!)
    expect(partReads.length).toBe(10)
  })

  it('a part is a page\'s worth, its newest 400 rows, and says its source holds more', async () => {
    await longRoot('pa', 260)
    // The copy: the source's last 30 turns.
    await forkAfterCompaction('pb', 'pa', 460, 'pb one')
    await turns('pa', 'pa later one', 'pa later two')
    windows.set('pa', 4)
    const at = await answeredAtForkPoint('pb')
    expect(at.prefix.messages.length).toBe(400)
    expect(at.prefix.messages[0]!.text).toBe('pa 61')
    expect(at.prefix).toMatchObject({ windowed: true, older: { sid: 'pa' } })
    expect(texts(at.messages)).toEqual([...span('pa', 61, 260), 'pb one', 're: pb one'])
    expect(at.forkBoundaryIndex).toBe(400)
  })

  it('a part ends at the last row the fork copied, however much its source wrote after that row before the fork was made (a rewind\'s copy cut far back)', async () => {
    await longRoot('ea', 450)
    // The copy went back to the source's 231st turn long after the source ran it. It holds turns 201 to
    // 230 (the source was compacted before them), and 440 rows of the source stand after its last row.
    await forkAfterCompaction('eb', 'ea', 400, 'eb one', { backTo: 'ea 231' })
    await turns('ea', 'ea later one', 'ea later two')
    windows.set('ea', 4)
    const mine = rowsOf(own('eb')!)
    expect(texts(mine)).toEqual(['eb one', ...span('ea', 201, 230), 'eb one', 're: eb one'])
    const at = await answeredAtForkPoint('eb')
    // One read, up to when the copy was made: all 900 rows the source held then.
    expect(partReads).toEqual([{ sid: 'ea', before: mine[0]!.timestamp }])
    // A page's worth counted back from the last row copied, and nothing the rewind took back.
    // 2026-12-24: the part was the read's newest 400 rows (turns 251 to 450), none of them the copy's:
    // the join found nothing shared and the copy said its earlier part was in its source.
    expect(texts(at.prefix.messages)).toEqual(span('ea', 31, 230))
    expect(at.prefix).toMatchObject({ windowed: true, older: { sid: 'ea' } })
    expect(texts(at.messages)).toEqual([...span('ea', 31, 230), 'eb one', 're: eb one'])
    expect(at.forkBoundaryIndex).toBe(400)
    expect(at.earlierInSource).toBeUndefined()
    // Kept as read: the same rows at the fork's next turn, with no second read of the source.
    await turn('eb', 'eb two')
    const next = await answeredAtForkPoint('eb')
    expect(partReads.length).toBe(1)
    expect(texts(next.messages)).toEqual([...texts(at.messages), 'eb two', 're: eb two'])
  })

  it('a part too large to keep is used and not kept', async () => {
    await longRoot('qa', 30)
    // The last turn before the fork: more characters in one row than a kept part may hold.
    const long = 'x'.repeat(1_100_000)
    await turn('qa', long)
    await forkAfterCompaction('qb', 'qa', 2, 'qb one')
    await turns('qa', 'qa later one', 'qa later two')
    windows.set('qa', 4)
    const at = await answeredAtForkPoint('qb')
    // Its newest row, whatever its size, and no more than fits beside it.
    expect(at.prefix.messages.map((r) => r.text.length)).toEqual([long.length + 4])
    expect(at.prefix.older).toEqual({ sid: 'qa' })
    expect(at.messages.length).toBe(62)
    expect(texts(at.messages.slice(-2))).toEqual(['qb one', 're: qb one'])
    expect(at.forkBoundaryIndex).toBe(60)
    expect(partReads.length).toBe(1)
    await answeredAtForkPoint('qb')
    expect(partReads.length).toBe(2)
  })

  it('a fork with no line queued above its copy has its source read up to where the copy begins: what is older comes first', async () => {
    await longRoot('ra', 40)
    await forkAfterCompaction('rb', 'ra', 20, 'rb one', { queued: false })
    await turns('ra', 'ra later one', 'ra later two')
    windows.set('ra', 4)
    partRows.set('ra', 12)
    const mine = rowsOf(own('rb')!)
    const at = await answeredAtForkPoint('rb')
    expect(partReads).toEqual([{ sid: 'ra', before: mine[0]!.timestamp }])
    expect(at.prefix).toMatchObject({ windowed: true, older: { sid: 'ra' } })
    expect(texts(at.messages)).toEqual([...span('ra', 5, 40), 'rb one', 're: rb one'])
    expect(at.forkBoundaryIndex).toBe(12)
    // A read that reaches the source's first row: the conversation whole, and nothing left to page.
    _resetSourcePartsForTests()
    partRows.delete('ra')
    const whole = await answeredAtForkPoint('rb')
    expect(whole.prefix.windowed).toBe(false)
    expect(whole.prefix.older).toBeUndefined()
    expect(texts(whole.messages)).toEqual([...span('ra', 1, 40), 'rb one', 're: rb one'])
    expect(whole.forkBoundaryIndex).toBe(20)
  })

  it('a fork of a fork whose middle one is read as its end shows nothing the first source wrote after the middle one was made', async () => {
    await longRoot('sa', 40)
    await forkAfterCompaction('sb', 'sa', 20, 'sb 1')
    await turns('sa', 'sa later one', 'sa later two')
    for (let i = 2; i <= 40; i++) await turn('sb', `sb ${i}`)
    // The fork looked at copied the middle one from its 11th turn on (the two lines it queued, its copy, ten turns).
    await forkAfterCompaction('sc', 'sb', 82, 'sc one')
    await turns('sb', 'sb later one', 'sb later two')
    windows.set('sa', 4)
    windows.set('sb', 4)
    const mine = rowsOf(own('sc')!)
    expect(texts(mine)).toEqual(['sc one', ...span('sb', 11, 40), 'sc one', 're: sc one'])
    // A reader that cannot page on into a source: the clock reads the first row of the middle one's
    // end, so what the first source wrote before it stands above the fork.
    expect(texts((await answered('sc')).messages)).toContain('sa later one')

    partRows.set('sb', 30)
    const at = await answeredAtForkPoint('sc')
    // The middle one is read where the fork was made; the first source is not read there at all.
    expect(partReads).toEqual([{ sid: 'sb', before: mine[0]!.timestamp }])
    expect(texts(at.prefix.messages)).toEqual(span('sb', 26, 40))
    expect(at.prefix).toMatchObject({ windowed: true, older: { sid: 'sb' } })
    expect(texts(at.messages)).toEqual([...span('sb', 11, 40), 'sc one', 're: sc one'])
    expect(at.forkBoundaryIndex).toBe(60)

    // A read that reaches the middle one's first row: the first source is read where the middle one was made.
    _resetSourcePartsForTests()
    partReads.length = 0
    partRows.delete('sb')
    partRows.set('sa', 30)
    const deep = await answeredAtForkPoint('sc')
    expect(partReads.map((r) => r.sid)).toEqual(['sb', 'sa'])
    expect(deep.prefix).toMatchObject({ windowed: true, older: { sid: 'sa' } })
    expect(texts(deep.messages)).toEqual([...span('sa', 11, 40), ...span('sb', 1, 40), 'sc one', 're: sc one'])
    expect(deep.forkBoundaryIndex).toBe(140)
  })

  it('a source that cannot be read there at all (it went back in place, a journal) stays as it was read, and the fork says where its earlier part is', async () => {
    await longRoot('ta', 40)
    await forkAfterCompaction('tb', 'ta', 20, 'tb one')
    await turns('ta', 'ta later one', 'ta later two')
    windows.set('ta', 4)
    partFails.set('ta', 'unreadable')
    const at = await answeredAtForkPoint('tb')
    expect(partReads.map((r) => r.sid)).toEqual(['ta'])
    expect(at.prefix.older).toBeUndefined()
    expect(texts(at.prefix.messages)).toEqual(re('ta later one', 'ta later two'))
    expect(at.earlierInSource).toBe(true)
    expect(texts(at.messages)).toEqual(texts(rowsOf(own('tb')!)))
    // What could not be read is not kept: the next read asks again.
    await answeredAtForkPoint('tb')
    expect(partReads.length).toBe(2)
  })

  it('a read there that fails (its host is away) is a failed read of the source, not a source with its earlier part elsewhere: it throws, and the next read asks again', async () => {
    await longRoot('tc', 40)
    await forkAfterCompaction('td', 'tc', 20, 'td one')
    await turns('tc', 'tc later one', 'tc later two')
    windows.set('tc', 4)
    partFails.set('tc', 'away')
    await expect(answeredAtForkPoint('td')).rejects.toThrow('the host is away')
    await expect(answeredAtForkPoint('td')).rejects.toThrow('the host is away')
    expect(partReads.map((r) => r.sid)).toEqual(['tc', 'tc'])
    // Its host back: the rows the fork inherited, by their ids.
    partFails.clear()
    partRows.set('tc', 30)
    const back = await answeredAtForkPoint('td')
    expect(texts(back.messages)).toEqual([...span('tc', 11, 40), 'td one', 're: td one'])
    expect(back.earlierInSource).toBeUndefined()
  })

  it('a source kept only in remote storage is not read at the fork point, nor paged: it stays as it was read', async () => {
    // Nothing shared with its end: the fork's own rows, and the word that the earlier part is in the source.
    await longRoot('oa', 40)
    await forkAfterCompaction('ob', 'oa', 20, 'ob one')
    await turns('oa', 'oa later one', 'oa later two')
    windows.set('oa', 4)
    remoteOnly.add('oa')
    const at = await answeredAtForkPoint('ob')
    expect(at.prefix.older).toBeUndefined()
    expect(at.earlierInSource).toBe(true)
    expect(texts(at.messages)).toEqual(texts(rowsOf(own('ob')!)))
    // Its end still holds rows the fork copied: joined by them as it is, and no older page of it is named.
    await longRoot('oc', 40)
    await forkAfterCompaction('od', 'oc', 20, 'od one')
    await turn('oc', 'oc later one')
    windows.set('oc', 6)
    remoteOnly.add('oc')
    const shared = await answeredAtForkPoint('od')
    expect(shared.prefix.older).toBeUndefined()
    expect(shared.prefix.windowed).toBe(true)
    expect(texts(shared.messages)).toEqual([...span('oc', 11, 40), 'od one', 're: od one'])
    expect(shared.forkBoundaryIndex).toBe(60)
    expect(partReads).toEqual([])
  })

  it('a fork whose first send stands above its copy as a plain user line reads as one that queued it: the message once, below its copy', async () => {
    await longRoot('ya', 40)
    forkWithSendAboveCopy('yb', 'ya', 20, 'yb one')
    await turns('ya', 'ya later one', 'ya later two')
    windows.set('ya', 4)
    partRows.set('ya', 30)
    const mine = rowsOf(own('yb')!)
    expect(texts(mine)).toEqual(['yb one', ...span('ya', 11, 40), 're: yb one'])
    expect(mine[0]!.msgId).not.toMatch(/^queue-/)
    // Read up to when that message was sent, which is when the fork was made.
    const at = await answeredAtForkPoint('yb')
    expect(partReads).toEqual([{ sid: 'ya', before: mine[0]!.timestamp }])
    expect(at.prefix).toMatchObject({ windowed: true, older: { sid: 'ya' } })
    expect(texts(at.messages)).toEqual([...span('ya', 11, 40), 'yb one', 're: yb one'])
    expect(at.forkBoundaryIndex).toBe(60)
    // The list begins with a row its source holds too: the page above it is asked of the source by that row.
    expect(at.messages[0]!.msgId).toBe(rowsOf(own('ya')!)[20]!.msgId)
    // A source read whole: the same rows under everything the source holds before them.
    windows.clear()
    const whole = await answered('yb')
    expect(texts(whole.messages)).toEqual([...span('ya', 1, 40), 'yb one', 're: yb one'])
  })

  it('a source read as an end that still holds rows the fork copied is not read again, and its older pages are named', async () => {
    await longRoot('ua', 40)
    await forkAfterCompaction('ub', 'ua', 20, 'ub one')
    await turn('ua', 'ua later one')
    // Its last two turns before the fork, and the one after.
    windows.set('ua', 6)
    const at = await answeredAtForkPoint('ub')
    expect(partReads).toEqual([])
    expect(at.prefix).toMatchObject({ windowed: true, older: { sid: 'ua' } })
    expect(texts(at.messages)).toEqual([...span('ua', 11, 40), 'ub one', 're: ub one'])
    expect(at.forkBoundaryIndex).toBe(60)
  })

  it('a chain read whole reads the same with the fork point asked for, and no source is read again', async () => {
    const wrong: string[] = []
    for (const [n, chain] of everyChain().entries()) {
      const leaf = await build(`w${n}`, chain)
      for (const when of ['before its first turn', 'after its first turn']) {
        if (when.startsWith('after')) await turn(leaf, `${leaf} first`)
        const rec = records.get(leaf) as never
        const asEver = await readForkPrefix(rec, leaf)
        const atPoint = await readForkPrefix(rec, leaf, { rows: rowsOf(own(leaf) ?? []) })
        if (JSON.stringify(atPoint) !== JSON.stringify(asEver)) wrong.push(`${labelOf(chain)}, ${when}`)
      }
    }
    expect(wrong).toEqual([])
    expect(partReads).toEqual([])
  })
})

describe('the transcript an older page of a fork is read from (olderPageSource)', () => {
  it('is the session itself or one it descends from, however far up, and no other session', async () => {
    root('xa'); fork('xb', 'xa'); fork('xc', 'xb'); fork('xd', 'xc'); root('xz')
    const rec = records.get('xc')
    expect(await olderPageSource(rec as never, 'xc', 'xc')).toEqual({ target: rec, places: [rec] })
    expect(await olderPageSource(rec as never, 'xc', 'xb')).toEqual({ target: records.get('xb'), places: [records.get('xb')] })
    expect(await olderPageSource(rec as never, 'xc', 'xa')).toEqual({ target: records.get('xa'), places: [records.get('xa')] })
    // A session forked from it, one that has nothing to do with it, and one that is not there.
    expect(await olderPageSource(rec as never, 'xc', 'xd')).toBeNull()
    expect(await olderPageSource(rec as never, 'xc', 'xz')).toBeNull()
    expect(await olderPageSource(rec as never, 'xc', 'no-such-session')).toBeNull()
    // Each page moves one source up, so further up than one read of a fork's sources goes.
    root('y0')
    for (let i = 1; i <= 8; i++) fork(`y${i}`, `y${i - 1}`)
    expect((await olderPageSource(records.get('y8') as never, 'y8', 'y0'))?.target).toBe(records.get('y0'))
  })

  it('a source on another host that a move\'s fork replaced is read in the fork\'s folder first, then on its own host', async () => {
    records.set('za', { claudeSessionId: 'za', cwd: '/work/a', host: 'acme-box', supersededBy: 'zb' })
    records.set('zb', { claudeSessionId: 'zb', forkedFromSessionId: 'za', cwd: '/work/b' })
    const got = await olderPageSource(records.get('zb') as never, 'zb', 'za')
    expect(got?.target).toBe(records.get('za'))
    expect(got?.places).toEqual([{ ...records.get('za'), host: undefined, cwd: '/work/b' }, records.get('za')])
  })
})
