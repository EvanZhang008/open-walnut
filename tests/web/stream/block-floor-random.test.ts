/**
 * Seeded random use of one live turn against the render filter's block absorption
 * (web/src/stream/render-filter.ts over cache/promote-blocks.ts), built the way the chat builds
 * it: the stream reducer makes the blocks from deltas, history grows past the turn watermark, and
 * every step asks computeRenderFilter which blocks history has absorbed.
 *
 * Each seed is one turn of an agent with short words it says often. The shapes in it:
 *   - the same short reply again within minutes ("ok", and the Chinese word for "continue"):
 *     the previous turn's row with those words lands past the watermark after this turn began;
 *   - a wake: the turns the agent wrote while the browser's machine slept, hours old, read back
 *     past the watermark mid-turn;
 *   - a retry with the same words within 10 s: an id-less block sent again with the words of the
 *     row just written; the words show once;
 *   - a socket drop mid-stream: the chat adopts the server's snapshot of the blocks (no births);
 *   - a page reload mid-turn: the new page has no blocks of its own and adopts the server's
 *     snapshot with the server's births; it reads the transcript in the order it was written, and
 *     its watermark is the history it first reads;
 *   - three clocks: the session host's (rows) up to 8 s off the server's, and the browser's
 *     estimate of the server's (the births it notes) up to 1.5 s off;
 *   - one message's text in several blocks with tool calls between, persisted as one row joined
 *     by '\n';
 *   - thinking blocks, some persisted, some redacted;
 *   - blocks with and without a message id; each message's row lands in order, early, late or
 *     not at all before the turn ends, on a session host clock up to 8 s off.
 * Within one turn, messages start at least 22 s apart and each thought is its own: the same
 * words from two messages of one turn within the slack are one display by the rule above (the
 * retry), which this test checks only in its retry shape.
 *
 * After every step, each block-made thing must be on screen exactly once: its own row, or all
 * of its blocks. Lost = no row and a block hidden, shown twice = the row and a block. The live tail is left out of "shown twice" (it is
 * protected while it streams, by design). The counts of seeds that lose something and of seeds
 * that show something twice are printed; both must be 0.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { computeRenderFilter, buildHistoryEvidence } from '@/stream/render-filter'
import * as reducer from '@/stream/stream-reducer'
import {
  applyMainTextDelta, appendMainThinking, appendToolCall, lastMainLaneIndex, type StreamingBlock,
} from '@/stream/stream-reducer'
import { restoredBlocks } from '@/hooks/stream-restore'
import type { SessionHistoryMessage } from '@/types/session'

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const T0 = 1_900_000_000_000
// Test data: '\u7ee7\u7eed' is the Chinese word for "continue", a short non-ASCII reply that can repeat.
const PHRASES = ['ok', '\u7ee7\u7eed', 'Done.', 'Looks good.']
/** Parts of a reply written as several blocks with tool calls between. */
const JOIN_PARTS = ['Running the tests.', 'All green.', 'Reading the config.']
const iso = (t: number) => new Date(t).toISOString()
// Parts the base lacks (this test runs there too, for the counts before the fix): absent, a no-op.
const takeSnapshotBirths = (reducer as unknown as { takeSnapshotBirths?: (b: readonly StreamingBlock[], at: Array<number | null>) => void }).takeSnapshotBirths
const clockModule = import.meta.glob('../../../web/src/utils/server-clock.ts', { eager: true }) as Record<string, { setServerClockSkew?: (ms: number) => void }>
const setBrowserClockError = (ms: number) => { for (const m of Object.values(clockModule)) m.setServerClockSkew?.(ms) }
/** The server's copy of the blocks: new objects, with no birth noted. */
const strip = (blocks: readonly StreamingBlock[]): StreamingBlock[] => blocks.map((b) => ({ ...b }))

/** One thing the blocks show: its blocks' indices, and whether its row (if any) is on screen. */
interface Item { blocks: number[]; kind: 'text' | 'thinking'; rowShown: boolean; label: string }
interface Msg { id: string; idLess: boolean; parts: Array<{ kind: 'text' | 'thinking' | 'tool'; content: string; toolUseId?: string }>; redacted: boolean }

interface SeedResult { lost: string[]; twice: string[] }

