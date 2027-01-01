/**
 * Turns made up at random (the same ones each run): a few cards, messages of his that come while the turn works, lines of every
 * state with and without words of their own, plain words between. Whatever the mix, words written before his message came are
 * never its answer, a message nothing was said on since goes on waiting, plain words said on the way are on no card but that of
 * the one done or deciding line, and the words of a line's own block are on a card or the agent is told. No words are on two cards,
 * and an answer its agent marks below a line that owes one is on a card or told of.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-words-random'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

interface Reply { text: string; kind: string; noAnswer?: true }
interface His { id: string; text: string; reactions?: unknown[]; replies?: Reply[] }
/** Where words or a message of his stand: the turn, and the turn's message they are in, or that he wrote before. */
interface Place { turn: number; msg: number }
/** `lead`: plain words right above a line that has no opening line. `marked`: under <walnut-answer>, below the turn's last line. */
type Said = Place & { card?: string; owed?: boolean; lead?: boolean; marked?: boolean }

const RUNS = 70, TURNS = 4
const THUMB = 'react="\u{1f44d}"', OWED = `state="wip" owed="yes" ${THUMB}`, PICK = 'needs="you" ask="Which layout for sample NR?" options="Wide; Narrow" kind="user_own" why="Both layouts fit the sample."'
const LINES = ['state="wip"', 'state="done"', 'state="done"', OWED, PICK, 'state="snoozed"']
const WORD = /w\d+x said/g
const minutesAgo = (min: number): string => new Date(Date.now() - min * 60_000).toISOString()

