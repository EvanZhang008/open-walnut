/**
 * One card never draws the same words in two open boxes (2026-12-06): the summary that IS words the
 * node already said on the card (an answer under his message, or its first post, written with it:
 * thread-reply-view.ts summaryHost) is one box, read once; and his Acknowledge of that box leaves
 * nothing behind it. Checked on the server's entries (thread-view.ts cardView, reply option, an
 * entry's `previous` included) and on the web's boxes (thread-card-boxes-model.ts boxesOfCard, the
 * decision box included), over the invented cases of tests/fixtures/thread-same-words/cases.json and
 * over generated threads. Two answers to two questions of his may say the same ("Done."): each is
 * drawn with his own message, so only a pair where one box holds no message of his counts.
 *
 * The generated threads hold what the product writes: a summary in the words of an answer or of the
 * first post is written with them (within HOST_MS), or after he read them (a "Done." he read, then a
 * new "Done.": review round 1 of 2026-12-06, M5). A summary in the words of an answer he has NOT read,
 * written long after it, is not generated: no writer files one (the copy that showed it was written
 * by a replay tool, and none of 440 open cards of real data holds it). Nor are holding words the
 * summary long after them or on a card waiting on his decision: a holding line writes them with its
 * state (working, waiting), and a move to his decision writes its question (none of the 440 either).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, exchangesOf, listedForHim, setReadsNothingRead, summaryUnread, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { HOST_MS, summaryHost } from '../../src/core/org/thread-reply-view'
import { ackAnswersOn, type AckSeen } from '../../src/core/org/thread-answer-ack'
import { BOX_KINDS, boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { quotedStrings } from '../helpers/source-literals'

type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; closed?: unknown; options?: unknown }
type Case = {
  name: string; thread: T
  expected: { host: string | null; summaryUnread: boolean; entries: Array<{ kind: string; key: string; described?: boolean }>; boxes: { decision: boolean; open: string[] } }
  afterAck?: { listed: boolean; summaryUnread: boolean; entries: unknown[]; open: string[] }
  olderAck?: Array<{ name: string; seen: AckSeen[]; ok: boolean; code?: string; last?: boolean; skipped?: unknown[]; after?: { listed: boolean; summaryUnread: boolean; entries: string[] } }>
}
const ROOT = path.resolve(__dirname, '../..')
const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/thread-same-words/cases.json'), 'utf8')) as { now: string; cases: Case[] }
const NOW = Date.parse(file.now)

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setReadsNothingRead(() => on) }
beforeAll(() => inForce(true))
afterAll(() => inForce(false))

const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
/** How a reader names the summary's host: 'opener', his first message's id, or null. */
const hostName = (t: T): string | null => {
  const x = summaryHost(t, exchangesOf(t), new Set(), true)
  return x ? (x.opener ? 'opener' : x.messages[0]?.id ?? null) : null
}
const viewOf = (t: T) => {
  const card = cardView(t, new Set(), { reply: true })
  return { card, boxes: boxesOfCard(t, card, new Set(), t.state === 'needs', NOW) }
}

/** Two open boxes of equal words, one of them holding no message of his: the pairs' words, or none. */
type Drawn = { text?: string; messages?: readonly unknown[]; kind?: string }
function samePair(boxes: readonly Drawn[]): string | null {
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i]!, b = boxes[j]!
    if (!a.text?.trim() || !b.text?.trim() || flat(a.text) !== flat(b.text)) continue
    if ((a.messages?.length ?? 0) > 0 && (b.messages?.length ?? 0) > 0) continue
    return `${a.kind}+${b.kind}`
  }
  return null
}
/** The server's open entries (an entry's `previous` is an open box of its own) and the web's open boxes (the decision first). */
function twice(t: T): { server: string | null; web: string | null } {
  const { card, boxes } = viewOf(t)
  const entries = card.entries ?? []
  const server = samePair([
    ...entries.map((e) => ({ text: e.text, kind: e.kind, messages: e.kind === 'exchange' ? e.exchange?.messages : [] })),
    ...entries.filter((e) => e.previous).map((e) => ({ text: e.previous!.text, kind: 'previous', messages: [] })),
  ])
  const web = samePair([...(boxes.decision ? [boxes.decision] : []), ...boxes.open])
  return { server, web }
}