function runSeed(seed: number, hostSkewPast?: number): SeedResult {
  const rnd = mulberry32(seed)
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]
  let now = T0
  const tick = (min: number, max: number) => { now += Math.round(min + rnd() * (max - min)); vi.setSystemTime(now) }
  vi.setSystemTime(now)
  // The session host's clock against the server's: the same machine, a few seconds, or near the slack.
  const hostSkew = (hostSkewPast ?? pick([0, 3_000, -3_000, 7_000, -7_000])) + Math.round((rnd() * 2 - 1) * 500)
  // The browser's estimate of the server clock is off by up to 1.5 s (a frame's age, latency).
  setBrowserClockError(Math.round((rnd() * 2 - 1) * 1_500))

  // History before the turn: earlier turns with the same short words.
  const messages: SessionHistoryMessage[] = []
  for (let k = 0; k < 12; k++) messages.push({ role: 'assistant', text: pick(PHRASES), timestamp: iso(now - 3_600_000 + k * 60_000), msgId: `old-${k}` })
  let watermark = messages.length
  const turnStart = now
  /** When each block's first delta reached the server (the sim's clock is the server's). */
  const serverBorn: number[] = []

  // The turn's messages.
  let toolN = 0
  const msgs: Msg[] = []
  /** What the agent also wrote before the laptop slept: this turn's thoughts and joined replies. */
  const thoughts: string[] = []
  const joined: string[] = []
  const nMsgs = 4 + Math.floor(rnd() * 5)
  for (let m = 0; m < nMsgs; m++) {
    const idLess = rnd() < 0.4
    const r = rnd()
    const parts: Msg['parts'] = []
    if (r < 0.25) {
      parts.push({ kind: 'thinking', content: `Checking the logs, step ${m}.` })
      parts.push({ kind: 'text', content: rnd() < 0.6 ? pick(PHRASES) : `Reply ${seed}-${m}` })
    } else if (r < 0.5) {
      // One row, several text blocks with tool calls between.
      const n = 2 + Math.floor(rnd() * 2)
      for (let p = 0; p < n; p++) {
        if (p > 0) parts.push({ kind: 'tool', content: '', toolUseId: `toolu_${seed}_${toolN++}` })
        // Each reply opens with words of its own: two replies of one turn where one's first blocks
        // are another's whole row is the content multiset's own ambiguity, the same before the floor.
        parts.push({ kind: 'text', content: p === 0 ? `Step ${m}: ${pick(JOIN_PARTS)}` : rnd() < 0.7 ? pick(JOIN_PARTS) : `Part ${seed}-${m}-${p}` })
      }
    } else {
      parts.push({ kind: 'text', content: rnd() < 0.7 ? pick(PHRASES) : `Reply ${seed}-${m}` })
    }
    parts.push({ kind: 'tool', content: '', toolUseId: `toolu_${seed}_${toolN++}` })
    msgs.push({ id: `msg_${seed}_${m}`, idLess, parts, redacted: rnd() < 0.5 })
    const thought = parts.find((x) => x.kind === 'thinking')?.content
    if (thought) thoughts.push(thought)
    const texts = parts.filter((x) => x.kind === 'text').map((x) => x.content)
    if (texts.length > 1) joined.push(texts.join('\n'))
  }

  let blocks: StreamingBlock[] = []
  let textBuffer = ''
  let streaming = true
  const items: Item[] = []
  const itemOfMsg = new Map<string, Item[]>()
  const msgStart = new Map<string, number>()
  const msgEnd = new Map<string, number>()
  const lost: string[] = []
  const twice: string[] = []
  let landed = 0 // messages whose row has landed, in order
  let finished = 0 // messages fully streamed

  const rowOf = (m: Msg): SessionHistoryMessage => {
    const texts = m.parts.filter((p) => p.kind === 'text').map((p) => p.content)
    const thinking = m.parts.find((p) => p.kind === 'thinking')?.content
    const tools = m.parts.filter((p) => p.kind === 'tool').map((p) => ({ name: 'Bash', input: {}, toolUseId: p.toolUseId! }))
    // Written once its words have streamed, on the session host's clock.
    const t = msgEnd.get(m.id)! + Math.round(rnd() * 2_000) + hostSkew
    return {
      role: 'assistant', text: texts.join('\n'), timestamp: iso(t), msgId: m.id, tools,
      ...(thinking && !m.redacted ? { thinking } : {}),
    }
  }

  /** The server notes a block's birth when the delta that opens it arrives (the sim's clock is the server's). */
  const trackBirths = () => { for (let i = serverBorn.length; i < blocks.length; i++) serverBorn[i] = now }
  const check = (step: string) => {
    const { hidden } = computeRenderFilter({ blocks, messages, watermark, isStreaming: streaming, completedLen: 0, historyEvidence: buildHistoryEvidence(messages) })
    const tail = streaming ? lastMainLaneIndex(blocks) : -1
    for (const it of items) {
      if (!it.rowShown && it.blocks.some((i) => hidden.has(i))) lost.push(`${it.label} at "${step}"`)
      if (it.rowShown && it.blocks.some((i) => !hidden.has(i)) && !it.blocks.includes(tail)) twice.push(`${it.label} at "${step}"`)
    }
  }

  const landNextRow = () => {
    const m = msgs[landed]
    const row = rowOf(m)
    messages.push(row)
    landed++
    for (const it of itemOfMsg.get(m.id) ?? []) it.rowShown = it.kind === 'text' || !!row.thinking
    check(`row of ${m.id} lands (${row.timestamp})`)
    // A retry with the same words within 10 s: an id-less copy of the row's words, no row of its own.
    const last = m.parts.filter((p) => p.kind === 'text').at(-1)
    if (rnd() < 0.3 && last && !m.idLess && m.parts.filter((p) => p.kind === 'text').length === 1 && now - Date.parse(row.timestamp) <= 5_000 && streaming) {
      tick(200, 1_500)
      if (now - Date.parse(row.timestamp) > 7_000) return
      blocks = appendToolCall(blocks, { toolUseId: `toolu_${seed}_${toolN++}`, toolName: 'Bash', input: {} }); textBuffer = ''
      trackBirths()
      const r = applyMainTextDelta(blocks, textBuffer, last.content, undefined, 0)
      blocks = r.blocks; textBuffer = r.textBuffer
      trackBirths()
      items.push({ blocks: [blocks.length - 1], kind: 'text', rowShown: true, label: `retry of ${m.id} "${last.content}"` })
      blocks = appendToolCall(blocks, { toolUseId: `toolu_${seed}_${toolN++}`, toolName: 'Bash', input: {} }); textBuffer = ''
      trackBirths()
      check(`retry of ${m.id}`)
    }
  }

  const sideEvent = () => {
    const r = rnd()
    if (r < 0.15) {
      // A wake: the turns written while the laptop slept, hours old, past the watermark.
      const n = 1 + Math.floor(rnd() * 4)
      for (let k = 0; k < n; k++) {
        const c = rnd()
        const text = c < 0.5 ? pick(PHRASES) : c < 0.65 ? pick(JOIN_PARTS) : c < 0.8 && joined.length ? pick(joined) : ''
        const thinking = !text && thoughts.length ? pick(thoughts) : undefined
        messages.push({ role: 'assistant', text: text || (thinking ? '' : 'Slept.'), timestamp: iso(now - 2 * 3_600_000 + k * 1_000), msgId: `slept-${seed}-${messages.length}`, ...(thinking ? { thinking } : {}) })
      }
      check('wake reread')
    } else if (r < 0.3) {
      // A row of an earlier turn, written minutes before this turn began, lands after it began.
      messages.push({ role: 'assistant', text: pick(PHRASES), timestamp: iso(turnStart - (1 + Math.floor(rnd() * 5)) * 60_000), msgId: `prev-${seed}-${messages.length}` })
      check('previous turn row lands late')
    } else if (r < 0.36) {
      // Socket drop: adopt the server's snapshot (the same blocks, no births).
      blocks = restoredBlocks(blocks, strip(blocks), true)
      check('reconnect adopts snapshot')
    } else if (r < 0.42) {
      // Page reload: no blocks of its own; the server's snapshot with the server's births, and a
      // watermark at the history the page first reads.
      const snapshot = strip(blocks)
      takeSnapshotBirths?.(snapshot, snapshot.map((b, i) => (b.type === 'text' || b.type === 'thinking' ? serverBorn[i] ?? null : null)))
      blocks = snapshot
      // A fresh read gives the transcript in the order it was written (rows a reread had appended
      // out of order take their place by time).
      messages.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
      watermark = messages.length
      check('page reload adopts snapshot')
    } else if (r < 0.7 && landed < finished) {
      landNextRow()
    }
  }

  for (const m of msgs) {
    tick(22_000, 60_000)
    msgStart.set(m.id, now)
    const mItems: Item[] = []
    let textItem: Item | undefined
    for (const p of m.parts) {
      if (p.kind === 'tool') {
        blocks = appendToolCall(blocks, { toolUseId: p.toolUseId!, toolName: 'Bash', input: {}, ...(m.idLess ? {} : { msgId: m.id }) })
        trackBirths()
        textBuffer = ''
        check(`tool ${p.toolUseId}`)
      } else if (p.kind === 'thinking') {
        const cut = Math.max(1, Math.floor(p.content.length / 2))
        blocks = appendMainThinking(blocks, p.content.slice(0, cut), m.idLess ? undefined : m.id, 0)
        trackBirths()
        tick(100, 1_500)
        blocks = appendMainThinking(blocks, p.content.slice(cut), m.idLess ? undefined : m.id, 0)
        trackBirths()
        const it: Item = { blocks: [blocks.length - 1], kind: 'thinking', rowShown: false, label: `thinking of ${m.id} "${p.content}"` }
        items.push(it); mItems.push(it)
        msgEnd.set(m.id, now)
        check(`thinking ${m.id}`)
      } else {
        const cut = Math.max(1, Math.floor(p.content.length / 2))
        const pieces = [p.content.slice(0, cut), p.content.slice(cut)]
        for (let q = 0; q < pieces.length; q++) {
          if (!pieces[q]) continue
          if (q > 0 && rnd() < 0.2) {
            // The socket drops before this piece: the server takes it, the chat adopts its snapshot.
            const server = applyMainTextDelta(strip(blocks), textBuffer, pieces[q], m.idLess ? undefined : m.id, 0)
            blocks = restoredBlocks(blocks, server.blocks, true); textBuffer = server.textBuffer
            trackBirths()
            tick(50, 800)
            check(`reconnect mid ${m.id}`)
            continue
          }
          const r = applyMainTextDelta(blocks, textBuffer, pieces[q], m.idLess ? undefined : m.id, 0)
          blocks = r.blocks; textBuffer = r.textBuffer
          trackBirths()
          tick(50, 800)
        }
        // All text parts of one message are one row: one item.
        if (!textItem) { textItem = { blocks: [], kind: 'text', rowShown: false, label: `text of ${m.id} "${m.parts.filter((q) => q.kind === 'text').map((q) => q.content).join(' | ')}"` }; items.push(textItem); mItems.push(textItem) }
        textItem.blocks.push(blocks.length - 1)
        msgEnd.set(m.id, now)
        check(`text ${m.id}`)
      }
      if (rnd() < 0.5) sideEvent()
    }
    itemOfMsg.set(m.id, mItems)
    finished++
    if (rnd() < 0.5) sideEvent()
  }
  // The turn ends; the rows that were going to land do, in order; then the rest never do.
  streaming = false
  check('turn ends')
  const willLand = finished - Math.floor(rnd() * 2)
  while (landed < willLand) { tick(200, 5_000); landNextRow() }
  return { lost, twice }
}

