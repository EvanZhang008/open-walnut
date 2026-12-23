/**
 * Voice mode hears a take while its pause is still being waited out (web/src/voice/hear-ahead.ts),
 * driven by the real voice activity: the pause ends a take exactly when it did before, and the
 * words used are never those of a recording that misses a sound.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { AHEAD_AFTER_MS, CLAIM_WAIT_MS, HearAhead } from '../../../web/src/voice/hear-ahead'
import type { Take } from '../../../web/src/voice/take-recorder'
import { LISTEN_OPTIONS, VoiceActivity } from '../../../web/src/voice/voice-activity'

const STEP = 50
const LOUD = 0.2
const QUIET = 0.0005
/** A twentieth as loud as their voice, under the level for speech: words trailing off. */
const SOFT = 0.006
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

interface Said { until: number; text: string }

/** A take fed one level per 50 ms. A clip is the moment it was cut; its words are that moment. */
async function run(levels: number[], opts: { ahead?: boolean; hear?: (at: number) => Promise<string>; /** How long a clip cut at a moment is once decoded (all of it by default). */ holds?: (at: number) => number | undefined; activity?: VoiceActivity; /** How long before each sample (50 ms by default). */ step?: (i: number) => number } = {}) {
  const activity = opts.activity ?? new VoiceActivity(LISTEN_OPTIONS)
  activity.reset(LISTEN_OPTIONS)
  const asked: number[] = []
  const aborted: number[] = []
  const heard: string[] = []
  let now = 0
  let spoke = false
  const ahead = new HearAhead({
    soFar: async () => ({ blob: new Blob(['x']), format: 'webm', ms: now } as Take),
    hear: async (clip, signal) => {
      asked.push(clip.ms)
      signal.addEventListener('abort', () => aborted.push(clip.ms))
      return { text: await (opts.hear ?? (async (at) => String(at)))(clip.ms), ms: 5, audioMs: (opts.holds ?? ((at) => at))(clip.ms) }
    },
    heard: (text) => { heard.push(text) },
  })
  for (const [i, level] of levels.entries()) {
    now += opts.step?.(i) ?? STEP
    const event = activity.push(level, now)
    if (event === 'speech-start') spoke = true
    if (spoke && opts.ahead !== false) ahead.tick(1, activity.stillMs)
    await settle()
    if (event === 'end-of-speech') {
      const claimed = await ahead.claim(1)
      return { endedAt: now, words: claimed ? { until: Number(claimed.text), text: claimed.text } as Said : null, asked, aborted, heard }
    }
  }
  return { endedAt: null, words: null, asked, aborted, heard }
}
const of = (level: number, ms: number) => new Array<number>(ms / STEP).fill(level)