/** The card after his Acknowledge of every open box, as the store applies it (ackAnswersOn). */
function acked(t: T): T {
  const { boxes } = viewOf(t)
  const seen: AckSeen[] = boxes.open.flatMap((b) => (b.ack ? [b.ack] : []))
  if (!seen.length) return t
  const r = ackAnswersOn(t, seen, new Date(NOW).toISOString())
  expect(r.ok, 'his Acknowledge of the open boxes is taken').toBe(true)
  return r.ok ? { ...t, messages: r.messages, ...(r.entriesRead ? { entriesRead: r.entriesRead } : {}) } : t
}

describe('the same words are one box', () => {
  it('holds the members: the decision card whose first post is its question (12-06), the post as the summary read or not, an older post of the same words, other words, an answer', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(6)
    expect(file.cases.flatMap((c) => c.olderAck ?? []).length, 'an older client\'s press, hosted and not').toBeGreaterThanOrEqual(3)
  })
  for (const c of file.cases) {
    it(c.name, () => {
      const t = c.thread
      const { card, boxes } = viewOf(t)
      expect({
        host: hostName(t), summaryUnread: summaryUnread(t),
        entries: (card.entries ?? []).map((e) => ({ kind: e.kind, key: e.key, ...(e.described ? { described: true } : {}) })),
        boxes: { decision: !!boxes.decision, open: boxes.open.map((b) => b.kind) },
      }).toEqual(c.expected)
      expect(twice(t)).toEqual({ server: null, web: null })
      if (c.afterAck) {
        const after = acked(t)
        const v = viewOf(after)
        expect({ listed: listedForHim([after], NOW).length > 0, summaryUnread: summaryUnread(after), entries: v.card.entries ?? [], open: v.boxes.open.map((b) => b.kind) }).toEqual(c.afterAck)
      }
    })
    // A client of before the first-post rule draws the summary as its own box and presses it alone.
    for (const p of c.olderAck ?? []) {
      it(`${c.name}; ${p.name}`, () => {
        const r = ackAnswersOn(c.thread, p.seen, new Date(NOW).toISOString())
        if (!r.ok) { expect({ ok: r.ok, code: r.code }).toEqual({ ok: p.ok, code: p.code }); return }
        const after: T = { ...c.thread, messages: r.messages, ...(r.entriesRead ? { entriesRead: r.entriesRead } : {}) }
        expect({ ok: r.ok, last: r.last, skipped: r.skipped, after: { listed: listedForHim([after], NOW).length > 0, summaryUnread: summaryUnread(after), entries: (cardView(after, new Set(), { reply: true }).entries ?? []).map((e) => e.kind) } })
          .toEqual({ ok: p.ok, last: p.last, skipped: p.skipped, after: p.after })
      })
    }
  }
})