describe('block absorption, seeded random turns', () => {
  afterEach(() => { vi.useRealTimers(); setBrowserClockError(0) })

  it('200 seeds: nothing a block made is lost or shown twice', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const lostSeeds: number[] = []
    const twiceSeeds: number[] = []
    const firstOf: string[] = []
    for (let seed = 1; seed <= 200; seed++) {
      const r = runSeed(seed)
      if (r.lost.length) { lostSeeds.push(seed); if (firstOf.length < 6) firstOf.push(`seed ${seed} lost: ${r.lost[0]}`) }
      if (r.twice.length) { twiceSeeds.push(seed); if (firstOf.length < 6) firstOf.push(`seed ${seed} twice: ${r.twice[0]}`) }
    }
    // The counts and the first seeds that fail are in the assertion, so a run's output reports them.
    expect({ lost: lostSeeds.length, twice: twiceSeeds.length, lostSeeds, twiceSeeds, firstOf }).toEqual({ lost: 0, twice: 0, lostSeeds: [], twiceSeeds: [], firstOf: [] })
    // The reload shape ran with the server's births, not as a silent no-op.
    expect(takeSnapshotBirths).toBeTypeOf('function')
  })

  it('a session host clock 15 s behind, past the slack: a block may show twice, never goes missing', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const lostSeeds: number[] = []
    let twiceSeeds = 0
    for (let seed = 1; seed <= 200; seed++) {
      const r = runSeed(seed, -15_000)
      if (r.lost.length) lostSeeds.push(seed)
      if (r.twice.length) twiceSeeds++
    }
    expect({ lostSeeds }).toEqual({ lostSeeds: [] })
    // The documented cost does show up here (an id-less block beside its own row).
    expect(twiceSeeds).toBeGreaterThan(0)
  })
})
