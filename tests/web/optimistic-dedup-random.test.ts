/**
 * Seeded random use of one chat against the optimistic-bubble dedup
 * (web/src/components/sessions/optimistic-dedup.ts), the way the component drives it
 * (SessionChatHistory.tsx: the turn watermark, sticky consumption). Each seed is one
 * person's session: sends (the same words twice in a row too, and the words of rows
 * already in the chat), sends while offline that fail and are sent again with Retry, a
 * queued message edited before it went out, the server writing the rows of queued sends
 * out of the order they were sent in (a Retry goes to the back of the queue), rows other
 * writers add with the same words, deltas arriving in pieces, turns starting
 * (the watermark moves), and a sleep: while the laptop sleeps the session's agent writes
 * turns, and after the wake the whole history is read again, so those turns land past the
 * watermark (2026-12-16, wake typing: a send with the words of one of them was hidden).
 * On the code before the time floor and the row claims, most seeds fail.
 *
 * What it asserts, after every step: every message the person sent shows (as its bubble
 * or as its own row); and once everything has been delivered and read, each shows
 * exactly once. A failing seed prints its steps. The same again with the session host's clock
 * off from the server's: past the slack, behind, a send may end up shown twice, never hidden.
 */
import { describe, it, expect } from 'vitest'
import { dedupeOptimisticMessages, BUBBLE_CLOCK_SLACK_MS } from '@/components/sessions/optimistic-dedup'

/** mulberry32: the same deterministic PRNG the chat lab uses. */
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

interface Row {
  role: 'user' | 'assistant'
  text: string
  timestamp: string
  walnutMessageId?: string
  msgId?: string
  /** The send this row is the echo of (the test's own bookkeeping; dedup never reads it). */
  owner?: string
}
interface Bubble {
  queueId: string
  text: string
  status: 'pending' | 'delivered' | 'failed'
  timestamp: string
  userUuid?: string
}

/** Words people send again and again, and that the agent's own turns use too. */
const COMMON = ['ok', 'go on', 'yes', 'Step 4: run the tests', 'looks good', 'try again']
const HOUR = 3_600_000

/** `skewMs`: how far the session host's clock (the rows' times) is from the Walnut server's
 *  (the bubbles' times); negative is behind. */