/** A small seeded generator (mulberry32): the same threads on every run. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296 }
}
const iso = (ms: number) => new Date(ms).toISOString()
const ANSWERS = ['Done.', 'The rye loaves are proofing now.', 'Twelve tins arrived this morning.', 'The oven is booked for Friday.', 'Flour comes on Tuesdays.', 'The new apron order went out.']
const OPENERS = ['The bakery opens an hour early on Saturday.', 'Done.', 'The rye starter needs feeding twice a day.']
const OWN = ['A summary in words of its own.', 'Everything for the market stall is packed.']
const QUESTIONS = ['did the tins come?', 'when is the oven free?', 'is the flour in?', 'what about the aprons?', 'are the loaves proofing?']

/** One generated thread (see the header for what it never holds). */
function generated(r: () => number, n: number): T {
  const pick = <X>(xs: readonly X[]) => xs[Math.floor(r() * xs.length)]!
  const base = NOW - 10 * 3600_000
  const words = [...ANSWERS].sort(() => r() - 0.5)
  const t: T = { id: `th-gen${n}`, title: 'Bakery', state: pick(['answered', 'answered', 'needs', 'pending', 'working']), createdAt: iso(base), updatedAt: iso(base), by: 'task:bakery', messages: [] }
  let clock = base
  const opener = r() < 0.4 ? { text: pick(OPENERS.filter((o) => !words.slice(0, 4).includes(o))), at: iso(clock) } : undefined
  if (opener) { t.opener = opener; if (r() < 0.4) t.entriesRead = { opener: opener.at } }
  const count = Math.floor(r() * 5)
  for (let i = 0; i < count; i++) {
    clock += (5 + Math.floor(r() * 90)) * 60_000
    const m: M = { id: `tm-${n.toString(16).padStart(6, '0')}${i}`, at: iso(clock), text: pick(QUESTIONS), readsNothing: true } as M
    if (r() < 0.8 || i < count - 1) {
      const at = clock + (1 + Math.floor(r() * 20)) * 60_000
      m.answer = { text: words[i]!, at: iso(at), part: true, ...(r() < 0.15 ? { interim: true } : {}) } as M['answer']
      if (r() < 0.4) m.readAt = iso(at + 60_000)
      clock = at
    }
    t.messages.push(m)
  }
  // The summary: words of its own, or the words of an answer or of the first post, written with them
  // or long after (then only once he read them: no writer files the rest, see the header).
  const said = [...(opener ? [{ text: opener.text, at: opener.at, read: () => { t.entriesRead = { ...t.entriesRead, opener: opener.at } } }] : []),
    ...t.messages.filter((m) => m.answer).map((m) => ({ text: m.answer!.text, at: m.answer!.at, holds: !!m.answer!.interim, read: () => { m.readAt = iso(Date.parse(m.answer!.at) + 60_000) } }))]
  const roll = r()
  // A card waiting on his decision always has its question written (threads-model.ts needsCardRefusal).
  if (roll < 0.15 && t.state !== 'needs') return t
  // Holding words are the summary only as the holding line wrote them, with them, on a card at work (see the header).
  const sources = said.filter((s) => !('holds' in s && s.holds) || t.state !== 'needs')
  if (roll < 0.45 || !sources.length) {
    t.reply = pick(OWN); t.replyAt = iso(clock + Math.floor(r() * 40) * 60_000)
  } else {
    const s = pick(sources)
    const far = !('holds' in s && s.holds) && r() < 0.4
    t.reply = s.text
    t.replyAt = iso(Date.parse(s.at) + (far ? (2 + Math.floor(r() * 5)) * 3600_000 : Math.floor(r() * HOST_MS)))
    if (far) s.read()
  }
  if (r() < 0.5) t.replyIs = 'reply'
  if (r() < 0.2) t.entriesRead = { ...t.entriesRead, description: t.replyAt }
  t.updatedAt = t.replyAt
  return t
}

describe('the same words are one box: generated threads', () => {
  const threads = Array.from({ length: 600 }, (_, i) => generated(rng(0x5eed + i), i))

  it('no card draws the same words in two open boxes, on the server or on the web', () => {
    const bad = threads.flatMap((t) => { const d = twice(t); return d.server || d.web ? [`${t.id} ${JSON.stringify(d)}`] : [] })
    expect(bad).toEqual([])
  })

  it('his Acknowledge of every open box leaves no box with the same words, and no card listed with nothing to press', () => {
    const bad: string[] = []
    for (const t of threads.filter((x) => x.state === 'answered')) {
      const after = acked(t)
      const v = viewOf(after)
      const d = twice(after)
      if (d.server || d.web) bad.push(`${t.id} twice ${JSON.stringify(d)}`)
      const pressable = v.boxes.open.some((b) => b.ack) || !!v.boxes.decision
      if (listedForHim([after], NOW).length && !pressable && !v.card.waiting.length) bad.push(`${t.id} listed with nothing to press`)
    }
    expect(bad).toEqual([])
  })

  it('covers every kind of box and of entry, so a new kind fails here until the generator draws it', () => {
    const boxKinds = new Set<string>()
    const entryKinds = new Set<string>()
    for (const t of threads) {
      const { card, boxes } = viewOf(t)
      for (const b of [...(boxes.decision ? [boxes.decision] : []), ...boxes.open]) boxKinds.add(b.kind)
      for (const e of card.entries ?? []) entryKinds.add(e.kind)
    }
    expect([...boxKinds].sort()).toEqual([...BOX_KINDS].sort())
    // Every way a summary is words already on the card: an answer, the first post on a card at work and on a decision card.
    const hosts = new Set(threads.map((t) => { const h = hostName(t); return h ? `${h === 'opener' ? 'opener' : 'answer'}:${t.state === 'needs' ? 'needs' : 'other'}` : '' }))
    for (const k of ['answer:other', 'answer:needs', 'opener:other', 'opener:needs']) expect(hosts.has(k), k).toBe(true)
    // The entry kinds as the source declares them (thread-card-entries.ts CardEntry.kind).
    const src = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-card-entries.ts'), 'utf8')
    const line = src.split('\n').find((l) => /^\s*kind: '/.test(l))!
    expect([...entryKinds].sort()).toEqual(quotedStrings(line).sort())
  })
})