beforeAll(async () => {
  _resetThreadsBackendForTesting(false)
  _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards()
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  await refreshPromptInputs()
})
afterAll(async () => {
  closeThreadsDb(); _resetThreadsBackendForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** One made-up run: four turns over a few cards; what went wrong in it, in words. */
async function run(name: string, own: boolean, pick: (k: number) => number): Promise<string[]> {
  closeThreadsDb(); _resetThreadsBackendForTesting(true)
  const writer = `writer-${name}`, holder = own ? writer : `holder-${name}`, sid = `sid-${writer}`
  const born = new Map<string, Place>(), his = new Map<string, Place>(), said = new Map<string, Said>(), wrong = new Set<string>()
  const when = (t: number, f: number): number => 200 - t * 20 - f * 18
  const since = (w: Place, m: Place): boolean => w.turn > m.turn || (w.turn === m.turn && w.msg >= m.msg)
  let asks = 0
  for (let t = 0; t < TURNS; t++) {
    const count = 1 + pick(4), takes: Array<{ rowIds: string[]; seq: number; at: number }> = []
    // His messages: the first opens a card before the turn, others come before it or between two of its messages, on a card or as one of their own.
    const comes = (t === 0 ? 1 : 0) + pick(3), places = Array.from({ length: comes }, (_, i) => (t === 0 && i === 0 ? 0 : pick(count))).sort((a, b) => a - b)
    for (const msg of places) {
      const text = `Q${his.size + 1}`, cards = [...born.keys()], on = cards.length && pick(3) ? cards[pick(cards.length)] : undefined, row = `row-${name}-${text}`
      const m = await store.fileThreadMessage(holder, { text, via: 'chat', sid, at: minutesAgo(when(t, msg ? (msg + 0.1) / count : -0.02)), ...(msg ? { key: row } : {}), ...(on ? { threadId: on } : {}) } as never)
      if (!on) born.set(m.thread.id, { turn: t, msg })
      his.set(text, { turn: t, msg })
      if (msg) takes.push({ rowIds: [row], seq: 10 * msg + 5, at: Date.now() })
    }
    // The turn's messages: a line only ever names a card that is there by then.
    const ends = new Set<string>()
    const messages = Array.from({ length: count }, (_, msg) => {
      const there = [...born].filter(([, b]) => since({ turn: t, msg }, b)).map(([id]) => id), parts: string[] = [], lines = msg === count - 1 ? 1 + pick(3) : pick(3)
      const word = (more: Partial<Said>): string => { const x = `w${said.size + 1}x said`; said.set(x, { turn: t, msg, ...more }); return x }
      const plain = !lines || pick(3) === 0
      for (let i = 0; i < lines; i++) {
        const card = there[pick(there.length)]!, attrs = LINES[pick(LINES.length)]!.replace('NR', String(++asks)), block = pick(2) === 0
        const line = `<walnut-card thread="${card}" ${attrs} latest="Garden: looked at"/>`
        if (/done|needs/.test(attrs)) ends.add(card)
        // Plain words right above a message's first line that opens no block are that line's words.
        if (!i && plain) parts.push(word(block ? {} : { card, owed: attrs === OWED, lead: true }))
        parts.push(block ? `<walnut-card open="${card}"/>\n${word({ card, owed: attrs === OWED })}\n${line}` : line)
      }
      if (!lines) parts.push(word({}))
      if (msg === count - 1 && pick(4) === 0) parts.push(`<walnut-answer>\n\n${word({ marked: true })}`)
      return parts.join('\n\n')
    })
    // In a turn that opens its blocks, plain words above a line are that card's or the chat's (lib/card-pairs.ts): not looked at here.
    const opens = messages.some((x) => x.includes('open="'))
    const window = { messages: messages.map((text, i) => ({ text, seq: 10 * (i + 1), at: Date.now() - when(t, (i + 0.5) / count) * 60_000 })), takes, opening: [] }, endedAt = minutesAgo(when(t, 1))
    const res = await applyReplyCards({ task: { id: writer, title: 'Garden', threads_on: true } as never, sessionId: sid, reply: messages.at(-1)!, replies: messages, window, endedAt, turn: { sid, after: minutesAgo(when(t, -0.05)), upTo: endedAt } as never } as never)
    const told = res.refused.length + res.notes.length
    const cards = (await store.readThreads(holder)).threads.filter((x) => born.has(x.id)), stored = JSON.stringify(cards)
    const fault = (what: string): void => { wrong.add(`run ${name}, turn ${t}: ${what}`) }
    for (const c of cards) {
      const waits = status5Of(c as never, Date.now()).unanswered ?? [], all = (c.messages as unknown as His[]).flatMap((m) => m.replies ?? [])
      // A question of the agent, and latest=, are of the turn now read: only words say themselves when they were written.
      const sinceHim = (m: Place): boolean => all.some((r) => !r.noAnswer && (r.text.match(WORD) ?? ['']).some((x) => { const w = said.get(x); return !w || since(w, m) }))
      for (const m of c.messages as unknown as His[]) {
        const asked = his.get(m.text)!
        for (const r of m.replies ?? []) for (const x of r.text.match(WORD) ?? []) {
          const w = said.get(x)!
          // A decision asked again keeps the words it was put with in an earlier turn.
          if (!r.noAnswer && !since(w, asked) && !(r.kind === 'ask' && w.turn < asked.turn)) fault(`"${x}" answers ${m.text}, which came after it`)
          if (w.turn === t && !w.card && !w.marked && !ends.has(c.id)) fault(`"${x}", said on the way, is on a card no line of the turn ends`)
        }
        if (asked.turn === t && !waits.includes(m.id) && !m.reactions?.length && !sinceHim(asked)) fault(`${m.text} no longer waits, and nothing was said since it came`)
      }
    }
    // One answer is on one card: where the lines of two stand below it, on none. One its agent marks is on a card, or the agent is told while he waits on a card whose last line owes one.
    const owes = cards.filter((c) => messages.join('\n').split('\n').filter((l) => l.includes(`thread="${c.id}"`)).at(-1)?.includes('owed="yes"') && (status5Of(c as never, Date.now()).unanswered ?? []).length)
    for (const [x, w] of said) if (w.turn === t) {
      const on = cards.filter((c) => (c.messages as unknown as His[]).some((m) => m.replies?.some((r) => r.text.includes(x)))).length
      if (on > 1) fault(`"${x}" is on ${on} cards`)
      if (w.marked && !on && !told && owes.length) fault(`"${x}", an answer by its own mark, is on no card, and nobody was told`)
    }
    for (const [x, w] of said) if (w.turn === t && w.card && !(w.lead && opens) && !w.owed && !told && !stored.includes(x)) fault(`"${x}", the words of a line, are on no card, and nobody was told`)
  }
  return [...wrong]
}

it.each([['the writer\'s own cards', true], ['cards another task holds', false]])(`${RUNS} random runs of turns on %s: nothing older ends what he waits for, and no words are lost in silence`, async (_whose, own) => {
  let seed = own ? 1 : 7
  const pick = (k: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >>> 9) % k }
  const wrong: string[] = []
  for (let i = 0; i < RUNS; i++) wrong.push(...await run(`${own ? 'own' : 'held'}-${i}`, own, pick))
  expect(wrong).toEqual([])
}, 180_000)