function run(seed: number, steps = 70, skewMs = 0) {
  const rnd = mulberry32(seed)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
  let clock = 1_800_000_000_000
  const iso = (ms: number) => new Date(ms).toISOString()
  /** A time the session host writes on a row. */
  const host = (ms: number) => iso(ms + skewMs)
  const server: Row[] = []
  let messages: Row[] = []
  let watermark = 0
  const bubbles: Bubble[] = []
  /** Sent, not yet written by the server (the queue): delivered first come first served. */
  const queued: string[] = []
  const consumed = new Set<string>()
  /** The rows those bubbles took (the component's consumedRowKeys). */
  const claimed = new Set<string>()
  let online = true
  let n = 0
  let lastText = ''
  const log: string[] = []

  // The chat as it was before this person's sends: older turns, with common words in them.
  for (let i = 0; i < 6; i++) {
    clock += 60_000
    server.push({ role: 'user', text: pick(COMMON), timestamp: host(clock), msgId: `old-${i}` })
    server.push({ role: 'assistant', text: `answer ${i}`, timestamp: host(clock + 500) })
  }
  messages = server.slice()
  watermark = messages.length
  // The person starts a while after the last of those turns (another writer's row with the same
  // words written seconds before a send is the one case no rule can tell apart: see the module).
  clock += 120_000

  const render = () => {
    const visible = bubbles.filter((b) => !consumed.has(b.queueId))
    const kept = new Set(dedupeOptimisticMessages(visible, messages, watermark, { claimed }).map((b) => b.queueId))
    for (const b of visible) if (!kept.has(b.queueId)) consumed.add(b.queueId)
    return kept
  }
  /** How many times each send shows: its bubble on screen, plus its own row loaded. */
  const shown = (kept: Set<string>) => bubbles.map((b) => ({
    id: b.queueId,
    text: b.text,
    times: (kept.has(b.queueId) ? 1 : 0) + messages.filter((r) => r.owner === b.queueId).length,
  }))
  const deliver = (id: string) => {
    const b = bubbles.find((x) => x.queueId === id)!
    queued.splice(queued.indexOf(id), 1)
    b.status = 'delivered'
    clock += 300 + Math.floor(rnd() * 900)
    server.push({
      role: 'user', text: b.text, timestamp: host(clock), owner: id,
      ...(b.userUuid ? { msgId: b.userUuid } : {}),
      // The echo claim is in memory on the server: a restart loses it.
      ...(rnd() < 0.5 ? { walnutMessageId: id } : {}),
    })
    if (rnd() < 0.7) server.push({ role: 'assistant', text: `reply to ${id}`, timestamp: host(clock + 400) })
  }

  const actions: Array<[number, string, () => void]> = [
    [5, 'send', () => {
      const r = rnd()
      const text = r < 0.3 && lastText ? lastText : r < 0.7 ? pick(COMMON) : `note ${seed}-${n}`
      const queueId = `qm-${++n}`
      bubbles.push({
        queueId, text, status: online ? 'pending' : 'failed', timestamp: iso(clock),
        ...(rnd() < 0.3 ? { userUuid: `uu-${n}` } : {}),
      })
      if (online) queued.push(queueId)
      lastText = text
      log.push(`send ${queueId} "${text}"${online ? '' : ' (offline: failed)'}`)
    }],
    [4, 'deliver', () => {
      // The server's queue goes on whether or not this browser is online, in its order: the CLI
      // takes queued sends first come first served. A send's row comes after a later one's only
      // when it was sent again (Retry re-enqueues it at the end).
      if (!queued.length) return
      const id = queued[0]!
      deliver(id)
      log.push(`server writes ${id}`)
    }],
    [4, 'fetch', () => {
      if (messages.length >= server.length) return
      const k = 1 + Math.floor(rnd() * (server.length - messages.length))
      messages = server.slice(0, messages.length + k)
      log.push(`delta +${k}`)
    }],
    [2, 'turn', () => {
      render()
      watermark = messages.length
      log.push(`turn starts: watermark ${watermark}`)
    }],
    [1, 'edit', () => {
      const pending = queued.map((id) => bubbles.find((b) => b.queueId === id)!)
      if (!pending.length) return
      const b = pick(pending)
      b.text = rnd() < 0.5 ? pick(COMMON) : `${b.text} (edited)`
      log.push(`edit ${b.queueId} "${b.text}"`)
    }],
    [1, 'offline', () => { online = !online; log.push(online ? 'online' : 'offline') }],
    [2, 'retry', () => {
      const failed = bubbles.filter((b) => b.status === 'failed')
      if (!failed.length || !online) return
      const b = pick(failed)
      b.status = 'pending'
      b.timestamp = iso(clock)
      queued.push(b.queueId)
      log.push(`retry ${b.queueId}`)
    }],
    [1, 'sleep', () => {
      // The laptop sleeps for hours; the agent writes turns meanwhile, the last one at least
      // ten minutes before the wake; after the wake the whole history is read again.
      // The server works on meanwhile: what was queued is delivered first (its rows come first).
      const sleep = (1 + Math.floor(rnd() * 5)) * HOUR
      const turns = 1 + Math.floor(rnd() * 4)
      const wake = clock + sleep
      while (queued.length) deliver(queued[0]!)
      for (let i = 0; i < turns; i++) {
        const at = clock + Math.floor(((i + 1) / (turns + 1)) * (wake - 10 * 60_000 - clock))
        server.push({ role: 'user', text: pick(COMMON), timestamp: host(at), msgId: `asleep-${seed}-${n}-${i}` })
        server.push({ role: 'assistant', text: `asleep answer ${i}`, timestamp: host(at + 500) })
      }
      clock = wake
      messages = server.slice()
      log.push(`sleep ${sleep / HOUR} h, ${turns} turns written; whole history read again`)
    }],
  ]
  const total = actions.reduce((s, [w]) => s + w, 0)

  for (let step = 0; step < steps; step++) {
    clock += 1_000 + Math.floor(rnd() * 20_000)
    let r = rnd() * total
    const [, , act] = actions.find(([w]) => (r -= w) < 0) ?? actions[0]!
    act()
    const missing = shown(render()).filter((s) => s.times === 0)
    if (missing.length) return { ok: false as const, why: `step ${step}: not shown ${JSON.stringify(missing)}`, log }
  }

  // Quiescence: back online, every failed send retried, every send written, everything read.
  online = true
  for (const b of bubbles) if (b.status === 'failed') { b.status = 'pending'; b.timestamp = iso(clock); queued.push(b.queueId) }
  while (queued.length) { clock += 2_000; deliver(queued[0]!); render() }
  messages = server.slice()
  render()
  const end = shown(render())
  // A host clock behind by more than the slack may show a send twice (the safe direction:
  // optimistic-dedup.ts BUBBLE_CLOCK_SLACK_MS); it must still never hide one.
  const wrong = end.filter((s) => (skewMs < -BUBBLE_CLOCK_SLACK_MS ? s.times < 1 : s.times !== 1))
  if (wrong.length) return { ok: false as const, why: `at the end, not exactly once: ${JSON.stringify(wrong)}`, log }
  return { ok: true as const, sends: bubbles.length }
}

function seeds(from: number, to: number, skewMs = 0) {
  let sends = 0
  const failed: Array<{ seed: number; why: string; log: string[] }> = []
  for (let seed = from; seed <= to; seed++) {
    const r = run(seed, 70, skewMs)
    if (r.ok) sends += r.sends
    else failed.push({ seed, why: r.why, log: r.log })
  }
  if (failed.length) {
    const first = failed[0]!
    expect.fail(`${failed.length} of ${to - from + 1} seeds: ${failed.map((f) => f.seed).join(' ')}\n`
      + `${failed.slice(0, 5).map((f) => `seed ${f.seed}: ${f.why}`).join('\n')}\n`
      + `seed ${first.seed} steps:\n  ${first.log.join('\n  ')}`)
  }
  // The generator really sends: a few hundred messages over the seeds.
  expect(sends).toBeGreaterThan(300)
}

describe('optimistic bubbles under random use: every message sent shows, and at the end exactly once', () => {
  it('300 seeded sessions', () => seeds(1, 300))
  // The session host's clock off from the Walnut server's: within the slack nothing changes; past
  // it, behind, a send may show twice but is never hidden; ahead, rows only look newer.
  for (const skewMs of [-5_000, -30_000, 30_000]) {
    it(`300 seeded sessions, the host clock ${skewMs / 1000} s off`, () => seeds(1001, 1300, skewMs))
  }
})