describe('a take heard ahead of its end', () => {
  it('is asked for once it has been still for a moment, and is the take when the pause ends it', async () => {
    const got = await run([...of(LOUD, 600), ...of(QUIET, 1500)])
    expect(got.asked).toHaveLength(1)
    expect(got.asked[0]).toBe(650 + AHEAD_AFTER_MS)
    expect(got.words?.until).toBe(got.asked[0])
    expect(got.heard).toEqual([String(got.asked[0])])
  })

  it('is used only when its clip held the take up to its last sound', async () => {
    const said = [...of(LOUD, 600), ...of(QUIET, 1500)]
    // What lacks is quiet, or the recorder's own start: every word is there. (MP4 may hold a little more than was recorded.)
    for (const lacks of [-31, 0, 200, 300]) expect((await run(said, { holds: (at) => at - lacks })).words, String(lacks)).not.toBeNull()
    // A recorder that packs its sound a second at a time: the last words may not be in it. Or nobody measured it.
    for (const holds of [(at: number) => at - 301, (at: number) => at - 1000, () => 0, () => undefined]) {
      const got = await run(said, { holds })
      expect(got.asked, String(holds)).toHaveLength(1)
      expect(got.words, String(holds)).toBeNull()
      expect(got.heard, String(holds)).toEqual([])
      expect(got.endedAt).toBe(650 + 1200)
    }
  })

  it('is not asked for again in a conversation whose recorder hands over too little twice running', async () => {
    const answers: (number | undefined | Error)[] = [900, undefined, 1000, 900, new Error('unreadable'), 1000, 1000]
    const missed: (number | undefined)[] = []
    let asked = 0
    const ahead = new HearAhead({
      soFar: async () => ({ blob: new Blob(['x']), format: 'mp4', ms: 1500 }),
      hear: async () => { const audioMs = [1500, ...answers][asked++]; if (audioMs instanceof Error) throw audioMs; return { text: 'words', ms: 5, audioMs } },
      heard: () => {},
      missed: (_clip, audioMs) => { missed.push(audioMs) },
    })
    const still = async (take: number) => { ahead.tick(take, AHEAD_AFTER_MS); await settle(); ahead.tick(take, null) }
    for (let take = 1; take <= 5; take++) await still(take)
    // Whole, too little, not measured: that is two.
    expect(asked).toBe(3)
    expect(missed).toEqual([900, undefined])
    ahead.close()
    for (let take = 6; take <= 9; take++) await still(take)
    expect(asked).toBe(5)
    ahead.close()
    // One that could not be heard at all counts too.
    for (let take = 10; take <= 13; take++) await still(take)
    expect(asked).toBe(7)
    expect(missed).toHaveLength(6)
  })

  it('goes when they talk on: the next pause hears the whole take again', async () => {
    const got = await run([...of(LOUD, 600), ...of(QUIET, 700), ...of(LOUD, 600), ...of(QUIET, 1500)])
    expect(got.asked).toHaveLength(2)
    expect(got.words?.until).toBe(got.asked[1])
    expect(got.asked[1]).toBeGreaterThan(1900)
  })

  it('goes for a sound softer than speech too, right up to the moment the take ends', async () => {
    for (const at of [500, 800, 1100, 1150]) {
      const quiet = of(QUIET, 1500)
      quiet[at / STEP] = SOFT
      const got = await run([...of(LOUD, 600), ...quiet])
      expect(got.endedAt, String(at)).toBe(650 + 1200)
      if (got.words) expect(got.words.until, String(at)).toBeGreaterThan(600 + at)
    }
  })

  it('waits for a voice that trails off softly after loud words, though the floor takes it for the room', async () => {
    const got = await run([...of(LOUD, 600), ...of(SOFT, 900), ...of(QUIET, 1500)])
    if (got.words) expect(got.words.until).toBeGreaterThan(1500)
    for (const at of got.asked) expect(at).toBeGreaterThan(1500)
  })

  it('a quiet room is no sound; in a loud one, where a soft word would not stand out, takes are heard whole', async () => {
    expect((await run([...of(LOUD, 600), ...of(0.0035, 1500)])).words).not.toBeNull()
    // However long the room was heard before they spoke.
    const loud = await run([...of(0.006, 20_000), ...of(LOUD, 600), ...of(0.006, 1500)])
    expect(loud.endedAt).not.toBeNull()
    expect(loud.asked).toEqual([])
  })

  it('softer words after a take that was ended mid-word are not the room', async () => {
    // Loud words, a tap that sends them, then the next take: the floor is still where the loud words left it.
    const activity = new VoiceActivity(LISTEN_OPTIONS)
    for (let t = STEP; t <= 1500; t += STEP) activity.push(LOUD, t)
    const got = await run([...of(LOUD, 600), ...of(QUIET, 600), ...of(0.02, 3000), ...of(QUIET, 1500)], { activity })
    if (got.words) expect(got.words.until).toBeGreaterThan(4200)
  })

  it('time nobody listened in is no stillness: the take is heard whole', async () => {
    // The page is held up for 0.7 s after the pass was asked for; whatever was said then is in the recording only.
    const held = await run([...of(LOUD, 600), ...of(QUIET, 1500)], { step: (i) => (i === 24 ? 700 : STEP) })
    expect(held.asked.length).toBeGreaterThan(0)
    if (held.words) expect(held.words.until).toBeGreaterThan(600 + 24 * STEP - 600 + 700)
    // A gap long enough for a short word.
    const short = await run([...of(LOUD, 600), ...of(QUIET, 1500)], { step: (i) => (i === 24 ? 150 : STEP) })
    if (short.words) expect(short.words.until).toBeGreaterThan(24 * STEP + 150)
    // A hidden tab: one sample a second.
    const hidden = await run([...of(LOUD, 600), ...of(QUIET, 1500)], { step: (i) => (i < 12 ? STEP : 1000) })
    expect(hidden.endedAt).not.toBeNull()
    expect(hidden.words).toBeNull()
  })

  it('a pass that hangs once the take is over is given up, and so is one of a closed conversation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const signals: AbortSignal[] = []
      const heard: string[] = []
      let answer: (heard: { text: string; ms: number }) => void = () => {}
      const make = () => new HearAhead({
        soFar: async () => ({ blob: new Blob(['x']), format: 'webm', ms: 10_000 }),
        hear: (_clip, signal) => { signals.push(signal); return new Promise((resolve) => { answer = resolve }) },
        heard: (text) => { heard.push(text) },
      })
      const hung = make()
      hung.tick(1, AHEAD_AFTER_MS)
      await settle()
      const claimed = hung.claim(1)!
      await vi.advanceTimersByTimeAsync(CLAIM_WAIT_MS + 1000)
      expect(await claimed).toBeNull()
      expect(signals[0]!.aborted).toBe(true)
      // Once may be an engine that was still loading; after twice in a row it is not asked twice for the takes after it.
      hung.tick(2, AHEAD_AFTER_MS)
      await settle()
      const again = hung.claim(2)!
      await vi.advanceTimersByTimeAsync(CLAIM_WAIT_MS + 1000)
      expect(await again).toBeNull()
      hung.tick(3, AHEAD_AFTER_MS)
      await settle()
      expect(signals).toHaveLength(2)
      const closed = make()
      closed.tick(1, AHEAD_AFTER_MS)
      await settle()
      void closed.claim(1)
      closed.close()
      answer({ text: 'late', ms: 1 })
      await settle()
      expect(signals[2]!.aborted).toBe(true)
      expect(heard).toEqual([])
    } finally { vi.useRealTimers() }
  })

  it('one that failed, or found no words, leaves the take to be heard whole, and is not asked for again', async () => {
    for (const hear of [async () => { throw new Error('no engine') }, async () => '  ']) {
      const got = await run([...of(LOUD, 600), ...of(QUIET, 1500)], { hear })
      expect(got.asked).toHaveLength(1)
      expect(got.words).toBeNull()
      expect(got.heard).toEqual([])
    }
  })

  it('a dropped pass stops the engine and tells nobody its words', async () => {
    let answer: (text: string) => void = () => {}
    const slow = () => new Promise<string>((resolve) => { answer = resolve })
    const got = await run([...of(LOUD, 600), ...of(QUIET, 600), ...of(LOUD, 200)], { hear: slow })
    expect(got.aborted).toEqual(got.asked)
    answer('late')
    await settle()
    expect(got.heard).toEqual([])
  })

  it('over 400 made-up ways of talking: the take ends when it always did, and no sound is missing from its words', async () => {
    // A small generator with a fixed seed: the same ways of talking every run.
    let seed = 7
    const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    let used = 0
    // One room for all of them, as in a conversation: what one take teaches is there for the next.
    const rooms = { before: new VoiceActivity(LISTEN_OPTIONS), got: new VoiceActivity(LISTEN_OPTIONS) }
    for (let n = 0; n < 400; n++) {
      const levels: number[] = of(LOUD, 300)
      for (let part = 0; part < 1 + Math.floor(random() * 6); part++) {
        levels.push(...of(QUIET, STEP * Math.floor(random() * 23)), ...of([LOUD, LOUD, 0.02, SOFT][Math.floor(random() * 4)]!, STEP * (1 + Math.floor(random() * 14))))
      }
      levels.push(...of(QUIET, 1500))
      // Now and then a take is ended mid-word before it (a tap), and the page is held up in it.
      if (random() < 0.3) for (const room of Object.values(rooms)) { room.reset(LISTEN_OPTIONS); for (let t = STEP; t <= 1000; t += STEP) room.push(LOUD, t) }
      const heldAt = random() < 0.3 ? Math.floor(random() * levels.length) : -1
      const step = (i: number) => (i === heldAt ? 300 + STEP * Math.floor(heldAt % 9) : STEP)
      const at: number[] = []
      levels.reduce((t, _level, i) => (at[i] = t + step(i)), 0)
      const before = await run(levels, { ahead: false, activity: rooms.before, step })
      const got = await run(levels, { activity: rooms.got, step })
      expect(got.endedAt).toBe(before.endedAt)
      if (!got.words) continue
      used++
      // The last moment there was, or may have been, a sound before the take ended.
      const last = levels.reduce((t, level, i) => (at[i]! <= got.endedAt! && (level > QUIET || i === heldAt) ? at[i]! : t), 0)
      expect(got.words.until, String(n)).toBeGreaterThan(last)
    }
    // The rest end within a moment of a soft sound (one part in four is soft): those are heard whole.
    expect(used).toBeGreaterThan(200)
  })
})

describe('the hook (useVoiceConversation.ts)', () => {
  const hook = readFileSync(new URL('../../../web/src/hooks/useVoiceConversation.ts', import.meta.url), 'utf8')

  it('looks for a sound in the sample that ends the take before it uses what was heard ahead', () => {
    const tick = hook.indexOf('ahead().tick(s.take, stillMs)')
    expect(tick).toBeGreaterThan(0)
    expect(hook.indexOf("dispatch({ type: 'end-of-speech' })")).toBeGreaterThan(tick)
  })

  it('wakes both engines as they begin to talk: each leaves memory after ten quiet minutes', () => {
    expect(hook).toMatch(/if \(step\.state\.heard && !current\.heard\) \{ void warmUpVoice\(\)[^\n]*warmupStt\(\); \}/)
  })

  it('hears a take a tap ended whole, and drops the pass with the take', () => {
    expect(hook).toContain("if (event.type === 'tap') ahead().drop();")
    expect(hook).toContain("if (after?.phase !== 'listening' || after.take !== current.take) ahead().drop();")
  })
})
