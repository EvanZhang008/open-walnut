/**
 * Voice conversation in a session's composer (experimental `voice_conversation`):
 * Talk opens it listening, a pause sends what was heard with the voice-reply hint,
 * the turn's answer is read aloud piece by piece from /api/v1/voice/speak (as it
 * streams, sentence by sentence, when the text arrives as it is written), talking
 * over it stops it (words cut it and are sent; a noise only holds it, and it is read
 * on), and Keyboard brings the composer back. A server with no voice
 * falls back to the device's own (speechSynthesis, a no-op in an automated page).
 *
 * Registered by voice-conversation.spec.ts (Chromium) and its .webkit twin (the Mac
 * app's engine; Playwright's Linux WebKit has no MediaRecorder, so the twin skips there).
 * The mic is the synthetic one (fake-mic.ts); its level is set by the test.
 * The session is the mock harness's; the transcription and speech routes are stubbed.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { useSyntheticMic } from './fake-mic'
import { dropFakes } from './route-teardown'
import { pausePageClock } from './page-clock'
import { injectEvent, MOCK_SESSION_ID, mockSession, open, takeLine, waitForStream, waitForWs } from './mock-session-harness'
import { CANCELLED_CUE_PEAK, CUE_PEAK, SWELL } from '../../../web/src/voice/waiting-cue'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag'
import { SAID_ALOUD_OUTCOME } from '../../../src/lib/history-session-envelope'
import { holdsWholeTake } from '../../../web/src/voice/hear-ahead'

export const LOUD = 0.3
export const QUIET = 0.0005
/** Louder than the room, below what voice activity calls speech: a few soft words. */
export const SOFT = 0.012
/** How long the engine says a clip is, where the test does not measure it: no take here is longer. */
export const ALL_OF_IT = 60_000

/** A short silent WAV: decodable by Web Audio, so the server-voice path plays it (into the muted sink). */
function silentWav(ms: number): Buffer {
  const rate = 8000
  return silentWavOf(rate, Math.round(rate * ms / 1000))
}

/** A 16-bit mono WAV of `n` samples at `rate`, all of them zero. */
function silentWavOf(rate: number, n: number): Buffer {
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  return b
}

/** A WAV of steady noise: a voice that sounds, for what listens to what the page plays (the same noise every time). */
function noiseWav(ms: number): Buffer {
  const rate = 16_000
  const n = Math.round(rate * ms / 1000)
  const b = silentWavOf(rate, n)
  let seed = 12345
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    b.writeInt16LE(Math.round((seed / 0x7fffffff - 0.5) * 0.4 * 32767), 44 + i * 2)
  }
  return b
}

/** Silent raw PCM as the local voice streams it (audio/L16: 16-bit big-endian, 24 kHz mono). */
function silentL16(ms: number): Buffer {
  return Buffer.alloc(Math.round(24 * ms) * 2)
}

interface Captured { sends: { message: string; hints?: unknown }[]; speaks: string[]; streamAsked: boolean[]; acks: number; cuts: { path: string; heard: unknown; unheard?: unknown; sendsBefore: number }[] }

export async function setup(page: Page, opts: { serverVoice: boolean; refuseMic?: boolean; pcm?: boolean; hearsSpeaker?: boolean; noVoice?: boolean; stopWord?: boolean; beside?: boolean }): Promise<Captured> {
  const captured: Captured = { sends: [], speaks: [], streamAsked: [], acks: 0, cuts: [] }
  // The track says what was asked of it, as a real one does: in Chromium voice mode asks for echo
  // cancelling; in WebKit it does not, and there the sound that stopped the answer is asked for a voice (hence `voice`).
  // (`hearsSpeaker`: the track says nothing of it, as the Mac app's does: no browser cancels the answer from that mic.)
  await useSyntheticMic(page, { gain: QUIET, refuse: opts.refuseMic ? 'NotAllowedError' : undefined, asAsked: !opts.hearsSpeaker, voice: !opts.noVoice, noise: opts.noVoice })
  // Every loudness a sound of the page is ramped up to (the waiting cue's notes are the only ramps voice mode makes).
  await page.addInitScript(() => {
    const ramp = AudioParam.prototype.linearRampToValueAtTime
    AudioParam.prototype.linearRampToValueAtTime = function (this: AudioParam, value: number, endTime: number) {
      ;((window as unknown as { __rampPeaks?: number[] }).__rampPeaks ??= []).push(value)
      ;((window as unknown as { __rampAt?: number[] }).__rampAt ??= []).push(performance.now())
      return ramp.call(this, value, endTime)
    }
  })
  // The session:send RPC is answered here, so the message is "accepted" with no server session.
  await page.addInitScript(() => {
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) {
      try {
        const parsed = JSON.parse(String(data))
        if (parsed.type === 'req' && parsed.method === 'session:send') {
          ;(window as unknown as { __voiceSends: unknown[] }).__voiceSends ??= []
          ;(window as unknown as { __voiceSends: unknown[] }).__voiceSends.push(parsed.payload ?? parsed.params ?? parsed.data)
          const messageId = `m-${Date.now()}`
          ;((window as unknown as { __voiceIds?: string[] }).__voiceIds ??= []).push(messageId)
          setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: { messageId } }) })), 20)
          return
        }
      } catch { /* not JSON */ }
      return send.call(this, data as never)
    }
  })
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const json = await res.json()
    // The flag on for this page only (the shared fixture server's config is left alone).
    json.config.experimental = { ...(json.config.experimental ?? {}), voice_conversation: true, ...(opts.stopWord ? { voice_stop_word: true } : {}), ...(opts.beside ? { voice_answer_beside: true } : {}) }
    await route.fulfill({ response: res, json })
  })
  await page.route('**/api/stt/transcribe**', (route) => route.fulfill({ json: { text: 'What is on today?', durationMs: 900, recordingId: 'rec-voice-1' } }))
  // Opening voice mode asks the warm-up (it answers with the status); an older server only has the status.
  await page.route((url) => url.pathname === '/api/v1/voice/status' || url.pathname === '/api/v1/voice/warmup', (route) => route.fulfill({ json: { engine: opts.serverVoice ? 'elevenlabs' : 'device', engines: [] } }))
  // Gone since 2026-12-28 (the route answers older apps only): any ask is counted.
  await page.route('**/api/v1/voice/ack', (route) => { captured.acks += 1; return route.fulfill({ json: { kind: 'none', say: null } }) })
  await page.route('**/api/v1/voice/speak', async (route) => {
    const asked = JSON.parse(route.request().postData() ?? '{}')
    captured.speaks.push(asked.text)
    captured.streamAsked.push(asked.stream === true)
    if (!opts.serverVoice) return route.fulfill({ status: 503, json: { error: { code: 'tts_unavailable', message: 'No voice engine on this server' } } })
    if (opts.pcm) return route.fulfill({ status: 200, contentType: 'audio/L16; rate=24000; channels=1', body: silentL16(1500) })
    return route.fulfill({ status: 200, contentType: 'audio/mpeg', body: silentWav(1500) })
  })
  // The reading cut short: what the person heard of it goes to the server (the session is told with its next message).
  await page.route('**/api/v1/sessions/*/voice/cut', async (route) => {
    // How many messages had gone out when the cut came: the one the cut belongs with must not be among them.
    captured.cuts.push({ path: new URL(route.request().url()).pathname, ...(JSON.parse(route.request().postData() ?? '{}') as { heard: unknown; unheard?: unknown }), sendsBefore: (await sends(page)).length })
    await route.fulfill({ json: { ok: true } })
  })
  await mockSession(page, [], 'idle')
  return captured
}

export async function sends(page: Page) {
  return page.evaluate(() => (window as unknown as { __voiceSends?: { message?: string; hints?: unknown }[] }).__voiceSends ?? [])
}

/** The session has the last message sent (the server's own event for it). */
async function delivered(page: Page) {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __voiceIds?: string[] }).__voiceIds?.length ?? 0), { timeout: 10_000 }).toBeGreaterThan(0)
  const id = await page.evaluate(() => (window as unknown as { __voiceIds: string[] }).__voiceIds.at(-1)!)
  await injectEvent(page, 'session:messages-delivered', { sessionId: MOCK_SESSION_ID, count: 1, messageIds: [id] })
}

const rampPeaks = (page: Page) => page.evaluate(() => (window as unknown as { __rampPeaks?: number[] }).__rampPeaks ?? [])
export const micGain = (page: Page, g: number) => page.evaluate((v) => (window as unknown as { __micGain?: (g: number) => void }).__micGain?.(v), g)
const phase = (page: Page) => page.getByTestId('voice-bar').getAttribute('data-phase')

export async function openVoice(page: Page) {
  await open(page)
  await waitForWs(page)
  await waitForStream(page)
  const column = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await column.getByTestId('voice-talk-entry').click()
  await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
  return column
}

export async function talkAndPause(page: Page) {
  await micGain(page, LOUD)
  await page.waitForTimeout(900)
  await micGain(page, QUIET)
}

/** A word of 1.3 s and the gap before the next, never a pause: the page itself talks on as soon as it has heard the quiet (its level ring fell by half), so a slow page or test never makes it longer. */
async function wordAndGap(page: Page) {
  await micGain(page, LOUD)
  await page.waitForTimeout(1_300)
  await page.getByTestId('voice-orb').evaluate((orb, [quiet, loud]) => new Promise<void>((done) => {
    const gain = (window as unknown as { __micGain: (g: number) => void }).__micGain
    const level = () => Number(orb.style.getPropertyValue('--voice-level'))
    const from = level()
    const seen = new MutationObserver(() => {
      if (level() > from / 2) return
      seen.disconnect()
      gain(loud)
      done()
    })
    seen.observe(orb, { attributes: true, attributeFilter: ['style'] })
    gain(quiet)
  }), [QUIET, LOUD] as const)
}

/**
 * Voice mode's time, moved by the test alone from here on (`page.clock.install()` comes before the page loads).
 * The page reads the mic every 50 ms and takes a pause for still only while no two readings are more than 110 ms
 * apart (voice-activity.ts, STILL_MAX_STEP_MS): time nobody listened in may hold a word. On a busy machine they
 * often are, and then the whole take is heard at its end, rightly. So a scenario that needs words heard ahead gives
 * the page every one of its readings.
 */
async function holdTime(page: Page) {
  await pausePageClock(page, { leadMs: 10_000 })
}
/** The mic at `level`, and the page has read it (its level ring says so): no more than a few readings of it are over by then. */
async function micReads(page: Page, level: number) {
  await micGain(page, level)
  const ring = () => page.getByTestId('voice-orb').evaluate((orb) => Number(orb.style.getPropertyValue('--voice-level')))
  await expect.poll(async () => { await page.clock.runFor(50); return (await ring()) > 0.4 }, { intervals: [20], timeout: 20_000 }).toBe(level === LOUD)
}
/**
 * `talkAndPause` in held time: words, then a pause long enough to be heard ahead (0.4 s) and too short to end the
 * take (1.2 s). The words heard ahead are with the page when it returns, and the take still goes on.
 */
async function talkUntilHeardAhead(page: Page) {
  await micReads(page, LOUD)
  // The recorder runs on the real clock: this is what it records.
  await page.waitForTimeout(900)
  await page.clock.runFor(900)
  await micReads(page, QUIET)
  const heard = page.waitForResponse((res) => res.url().includes('/api/stt/draft') && res.request().postDataJSON().final === true)
  await page.clock.runFor(500)
  await (await heard).finished()
  expect(await phase(page)).toBe('listening')
}
/** The rest of the pause that ends the take. */
const pauseOver = (page: Page) => page.clock.runFor(900)

/** A few soft words: how long the person talks, below what voice activity calls speech. */
export async function talkSoftly(page: Page, level = SOFT) {
  await micGain(page, level)
  await page.waitForTimeout(900)
  await micGain(page, QUIET)
}

export async function answer(page: Page, text: string) {
  await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: text })
}

/** From now on a take transcribes to nothing: what the mic picks up is a noise, not words. */
async function takesHoldNoWords(page: Page) {
  await page.route('**/api/stt/transcribe**', (route) => route.fulfill({ json: { text: '', durationMs: 400, recordingId: 'rec-voice-noise' } }))
}

/** From now on a take transcribes to `said.text`, and each take asked of the route is counted with its size. */
async function takesTranscribeTo(page: Page, said: { text: string; asked: number[] }) {
  await page.route('**/api/stt/transcribe**', (route) => {
    said.asked.push(route.request().postDataBuffer()?.length ?? 0)
    return route.fulfill({ json: { text: said.text, durationMs: 400, recordingId: 'rec-voice-held' } })
  })
}

/**
 * On a busy host the recorder hands over less than it recorded, and a take that may lack words goes to the engine as a
 * sentence (`reachesLastSound`, someone-spoke.test.ts). For a test of something else: no take of this page lacks any.
 */
async function noTakeLacksSound(page: Page) {
  await page.addInitScript(() => {
    const real = BaseAudioContext.prototype.decodeAudioData
    BaseAudioContext.prototype.decodeAudioData = async function (this: BaseAudioContext, data: ArrayBuffer) {
      const heard = await real.call(this, data)
      const whole = new AudioBuffer({ length: heard.length + 3 * heard.sampleRate, sampleRate: heard.sampleRate, numberOfChannels: 1 })
      whole.copyToChannel(heard.getChannelData(0), 0)
      return whole
    }
  })
}

/** The mic goes quiet the moment a take opens: a noise just long enough to pass for the start of words. */
async function quietOnceListening(page: Page, room = QUIET) {
  await page.evaluate((quiet) => {
    const w = window as unknown as { __micGain?: (g: number) => void }
    const seen = new MutationObserver(() => {
      if (document.querySelector('[data-testid="voice-bar"]')?.getAttribute('data-phase') !== 'listening') return
      w.__micGain?.(quiet)
      seen.disconnect()
    })
    seen.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-phase'] })
  }, room)
}

/** Notes when the wait begins each time, on the page's own clock (a poll from here can be a second late). */
async function trackWaits(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __waitAt?: number[] }
    const at = (w.__waitAt = [] as number[])
    let was = ''
    new MutationObserver(() => {
      const now = document.querySelector('[data-testid="voice-bar"]')?.getAttribute('data-phase') ?? ''
      if (now === 'waiting' && was !== 'waiting') at.push(performance.now())
      was = now
    }).observe(document.body, { attributes: true, childList: true, subtree: true, attributeFilter: ['data-phase'] })
  })
}
/** From the start of the last wait to each sound of the waiting cue in it, in ms. */
const cueAfterWait = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __waitAt?: number[]; __rampAt?: number[] }
  return (w.__rampAt ?? []).map((t) => Math.round(t - w.__waitAt!.at(-1)!)).filter((ms) => ms >= 0)
})
/** The wait has one note, two seconds in, and no second one: the page's clock (installed before its first load) runs on past where the sound that repeats would come again. */
async function expectOneNote(page: Page): Promise<number> {
  await expect.poll(async () => (await cueAfterWait(page)).length, { timeout: 20_000 }).toBeGreaterThan(0)
  await page.clock.runFor(SWELL.firstMs + SWELL.restsMs[0]!)
  const notes = await cueAfterWait(page)
  expect(notes).toHaveLength(1)
  // Counted from when the page shows the wait, a little after the cue's clock started (0.2 s on a busy host).
  expect(notes[0]).toBeGreaterThan(SWELL.firstMs / 2)
  return notes[0]!
}

/** Keeps the piece shown as being read, so a test can ask which one a sound stopped (the line leaves with the voice). */
export async function trackReading(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __lastReading?: string }
    new MutationObserver(() => {
      const text = document.querySelector('[data-testid="voice-reading"]')?.textContent?.replace(/\s+/g, ' ').trim()
      if (text) w.__lastReading = text
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
}
export const lastReading = (page: Page) => page.evaluate(() => (window as unknown as { __lastReading?: string }).__lastReading ?? '')

/** Four sentences the voice reads as pieces: long enough that a sound lands inside one of them. */
export const LONG_ANSWER = 'The first point is about the build. The second point is about the tests. The third point is about the review. The fourth point is about the release.'

/** `text` is `answer` from the start of one of its sentences to its end. */
export const restFromASentence = (answer: string, text: string) => answer.endsWith(text) && (text.length === answer.length || answer.slice(0, answer.length - text.length).endsWith('. '))

/** Every word of `answer` is in something that was asked of the voice (each a run of its words; the space between two is in neither). */
function allAsked(answer: string, speaks: string[]): boolean {
  const got = new Array<boolean>(answer.length).fill(false)
  for (const text of speaks) {
    const i = answer.indexOf(text)
    if (i < 0) return false
    got.fill(true, i, i + text.length)
  }
  return got.every((asked, k) => asked || answer[k] === ' ')
}

export function hasFfmpeg(): boolean {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 10_000 }); return true } catch { return false }
}

/** How much of a clip is loud, when the last loud moment ended, how long it is (ms), and how many words (sounds with a gap between) it holds, decoded by ffmpeg as the server decodes it. */
export function loudMs(clip: { audio: string; format: string }): { loud: number; lastLoud: number; total: number; words: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-voice-clip-'))
  try {
    const file = path.join(dir, `clip.${clip.format}`)
    fs.writeFileSync(file, Buffer.from(clip.audio, 'base64'))
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { maxBuffer: 64 * 1024 * 1024, timeout: 20_000 })
    const step = 320 // 20 ms
    let loud = 0
    let lastLoud = 0
    let words = 0
    for (let i = 0; i + step * 2 <= pcm.length; i += step * 2) {
      let sum = 0
      for (let k = 0; k < step; k++) sum += pcm.readInt16LE(i + k * 2) ** 2
      if (Math.sqrt(sum / step) / 32768 < LOUD / 6) continue
      if (!words || i / 32 - lastLoud >= 60) words++
      loud += 20
      lastLoud = i / 32 + 20
    }
    return { loud, lastLoud, total: pcm.length / 32, words }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

/** Every scenario, for the Chromium spec and its WebKit twin. */
export function registerVoiceConversationScenarios(): void {
  // Keyboard remounts the composer, which reads /api/config again as the page closes.
  test.afterEach(async ({ page }) => { await dropFakes(page) })

  test('talk, pause sends with the voice hint, the answer is read, then it listens again; Keyboard returns', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true })
    const column = await openVoice(page)

    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const sent = await sends(page)
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('What is on today?')
    expect(JSON.stringify(sent[0])).toContain('voice-reply')

    await answer(page, 'Two meetings and one review. The first is at ten.\n\n---\n\n| time | what |\n|---|---|\n| 10:00 | standup |')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-engine', 'elevenlabs')
    // Read piece by piece: the first sentence alone, then the rest; never the table.
    await expect.poll(() => captured.speaks.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
    expect(captured.speaks[0]).toBe('Two meetings and one review.')
    expect(captured.speaks.join(' ')).not.toContain('standup')

    // Done speaking: listening for the next thing said.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 })
    // Replay reads it again (the cached pieces, same words).
    await column.getByTestId('voice-replay').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 })

    // A second round works the same.
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(await sends(page)).toHaveLength(2)

    await column.getByTestId('voice-close').click()
    await expect(page.getByTestId('voice-bar')).toHaveCount(0)
    await expect(column.getByTestId('voice-talk-entry')).toBeVisible()
  })

  test('talking over the answer stops it and listens; the line shows how far it read, and the server is told what was heard', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, 'This is a long answer. '.repeat(8))
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    // The piece being said stands over the composer, and the said part of it grows.
    const line = page.getByTestId('voice-reading')
    await expect(line).toHaveText('This is a long answer.')
    // Over the box and as wide as it, never beside it (the box keeps its width).
    expect(await line.evaluate((el) => {
      const row = el.parentElement!.querySelector('.chat-input-row')!.getBoundingClientRect()
      const own = el.getBoundingClientRect()
      return { over: own.bottom <= row.top + 1, wide: Math.abs(own.width - row.width) < 2 }
    })).toEqual({ over: true, wide: true })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    // An interrupted reading shows the point it reached. The line stays as it was when the voice
    // stopped: the same piece, the part already said, and it says it is where the reading stopped.
    await expect(line).toHaveAttribute('data-stopped', 'true')
    await expect(line).toHaveText('This is a long answer.')
    const stoppedAt = (await page.getByTestId('voice-reading-stopped-said').textContent()) ?? ''
    expect(stoppedAt.length).toBeGreaterThan(0)
    expect('This is a long answer.'.startsWith(stoppedAt)).toBe(true)
    // The voice stopped, and the answer is only held: whether it is cut is for the take to say.
    const askedBefore = captured.speaks.length
    expect(captured.cuts).toHaveLength(0)
    // Still talking: the take hears it, and its words go out after the pause.
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 5_000 })
    await micGain(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(await sends(page)).toHaveLength(2)
    // Through what they said, and while the session works on it, the line is still there, where it stopped.
    await expect(line).toHaveAttribute('data-stopped', 'true')
    expect(await page.getByTestId('voice-reading-stopped-said').textContent()).toBe(stoppedAt)
    // Words: now it is a cut. Told once, for this session, with words of the answer and not the whole of
    // it, and before the message it belongs with went out.
    await expect.poll(() => captured.cuts.length).toBe(1)
    expect(captured.cuts[0]!.path).toBe(`/api/v1/sessions/${MOCK_SESSION_ID}/voice/cut`)
    expect(captured.cuts[0]!.sendsBefore).toBe(1)
    const heard = String(captured.cuts[0]!.heard)
    expect('This is a long answer. '.repeat(8)).toContain(heard)
    expect(heard.length).toBeLessThan('This is a long answer. '.repeat(8).length)
    // The rest of the cut answer is never read: the next thing asked of the voice is the new turn's.
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: 'A fresh reply now. ', msgId: 'msg-voice-fresh', taskId: '' })
    await expect.poll(() => captured.speaks.at(-1), { timeout: 20_000 }).toBe('A fresh reply now.')
    expect(captured.speaks.slice(askedBefore)).toEqual(['A fresh reply now.'])
    expect(captured.cuts).toHaveLength(1)
    // What is read next takes the line: it is the new piece's, and no longer where something stopped.
    await expect(line).toHaveText('A fresh reply now.', { timeout: 20_000 })
    await expect(line).not.toHaveAttribute('data-stopped', 'true')
  })

  test('a tap that cuts the reading leaves the line where it stopped too; it stays through what they say, and goes when they speak a second time', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    await column.screenshot({ path: 'test-results/voice-reading-live.png' })
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    const line = page.getByTestId('voice-reading')
    await expect(line).toHaveAttribute('data-stopped', 'true')
    await column.screenshot({ path: 'test-results/voice-reading-stopped.png' })
    expect(LONG_ANSWER).toContain((await line.textContent())!.replace(/\s+/g, ' ').trim())
    expect(((await page.getByTestId('voice-reading-stopped-said').textContent()) ?? '').length).toBeGreaterThan(0)
    // What they say after the tap: the line stays through it.
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await expect(line).toHaveAttribute('data-stopped', 'true')
    // They speak a second time, while the session works: it has done its work.
    await micGain(page, LOUD)
    await expect(line).toHaveCount(0, { timeout: 10_000 })
    await micGain(page, QUIET)
  })

  test('an answer read to its end leaves no line behind', async ({ page }) => {
    await setup(page, { serverVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, 'Two meetings and one review.')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    await expect(page.getByTestId('voice-reading')).toHaveCount(0)
  })

  // 2026-12-21: with the softer levels for a mic the browser cancels, typing or a cough stops the voice. It must not lose the answer.
  test('a noise over the answer only holds it: the take holds no words, and the answer is read on from the sentence it was in, nothing sent, no cut told', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'webkit', 'only a mic the browser cancels the output from holds the answer; WebKit is not asked to')
    const captured = await setup(page, { serverVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await takesHoldNoWords(page)
    await trackReading(page)
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)

    // A short noise (a key press run, a click): the voice stops, and nobody speaks into the take.
    await quietOnceListening(page)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    const askedBefore = captured.speaks.length
    const interrupted = await lastReading(page)
    expect(interrupted.length).toBeGreaterThan(0)
    expect(LONG_ANSWER).toContain(interrupted)
    // The take gives way after a moment, not after the six seconds of a take the person asked for.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 4_000 })
    // The piece it was in is asked for again: from the start of the sentence the voice was in (the piece's own start, when it was in its first).
    await expect.poll(() => captured.speaks[askedBefore] ?? '', { timeout: 10_000 }).not.toBe('')
    expect(restFromASentence(interrupted, captured.speaks[askedBefore]!)).toBe(true)

    // A longer one (a cough): the take hears something, and transcribes to nothing.
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    const askedBeforeCough = captured.speaks.length
    await micGain(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(() => captured.speaks.length, { timeout: 10_000 }).toBeGreaterThan(askedBeforeCough)

    // Read to its end, then it listens: every word of the answer was asked for, and after the last noise
    // the rest of it exactly once, in order, from the start of a sentence.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 30_000 })
    expect(allAsked(LONG_ANSWER, captured.speaks)).toBe(true)
    const afterCough = captured.speaks.slice(askedBeforeCough)
    expect(restFromASentence(LONG_ANSWER, afterCough.join(' '))).toBe(true)
    // A noise is no cut and no message.
    expect(captured.cuts).toEqual([])
    expect(await sends(page)).toHaveLength(1)
  })

  // 2026-12-28: through the Mac app's mic a slammed door or a cough ended the answer for good, and where the engine
  // wrote words for it (9 of 81 recorded ones) they went out as the person's. Here a noise with no voice in it, long
  // enough to be a speech start, and an engine that writes words for it.
  test('through a mic that hears the speaker, a loud noise only holds the answer: it is read on soon after, and what the engine makes of the noise is not sent', async ({ page }) => {
    await noTakeLacksSound(page)
    const captured = await setup(page, { serverVoice: true, hearsSpeaker: true, noVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const said = { text: 'Thanks for watching.', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    await page.route('**/api/stt/draft', (route) => route.fulfill({ json: { text: route.request().postDataJSON().final ? 'Thanks for watching.' : '', durationMs: 300 } }))
    await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-aside', debugAudioPath: '' } }))
    await trackReading(page)
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    const askedBefore = captured.speaks.length
    const interrupted = await lastReading(page)
    await micGain(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 10_000 })
    await expect.poll(() => captured.speaks[askedBefore] ?? '', { timeout: 10_000 }).not.toBe('')
    expect(restFromASentence(interrupted, captured.speaks[askedBefore]!)).toBe(true)
    // What it was taken for is said over the box, and nothing went out.
    await expect(page.getByTestId('voice-aside')).toContainText('Heard, not sent: "Thanks for watching."', { timeout: 20_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 30_000 })
    expect(captured.cuts).toEqual([])
    expect(await sends(page)).toHaveLength(1)
  })

  // Until 2026-12-29 a short whisper over the answer went this way too, and was gone: no line, no recording.
  test('through a mic that hears the speaker, a loud noise the engine finds no word in leaves no line, and its recording is kept', async ({ page }) => {
    await noTakeLacksSound(page)
    await setup(page, { serverVoice: true, hearsSpeaker: true, noVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const kept: { text: string; audio: string; error?: string }[] = []
    await takesHoldNoWords(page)
    await page.route('**/api/stt/draft', (route) => route.fulfill({ json: { text: '', durationMs: 300 } }))
    await page.route('**/api/stt/save', (route) => { kept.push(route.request().postDataJSON()); return route.fulfill({ json: { recordingId: 'rec-aside', debugAudioPath: '' } }) })
    await trackReading(page)
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await micGain(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 10_000 })
    await expect.poll(() => kept.length, { timeout: 20_000 }).toBe(1)
    expect(kept[0]!.text).toBe('')
    expect(kept[0]!.error).toBeUndefined()
    expect(kept[0]!.audio.length).toBeGreaterThan(1000)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 30_000 })
    await expect(page.getByTestId('voice-aside')).toHaveCount(0)
    expect(kept).toHaveLength(1)
    expect(await sends(page)).toHaveLength(1)
  })

  // 2026-12-28, two of six recorded "Stop."s: said low, a short one holds no more voice than a knock does.
  // (With a hum in the room no sample is still, so the engine has not begun on the take by the time it ends. And a recorder
  // may hand over a clip that lacks the end of the take, whose words are not believed.)
  for (const [where, room, lacksEnd] of [['', QUIET, false], [' in a room with a hum', SOFT, false], [' when the clip read ahead lacks its end', QUIET, true]] as const) test(`through a mic that hears the speaker, a "Stop." with no voice to be found in it still stops the answer${where}: it does not go on, and nothing is sent`, async ({ page }) => {
    await noTakeLacksSound(page)
    // The engine gets half a second to say what a take with no voice holds (STOP_READ_MS, the one timer that hands on null).
    // On a busy host its stand-in here can need longer, and the answer rightly goes on until the word is read: not what this tries.
    await page.addInitScript(() => {
      const real = window.setTimeout.bind(window)
      window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) => real(run, ms === 500 && rest.length === 1 && rest[0] === null ? 10_000 : ms, ...rest)) as typeof window.setTimeout
    })
    const captured = await setup(page, { serverVoice: true, hearsSpeaker: true, noVoice: true })
    const said = { text: 'What is on today?', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    // (An engine that hears a take ahead of its pause, from the first one on.)
    let short = false
    await page.route('**/api/stt/draft', (route) => {
      const final = !!route.request().postDataJSON().final, audioMs = final && short ? 1 : 60_000
      if (final) short = false
      return route.fulfill({ json: { text: final ? said.text : '', durationMs: 300, audioMs } })
    })
    await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-stop', debugAudioPath: '' } }))
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    said.text = 'Stop.'
    short = lacksEnd
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    const asked = captured.speaks.length
    await quietOnceListening(page, room)
    await micGain(page, LOUD)
    await expect.poll(() => captured.cuts.length, { timeout: 15_000 }).toBe(1)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    expect(captured.speaks.slice(asked)).toEqual([])
    await expect(page.getByTestId('voice-aside')).toHaveCount(0)
    expect(await sends(page)).toHaveLength(1)
  })

  test('a noise over a streaming answer: the pieces that came meanwhile are read after the held one, and the turn\'s end still listens', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'webkit', 'only a mic the browser cancels the output from holds the answer; WebKit is not asked to')
    const captured = await setup(page, { serverVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await takesHoldNoWords(page)
    const delta = (text: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: text, msgId: 'msg-voice-h', taskId: '' })
    await delta('The first point is about the build. ')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    await quietOnceListening(page)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    // More of the turn, and its end, while the answer is held.
    await delta('The second point is about the tests. ')
    await answer(page, 'The first point is about the build. The second point is about the tests. ')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 4_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 30_000 })
    // The held piece again, then the one that waited: the second point is asked for once only.
    expect(captured.speaks).toEqual(['The first point is about the build.', 'The first point is about the build.', 'The second point is about the tests.'])
    expect(captured.cuts).toEqual([])
    expect(await sends(page)).toHaveLength(1)
  })

  // 2026-12-21: any noise can hold the answer, and a speech engine may write a made-up word for a noise. A held take in
  // which no speech start follows therefore never cuts the answer and never goes to the session as the person's message.
  // 2026-12-26: it is not dropped either (it may be a soft word): it is heard aside, and a word found in it waits over
  // the box. Only a take in which speech was heard is cut for and sent.
  test('a short sound over the answer never cuts it or goes out, even when the engine hears a word in it: the answer is read on and the word waits over the box; someone who goes on talking is sent', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'webkit', 'only a mic the browser cancels the output from holds the answer; WebKit is not asked to')
    const captured = await setup(page, { serverVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    // From here the engine writes a word for whatever it is given.
    const said = { text: 'Stop.', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    // The pass that hears a take aside (it keeps nothing) writes that word too; it says no length, so no take is sent on its word.
    const aside: number[] = []
    await page.route('**/api/stt/draft', (route) => {
      const body = route.request().postDataJSON()
      if (!body.final) return route.fulfill({ json: { text: '', durationMs: 5 } })
      aside.push(String(body.audio).length)
      return route.fulfill({ json: { text: 'Stop.', durationMs: 300 } })
    })
    await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-aside', debugAudioPath: '' } }))
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)

    // A sound that is over when the voice stops: nothing is heard in the take that opens.
    await quietOnceListening(page)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    // The answer is read on. The take was heard aside: its word waits over the box, nothing sent, no cut told.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 6_000 })
    await expect(page.getByTestId('voice-aside')).toContainText('Heard, not sent: "Stop."', { timeout: 20_000 })
    expect(aside).toHaveLength(1)
    expect(said.asked).toEqual([])
    expect(captured.cuts).toEqual([])
    expect(await sends(page)).toHaveLength(1)

    // Someone who goes on talking over it: speech is heard in the take, and that take is asked, cut and sent.
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await micGain(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(said.asked).toHaveLength(1)
    expect(said.asked[0]).toBeGreaterThan(0)
    const sent = await sends(page)
    expect(sent).toHaveLength(2)
    expect(JSON.stringify(sent[1])).toContain('Stop.')
    await expect.poll(() => captured.cuts.length).toBe(1)
    expect(captured.cuts[0]!.sendsBefore).toBe(1)
  })

  // 2026-12-27, a walk on the real page: a lone "Stop." over the answer stopped it, and half a second later
  // "Stop." went to the session as a message. The take its sound opened had heard it as speech; the listener
  // beside the mic read the same word, before or after. With the stop word on, such a take is the stop itself.
  test('with the stop word on, a take over the answer that only says stop cuts the answer and is no message; the line where it stopped goes with the next thing they say', async ({ page }) => {
    // (A mic that hears the speaker, in both engines: it has no listener beside it, whose second stream the made-up
    // mic would give the voice to instead. The take is the same one; conversation-machine.test.ts has the held answer.)
    const captured = await setup(page, { serverVoice: true, stopWord: true, hearsSpeaker: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const said = { text: 'Stop.', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)

    // They say it over the answer, loud and long enough to be heard as speech in the take it opens.
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await micGain(page, QUIET)
    await expect.poll(() => said.asked.length, { timeout: 20_000 }).toBe(1)
    // The answer is cut and stays cut, it listens again, and the word went nowhere.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 10_000 })
    await expect.poll(() => captured.cuts.length, { timeout: 10_000 }).toBe(1)
    expect(await sends(page)).toHaveLength(1)
    await expect(page.getByTestId('voice-aside')).toHaveCount(0)
    await expect(page.getByTestId('voice-mic-error')).toHaveCount(0)
    expect(((await page.getByTestId('voice-reading-stopped-said').textContent()) ?? '').length).toBeGreaterThan(0)

    // The next thing they say: the line has done its work, and these words are a message.
    said.text = 'What is on tomorrow?'
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await expect(page.getByTestId('voice-reading-stopped-said')).toHaveCount(0)
    await micGain(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const sent = await sends(page)
    expect(sent).toHaveLength(2)
    expect(JSON.stringify(sent[1])).toContain('What is on tomorrow?')
    expect(captured.cuts).toHaveLength(1)
  })

  // 2026-12-27: where the speech engine refused the clips, the listener beside the mic went off after the third
  // and nothing on screen said so: the microphone was open, "Stop." did nothing, and the bar went on saying "Speaking".
  test('with the stop word on and the speech engine refusing its clips, the keys say of each sound that it was not caught, then that "stop" cannot be heard, and "Speaking" again once the engine answers, with no new sound', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'webkit', 'the stop word is listened for only beside a mic the browser cancels the output from; WebKit is not asked to')
    test.setTimeout(150_000)
    await setup(page, { serverVoice: true, stopWord: true })
    // A voice that sounds (the listener cuts clips only once it knows whether the mic hears what is played, and
    // silence tells it nothing), and long: the engine is tried again ten seconds after its third refusal.
    await page.route('**/api/v1/voice/speak', (route) => route.fulfill({ status: 200, contentType: 'audio/mpeg', body: noiseWav(20_000) }))
    // The route the listener's clips go to, and nothing else of the page: it refuses, as a server with no engine of the person's own.
    const clips = { refuse: true, refused: 0, read: 0 }
    await page.route('**/api/v1/stt/draft', (route) => {
      if (clips.refuse) { clips.refused++; return route.fulfill({ status: 503, json: { error: { code: 'stt_unavailable', message: 'Live words need a voice engine on your own machine' } } }) }
      clips.read++
      return route.fulfill({ json: { text: '', durationMs: 5 } })
    })
    await openVoice(page)
    // Two streams of the made-up microphone: the conversation's, and beside it the listener's own unprocessed one.
    type Mics = { __micGains?: GainNode[] }
    await expect.poll(() => page.evaluate(() => (window as unknown as Mics).__micGains?.length ?? 0), { timeout: 20_000 }).toBe(2)
    /** A sound of `seconds` in one of the two streams, begun `ahead` seconds from now, all timed by the audio clock of that stream. */
    const sound = (stream: number, seconds: number, ahead = 0) => page.evaluate(([at, s, from, loud, quiet]) => {
      const gain = (window as unknown as Mics).__micGains![at]!
      const begins = gain.context.currentTime + from
      gain.gain.cancelScheduledValues(begins)
      gain.gain.setValueAtTime(loud, begins)
      gain.gain.setValueAtTime(quiet, begins + s)
    }, [stream, seconds, ahead, LOUD, QUIET] as const)
    /**
     * A sound as short as a lone word, in the listener's stream only (the conversation's own mic stays quiet, so
     * nothing talks over the answer), and its clip at the route, refused: the `n`th. The next sound is made only
     * once this one's request is there, so no two are ever on their way and a slow machine counts no more of them.
     */
    const refusedSound = async (n: number, ahead = 0) => {
      await sound(1, 0.2, ahead)
      await expect.poll(() => clips.refused, { timeout: 40_000 }).toBe(n)
    }

    // They ask something in the conversation's mic, and the answer is read.
    await sound(0, 0.9)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, LONG_ANSWER)
    const status = page.getByTestId('voice-status')
    await expect(status).toHaveText('Speaking', { timeout: 20_000 })

    // The listener cuts clips once it has looked at about two seconds of what is played. It takes the sound in
    // order, so the first sound is set four seconds ahead in the stream, however fast the machine is; from then
    // on every sound makes one clip. Each refused one is told at once: if it was "stop", nothing came of it.
    await refusedSound(1, 4)
    await expect(status).toHaveText('Did not catch that', { timeout: 10_000 })
    await expect(status).toHaveAttribute('title', 'Tap to interrupt')
    await refusedSound(2)
    await expect(status).toHaveText('Did not catch that')
    // The third: saying "stop" does nothing now, and the keys say so, with what works instead.
    await refusedSound(3)
    await expect(status).toHaveText('Tap to stop', { timeout: 10_000 })
    await expect(status).toHaveAttribute('title', 'Can\'t hear "stop": tap, or say a whole sentence, to interrupt')
    const whole = () => status.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth)
    await expect.poll(whole).toBe(true)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking')
    const shoot = async (name: string, what: string) => {
      const bar = (await page.getByTestId('voice-bar').boundingBox())!
      const file = testInfo.outputPath(name)
      const x = Math.max(0, bar.x - 520)
      await page.screenshot({ path: file, clip: { x, y: Math.max(0, bar.y - 100), width: bar.x + bar.width + 60 - x, height: bar.height + 130 } })
      await testInfo.attach(what, { path: file, contentType: 'image/png' })
    }
    await shoot('cannot-hear-stop.png', 'the voice keys while "stop" cannot be heard')
    // A narrow window. When the row is short of room the status word gives way to the keys and is cut with an
    // ellipsis. These words are as short as "Speaking", which they stand in for, so they are whole at 430 px as
    // that one is ('Can\'t hear "stop"' was cut under 470 px). Under about 420 px every word of the bar is cut,
    // and the key's own title says it.
    const wide = page.viewportSize()!
    await page.setViewportSize({ width: 430, height: 844 })
    await expect(status).toHaveText('Tap to stop')
    await expect.poll(whole).toBe(true)
    await expect(page.getByTestId('voice-orb')).toHaveAttribute('title', /^Tap to stop \u00b7 Can't hear "stop": tap, or say a whole sentence, to interrupt/)
    await shoot('cannot-hear-stop-narrow.png', 'the voice keys while "stop" cannot be heard, in a narrow window')
    await page.setViewportSize(wide)

    // The engine answers again. No sound is made from here on: when the pause is over the listener asks the
    // engine by itself (with the clip it refused last), the engine reads it, and the keys say "Speaking" again.
    clips.refuse = false
    await expect.poll(() => clips.read, { timeout: 60_000 }).toBeGreaterThan(0)
    await expect(status).toHaveText('Speaking', { timeout: 10_000 })
  })

  test('a tap on soft words the voice activity did not call speech keeps them in the box, unsent; a tap on silence pauses', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    const box = column.locator('textarea').first()
    await box.fill('typed before')
    // Soft words: no speech is reported (the bar still says it listens for a pause), but the take holds sound.
    await talkSoftly(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await column.getByTestId('voice-orb').click()
    // Paused, as the tap asked; the words wait after what was typed, and nothing went out.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'paused', { timeout: 20_000 })
    await expect(box).toHaveValue('typed before What is on today?')
    expect(await sends(page)).toHaveLength(0)
    // Talk again, say nothing at all: the tap pauses at once, and the box is as it was.
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'paused')
    await expect(box).toHaveValue('typed before What is on today?')
    expect(await sends(page)).toHaveLength(0)
  })

  test('a server with no voice: the device speaks, and the bar says which voice', async ({ page }) => {
    // The headless browser lists no voice; only one made on the device is spoken with (device-voice.ts).
    await page.addInitScript(() => { speechSynthesis.getVoices = () => [{ name: 'Test', lang: 'en-US', localService: true, default: true, voiceURI: 'test' }]; const U = SpeechSynthesisUtterance.prototype; Object.defineProperty(U, 'voice', { configurable: true, writable: true, value: null }) })
    const captured = await setup(page, { serverVoice: false })
    await openVoice(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-engine', 'device')
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, 'Done.')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    // The device voice never asks the server for audio.
    expect(captured.speaks).toEqual([])
    const spoken = await page.evaluate(() => (window as unknown as { __walnutAudio?: { speech?: number } }).__walnutAudio?.speech ?? 0)
    expect(spoken).toBeGreaterThan(0)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
  })

  test('a take that could not be transcribed says its recording is kept, voice mode keeps listening, and Try again gives its words', async ({ page }) => {
    await setup(page, { serverVoice: true })
    let up = false
    const again: string[] = []
    await page.route('**/api/stt/transcribe**', (route) => route.fulfill({ status: 500, json: { error: 'The speech model is still loading', recordingId: 'rec-kept' } }))
    await page.route('**/api/stt/recordings/*/transcribe', (route) => {
      again.push(new URL(route.request().url()).pathname)
      return up ? route.fulfill({ json: { text: 'What I said first', durationMs: 400, recordingId: 'rec-kept' } }) : route.fulfill({ status: 500, json: { error: 'The speech model is still loading' } })
    })
    const column = await openVoice(page)
    await talkAndPause(page)
    const line = page.getByTestId('voice-aside')
    await expect(line).toContainText('the recording is kept: The speech model is still loading', { timeout: 20_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await line.screenshot({ path: 'test-results/voice-not-transcribed.png' })
    await line.getByRole('button', { name: 'Try again' }).click()
    await expect.poll(() => again.length).toBe(1)
    // Still down: said again, and offered again.
    await expect(line).toContainText('the recording is kept: The speech model is still loading')
    expect(await sends(page)).toHaveLength(0)
    up = true
    await line.getByRole('button', { name: 'Try again' }).click()
    await expect(line).toContainText('Heard, not sent: "What I said first"', { timeout: 10_000 })
    await line.getByRole('button', { name: 'Add to draft' }).click()
    await expect(column.locator('textarea').first()).toHaveValue('What I said first')
    await expect(line).toHaveCount(0)
    expect(await sends(page)).toHaveLength(0)
    expect(again).toEqual(['/api/stt/recordings/rec-kept/transcribe', '/api/stt/recordings/rec-kept/transcribe'])
  })

  test('the bar says Speaking only once the voice sounds', async ({ page }) => {
    await setup(page, { serverVoice: true })
    let go!: () => void
    const ready = new Promise<void>((resolve) => { go = resolve })
    await page.route('**/api/v1/voice/speak', async (route) => { await ready; await route.fallback() })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, 'Two meetings and one review.')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect(page.getByTestId('voice-status')).toHaveText('Working on it')
    go()
    await expect(page.getByTestId('voice-status')).toHaveText('Speaking', { timeout: 10_000 })
  })

  test('a take said while Walnut was away is kept in the browser, and the next page hands it over', async ({ page }) => {
    await setup(page, { serverVoice: true })
    let away = true
    const saved: number[] = []
    await page.route('**/api/stt/transcribe**', (route) => route.abort('connectionrefused'))
    await page.route('**/api/stt/save', (route) => {
      if (away) return route.abort('connectionrefused')
      saved.push(String(route.request().postDataJSON().audio).length)
      return route.fulfill({ json: { recordingId: 'rec-later', debugAudioPath: '' } })
    })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'transcribing')
    const kept = () => page.evaluate(() => new Promise<number>((resolve) => {
      const open = indexedDB.open('walnut-unheard-takes')
      open.onsuccess = () => {
        const db = open.result
        if (!db.objectStoreNames.contains('takes')) { db.close(); resolve(0); return }
        const count = db.transaction('takes').objectStore('takes').count()
        count.onsuccess = () => { db.close(); resolve(count.result) }
      }
      open.onerror = () => resolve(-1)
    }))
    await expect.poll(kept).toBe(1)
    // Still asking (a server that restarts is asked for up to a minute): a reload then loses nothing.
    away = false
    page.on('dialog', (d) => void d.accept())
    await page.reload()
    await expect.poll(() => saved.length, { timeout: 20_000 }).toBe(1)
    expect(saved[0]!).toBeGreaterThan(1000)
    await expect.poll(kept).toBe(0)
  })

  test('an answer with nothing to say aloud goes back to listening; tap with nothing said pauses the mic', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, '```ts\nconst x = 1\n```')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'paused')
    expect(await phase(page)).toBe('paused')
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
  })

  test('an answer marked interrupted is still read; the turn stopped from the bar is not', async ({ page }) => {
    // 2026-11-22, the Mac app: a voice message sent into a busy session came back marked
    // interrupted after a Stop and a retry, and its answer was never read.
    const captured = await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    // Stop from the composer's own stop key (shown once the turn runs): back to listening, and
    // that turn's interrupted result says nothing.
    await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, toolName: 'Bash', toolUseId: 'tu-voice-stop', input: { command: 'ls' }, taskId: '' })
    await column.getByRole('button', { name: 'Stop the running turn' }).click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'Half an answer.', interrupted: true })
    await page.waitForTimeout(800)
    expect(captured.speaks).toEqual([])
    // The answer after the retry, still marked interrupted: read.
    await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'Here is the real answer.', interrupted: true })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(() => captured.speaks.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    expect(captured.speaks[0]).toBe('Here is the real answer.')
  })

  test('the answer is read as it streams: the first sentence before the turn ends, each once; it waits while the turn works', async ({ page }, testInfo) => {
    const captured = await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })

    // The first sentence, split across two increments, is said before the turn ends.
    const delta = (text: string, msgId: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: text, msgId, taskId: '' })
    await delta('Got it, I will check the ', 'msg-voice-a')
    await delta('build now. ', 'msg-voice-a')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(() => captured.speaks[0], { timeout: 20_000 }).toBe('Got it, I will check the build now.')

    // A tool call: the turn still works, so once the voice is done it waits again (the cue), not listening.
    await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, toolName: 'Bash', toolUseId: 'tu-voice-1', input: { command: 'ls' }, msgId: 'msg-voice-a', taskId: '' })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 15_000 })
    await page.waitForTimeout(500)
    expect(await phase(page)).toBe('waiting')
    expect(captured.speaks).toEqual(['Got it, I will check the build now.'])
    // The cue sounds while it waits (one soft note two seconds in). On a mic the browser cancels the output from (Chromium) it is the softer one: at its
    // usual loudness the browser's canceller lost what it had learned, and a voice over the answer after it was heard late.
    const webkit = testInfo.project.name === 'webkit'
    await expect.poll(() => rampPeaks(page), { timeout: 10_000 }).toContain(webkit ? CUE_PEAK : CANCELLED_CUE_PEAK)
    expect(await rampPeaks(page)).not.toContain(webkit ? CANCELLED_CUE_PEAK : CUE_PEAK)

    // The final message streams, then the turn ends with the same text.
    const final = 'The build passed. Two warnings remain.\n\n---\n\n| file | warning |\n|---|---|\n| app.ts | unused |'
    await delta(final, 'msg-voice-b')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await answer(page, final)
    // Each sentence once, never the table, and nothing of Walnut's own after them.
    await expect.poll(() => captured.speaks.length, { timeout: 20_000 }).toBe(3)
    expect(captured.speaks).toEqual(['Got it, I will check the build now.', 'The build passed.', 'Two warnings remain.'])
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    await page.waitForTimeout(500)
    expect(captured.speaks).toHaveLength(3)

    // Replay reads the whole turn again.
    await column.getByTestId('voice-replay').click()
    await expect.poll(() => captured.speaks.length, { timeout: 20_000 }).toBe(6)
    expect(captured.speaks.slice(3)).toEqual(captured.speaks.slice(0, 3))
  })

  // 2026-12-31, real use: reading stopped at about 40 seconds, and Walnut then said "The rest is on screen."
  test('an answer of two minutes is read to its last word, streamed or whole, with nothing of Walnut\'s own after it', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true })
    // Each piece sounds for a moment only: what counts is what is said, not how long this test listens.
    await page.route('**/api/v1/voice/speak', (route) => {
      captured.speaks.push(JSON.parse(route.request().postData() ?? '{}').text)
      return route.fulfill({ status: 200, contentType: 'audio/mpeg', body: silentWav(150) })
    })
    // About 4 seconds each for a voice.
    const lines = (of: string) => Array.from({ length: 30 }, (_, i) => `Part ${i + 1} of the ${of} tells how the old mill was built.`)
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const story = lines('story')
    for (const line of story) await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: `${line} `, msgId: 'msg-voice-long', taskId: '' })
    await answer(page, `${story.join(' ')}\n\n---\n\nNotes.`)
    await expect.poll(() => captured.speaks.join(' '), { timeout: 40_000 }).toBe(story.join(' '))
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    // One that never streamed (the connection was away) is read from its result.
    captured.speaks.length = 0
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const letter = lines('letter')
    await answer(page, letter.join(' '))
    await expect.poll(() => captured.speaks.join(' '), { timeout: 40_000 }).toBe(letter.join(' '))
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
  })

  // 2026-12-28, real use: a first sentence this short was held for its language until the whole tool call was written, 1.2 to 3.0 s.
  test('a short first sentence is said when the session begins a tool call, not once the call is whole', async ({ page }) => {
    await page.route('**/api/v1/me/reply-language', (route) => route.fulfill({ json: { rule: 'Talk to the user in Chinese.', script: 'han', holdLive: 'han', on: true, outward: null } }))
    const captured = await setup(page, { serverVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    // "Let me look at the log first."
    const first = '\u6211\u5148\u53bb\u770b\u4e00\u773c\u65e5\u5fd7\u3002'
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: first, msgId: 'msg-voice-first', taskId: '' })
    await injectEvent(page, 'session:tool-starting', { sessionId: MOCK_SESSION_ID, msgId: 'msg-voice-first', taskId: '' })
    await expect.poll(() => captured.speaks, { timeout: 20_000 }).toEqual([first])
    // The whole call says nothing again.
    await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, toolName: 'Bash', toolUseId: 'tu-voice-first', input: { command: 'ls' }, msgId: 'msg-voice-first', taskId: '' })
    const last = 'Done.'
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: last, msgId: 'msg-voice-last', taskId: '' })
    await answer(page, last)
    await expect.poll(() => captured.speaks, { timeout: 20_000 }).toEqual([first, last])
  })

  // A sentence that was read aloud must be findable in the chat, so the chat does not fold it with the steps.
  test('every sentence read aloud stays in the chat, outside the fold of the steps', async ({ page }, testInfo) => {
    const captured = await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const said = ['I will look at the build log first.', 'The log is clean, now the tests.', 'One test fails, on the lock.']
    for (const [i, words] of said.entries()) {
      const ids = { sessionId: MOCK_SESSION_ID, msgId: `msg-voice-kept-${i}`, taskId: '' }
      await injectEvent(page, 'session:text-delta', { ...ids, delta: words })
      if (i < said.length - 1) {
        const call = { ...ids, toolUseId: `tu-voice-kept-${i}` }
        await injectEvent(page, 'session:tool-starting', ids)
        await injectEvent(page, 'session:tool-use', { ...call, toolName: 'Bash', input: { command: 'ls' } })
        await injectEvent(page, 'session:tool-result', { ...call, result: 'ok' })
      }
    }
    await expect.poll(() => captured.speaks.join(' '), { timeout: 20_000 }).toContain(said[1]!)
    const history = column.locator('.session-history')
    for (const words of said) await expect(history.getByText(words, { exact: true })).toBeVisible()
    await answer(page, said[2]!)
    await expect.poll(() => captured.speaks.join(' '), { timeout: 20_000 }).toContain(said[2]!)
    for (const words of said) await expect(history.getByText(words, { exact: true })).toBeVisible()
    await column.screenshot({ path: testInfo.outputPath('read-aloud-rows.png') })
  })

  test('a tap on the first sentence with nothing said after it: the answer that comes later is still read', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const ids = { sessionId: MOCK_SESSION_ID, msgId: 'msg-voice-tapped', taskId: '' }
    await injectEvent(page, 'session:text-delta', { ...ids, delta: 'I will look at the build log first. It is long, so this takes a moment. ' })
    await injectEvent(page, 'session:tool-starting', ids)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    // Nobody speaks: it waits for the answer again, and reads it.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const heardBefore = captured.speaks.length
    await injectEvent(page, 'session:text-delta', { ...ids, msgId: 'msg-voice-after-tap', delta: 'One test fails, on the lock. ' })
    await answer(page, 'One test fails, on the lock. ')
    await expect.poll(() => captured.speaks.slice(heardBefore), { timeout: 20_000 }).toEqual(['One test fails, on the lock.'])
  })

  test('new words over the first sentence, the turn still running: the session\'s answer to them is read', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const ids = { sessionId: MOCK_SESSION_ID, msgId: 'msg-voice-over', taskId: '' }
    await injectEvent(page, 'session:text-delta', { ...ids, delta: 'I will look at the build log first. It is long, so this takes a moment. ' })
    await injectEvent(page, 'session:tool-starting', ids)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(await sends(page)).toHaveLength(2)
    const heardBefore = captured.speaks.length
    await injectEvent(page, 'session:text-delta', { ...ids, msgId: 'msg-voice-to-them', delta: 'Right, the other log then. ' })
    await expect.poll(() => captured.speaks.slice(heardBefore), { timeout: 20_000 }).toEqual(['Right, the other log then.'])
  })

  // No acknowledgement from a small model (decided 2026-12-28): it came quickly but was incorrect, since only the session has the plan.
  test('the first words said are the session\'s own: until they come the waiting cue plays, and no small model is asked', async ({ page }, testInfo) => {
    await page.clock.install()
    const captured = await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    await trackWaits(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(JSON.stringify((await sends(page))[0])).toContain('"voice-reply":{}')
    await delivered(page)
    testInfo.annotations.push({ type: 'first note of the wait', description: `${await expectOneNote(page)} ms` })
    expect(captured.speaks).toEqual([])
    const first = 'Let me look at your calendar first.'
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: first, msgId: 'msg-voice-own', taskId: '' })
    await injectEvent(page, 'session:tool-starting', { sessionId: MOCK_SESSION_ID, msgId: 'msg-voice-own', taskId: '' })
    await expect.poll(() => captured.speaks, { timeout: 10_000 }).toEqual([first])
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 15_000 })
    const final = 'Two meetings. The first is at ten.'
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: final, msgId: 'msg-voice-own-2', taskId: '' })
    await answer(page, final)
    await expect.poll(() => captured.speaks.join(' '), { timeout: 20_000 }).toBe(`${first} ${final}`)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    // Its first sentence is part of its answer: Replay reads it too.
    captured.speaks.length = 0
    await column.getByTestId('voice-replay').click()
    await expect.poll(() => captured.speaks.join(' '), { timeout: 20_000 }).toBe(`${first} ${final}`)
    expect(captured.acks).toBe(0)
  })

  // The voice_answer_beside experiment (src/core/sessions/voice-aside.ts): what the session says beside its running step.
  test('words said beside a running step are read at once and stand in the chat as the session\'s words; the turn\'s own answer follows', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true, beside: true })
    const words = 'Still on the second part, nothing failed so far.'
    const asked: Array<{ text: string; userUuid: string }> = []
    let answerNow = () => {}
    const ready = new Promise<void>((r) => { answerNow = r })
    await page.route('**/voice/aside', async (route) => { asked.push(route.request().postDataJSON()); await ready; await route.fulfill({ json: { words } }) })
    const column = await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await expect.poll(() => asked.length, { timeout: 10_000 }).toBe(1)
    // Asked for the very message that went out.
    expect(JSON.stringify((await sends(page))[0])).toContain(asked[0]!.userUuid)
    const note = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: SAID_ALOUD_OUTCOME, note: 'said aloud' }, body: words })
    await injectEvent(page, 'session:message-queued', { sessionId: MOCK_SESSION_ID, messageId: 'qm-voice-aside', message: note, source: 'voice-aside', sentBy: 'agent', enqueuedAt: new Date().toISOString() })
    answerNow()
    await expect.poll(() => captured.speaks, { timeout: 10_000 }).toEqual([words])
    await expect(column.getByTestId('said-aloud')).toHaveText(words)
    await expect(column.getByTestId('said-aloud')).toBeVisible()
    await expect(column.locator('.provenance-card')).toHaveCount(0)
    // Nor a mark of where it went, as a message of theirs has.
    await injectEvent(page, 'session:messages-delivered', { sessionId: MOCK_SESSION_ID, count: 1, messageIds: ['qm-voice-aside'] })
    await expect(column.locator('.session-msg-delivered[data-queue-id="qm-voice-aside"]')).toContainText(words)
    await expect(column.locator('[data-queue-id="qm-voice-aside"]')).not.toContainText('Delivered')
    // The step still runs: back to waiting, then its answer is read as any other.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 15_000 })
    // The step ended: the session takes the line, and goes on from its own words.
    await takeLine(page, 'qm-voice-aside')
    await expect(column.getByTestId('said-aloud')).toHaveText(words)
    const final = 'All three parts passed.'
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: final, msgId: 'msg-voice-after', taskId: '' })
    await answer(page, final)
    await expect.poll(() => captured.speaks, { timeout: 20_000 }).toEqual([words, final])
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
  })

  // Words beside the step that come while a sound has the floor are held, not dropped: otherwise nothing answers after the noise.
  test('words beside a running step that come under a noise are read once it gives way; ones they talk past are let go, and the next answer covers that message too', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true, beside: true })
    const asked: Array<{ userUuid: string; unsaid?: string }> = []
    const cuts: Array<{ heard: string; unheard?: string }> = []
    let answerNow = (_words: string) => {}
    await page.route('**/voice/aside', async (route) => {
      asked.push(route.request().postDataJSON())
      const words = await new Promise<string>((r) => { answerNow = r })
      // (A newer message ends the wait for the one before it: that request is gone by then.)
      await route.fulfill({ json: { words } }).catch(() => {})
    })
    await page.route('**/voice/cut', (route) => { cuts.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }) })
    const bar = page.getByTestId('voice-bar')
    await openVoice(page)
    await talkAndPause(page)
    await expect(bar).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await expect.poll(() => asked.length, { timeout: 10_000 }).toBe(1)
    // The session's context is compacted meanwhile: the keys say why nothing moves.
    const compacts = (progress: boolean) => injectEvent(page, 'session:system-event', { sessionId: MOCK_SESSION_ID, variant: 'compact', message: progress ? 'Compacting context...' : 'Context compacted', progress })
    await compacts(true)
    await expect(page.getByTestId('voice-status')).toHaveText('Compacting context')
    await compacts(false)
    await expect(page.getByTestId('voice-status')).toHaveText('Working on it')
    // A noise takes the floor, and the words come under it. (This mic sounds like a voice, so where the browser does not
    // cancel the speaker, as in WebKit, the engine is asked what was said: nothing.)
    const said = { text: '', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    await quietOnceListening(page)
    await micGain(page, LOUD)
    await expect(bar).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    const first = 'Still on the second part, nothing failed so far.'
    answerNow(first)
    await expect.poll(() => captured.speaks, { timeout: 20_000 }).toEqual([first])
    expect(cuts).toEqual([])
    await expect(bar).toHaveAttribute('data-phase', 'waiting', { timeout: 15_000 })
    // They say more; the words for it come while they say the next thing.
    said.text = 'What is on today?'
    await talkAndPause(page)
    await expect.poll(() => asked.length, { timeout: 20_000 }).toBe(2)
    expect(asked[1]!.unsaid).toBeUndefined()
    await expect(bar).toHaveAttribute('data-phase', 'waiting', { timeout: 15_000 })
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 8_000 })
    answerNow('About one more minute.')
    await page.waitForResponse((r) => r.url().includes('/voice/spoken'), { timeout: 5_000 }).catch(() => {})
    await micGain(page, QUIET)
    await expect.poll(() => asked.length, { timeout: 20_000 }).toBe(3)
    expect(asked[2]!.unsaid).toBe(asked[1]!.userUuid)
    // (Not "your last spoken answer": the session may have said something else since.)
    expect(cuts).toEqual([{ heard: '', unheard: 'About one more minute.' }])
    answerNow('One more minute, and then the review.')
    await expect.poll(() => captured.speaks, { timeout: 15_000 }).toEqual([first, 'One more minute, and then the review.'])
  })

  // Speech must open a take at any time, also while the session works (2026-12-21).
  test('talking while the session works is heard: a take opens, and what is said is sent behind the running turn', async ({ page }, testInfo) => {
    const captured = await setup(page, { serverVoice: true })
    await openVoice(page)
    // Voice mode's mic asks a Chromium browser to cancel what it plays; WebKit's is left as dictation's (it stalls the mic there).
    const asked = await page.evaluate(() => (window as unknown as { __micConstraints?: Array<{ echoCancellation?: boolean } | null> }).__micConstraints ?? [])
    expect(asked.at(-1)?.echoCancellation).toBe(testInfo.project.name === 'webkit' ? false : true)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(await sends(page)).toHaveLength(1)
    // No tap: they just talk.
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    // A piece of the running turn that comes now is not read over them.
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: 'Here is the first part. ', msgId: 'msg-voice-w', taskId: '' })
    // The take heard them (a pause before that is a take with no words, which gives way again).
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 5_000 })
    await micGain(page, QUIET)
    await expect.poll(async () => (await sends(page)).length, { timeout: 20_000 }).toBe(2)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    // Nothing was read while they talked, and what they said replaced it. The session learns that before that
    // message: until 2026-12-29 it took its answer for heard, and their first question stayed unanswered.
    expect(captured.speaks).toEqual([])
    expect(captured.cuts).toMatchObject([{ heard: '', unheard: 'Here is the first part.', sendsBefore: 1 }])
  })

  // Review of 2026-12-21: a noise that opened a take while the session worked left the streamed answer unread.
  test('a noise while the session works loses nothing: the answer that streamed into the quiet take is read once it gives way', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true, noVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    // A noise just long enough to pass for the start of words: the mic goes quiet the moment the take opens.
    await quietOnceListening(page)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    // The whole answer streams and its turn ends while that take is open.
    const final = 'Here is the first part. And here is the second.'
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: final, msgId: 'msg-voice-n', taskId: '' })
    await answer(page, final)
    // Nobody spoke: the take gives way after a few seconds, and the answer is read, all of it, once.
    await expect.poll(() => captured.speaks.join(' '), { timeout: 30_000 }).toBe(final)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    expect(captured.speaks.join(' ')).toBe(final)
    expect(await sends(page)).toHaveLength(1)
  })

  test('words over a streaming answer mute the rest of that turn', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: 'This is a long first part of the answer. '.repeat(3), msgId: 'msg-voice-c', taskId: '' })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 5_000 })
    const heardBefore = captured.speaks.length
    // More of the same turn, and its end, while they talk: it waits, and their words then drop it.
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: 'Later words. ', msgId: 'msg-voice-c', taskId: '' })
    await answer(page, 'This is a long first part of the answer. '.repeat(3) + 'Later words. ')
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 5_000 })
    await micGain(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(await sends(page)).toHaveLength(2)
    // The cut, then what waited behind it: told in its place, before the message.
    await expect.poll(() => captured.cuts.length).toBe(2)
    expect(captured.cuts[1]).toMatchObject({ unheard: 'Later words.', sendsBefore: 1 })
    expect(captured.cuts[1]!.heard).toBe(captured.cuts[0]!.heard)
    // Nothing of that turn is read now: the next thing asked of the voice is the new turn's answer.
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: 'A fresh reply now. ', msgId: 'msg-voice-d', taskId: '' })
    await expect.poll(() => captured.speaks.at(-1), { timeout: 20_000 }).toBe('A fresh reply now.')
    expect(captured.speaks.slice(heardBefore)).toEqual(['A fresh reply now.'])
  })

  test('the words said show in the input box while they are heard, and leave it once sent by voice', async ({ page }) => {
    // The input box is the live transcript: words appear in it during the take, not only at its end.
    await setup(page, { serverVoice: true })
    const drafts: number[] = []
    await page.route('**/api/stt/draft', (route) => {
      drafts.push(Date.now())
      // The hearing in the pause (hear-ahead.ts) is of the whole take.
      return route.fulfill({ json: { text: route.request().postDataJSON().final ? 'What is on today?' : 'What is on', durationMs: 300, audioMs: ALL_OF_IT } })
    })
    const column = await openVoice(page)
    const box = column.locator('textarea').first()
    await box.fill('kept draft')
    await micGain(page, LOUD)
    await expect(box).toHaveValue(/kept draft\s*What is on$/, { timeout: 15_000 })
    expect(await phase(page)).toBe('listening')
    await micGain(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    // Sent by voice: the words leave the box, what was typed before stays.
    await expect(box).toHaveValue('kept draft')
    expect(drafts.length).toBeGreaterThan(0)
    expect(JSON.stringify((await sends(page))[0])).toContain('What is on today?')
  })

  test('a take is heard while its pause is waited out: its words go out as the pause ends, and its recording is kept', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const said = { text: 'never asked for', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    const kept: Record<string, unknown>[] = []
    await page.route('**/api/stt/draft', (route) => (route.request().postDataJSON().final
      ? route.fulfill({ json: { text: 'Is the build green?', durationMs: 640, audioMs: ALL_OF_IT } })
      : route.fulfill({ json: { text: '', durationMs: 5 } })))
    await page.route('**/api/stt/save', (route) => { kept.push(route.request().postDataJSON()); return route.fulfill({ json: { recordingId: 'rec-ahead', debugAudioPath: '' } }) })
    await page.clock.install()
    await openVoice(page)
    await holdTime(page)
    await talkUntilHeardAhead(page)
    await pauseOver(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(JSON.stringify(await sends(page))).toContain('Is the build green?')
    expect(await sends(page)).toHaveLength(1)
    expect(said.asked).toEqual([])
    await expect.poll(() => kept.length).toBe(1)
    expect(kept[0]).toMatchObject({ text: 'Is the build green?', surface: 'voice-conversation', durationMs: 640 })
    expect(String(kept[0]!.audio).length).toBeGreaterThan(1000)
  })

  test('what is heard ahead is a whole recording: every sound of the take is in it, as in the recording kept at its end', async ({ page, browserName }) => {
    test.skip(!hasFfmpeg(), 'the clips are decoded with ffmpeg, which this machine has not')
    await setup(page, { serverVoice: true })
    await page.addInitScript(() => {
      const w = window as unknown as { __askedAtMs?: number; __wholeTake?: Promise<string> }
      // How long the take was when it was asked for so far, by the page's clock.
      const { start, requestData } = MediaRecorder.prototype
      let from = 0
      MediaRecorder.prototype.start = function (slice) { start.call(this, slice); from = performance.now() }
      MediaRecorder.prototype.requestData = function () { w.__askedAtMs = performance.now() - from; requestData.call(this) }
      // The take heard at its end is read here: Playwright does not see a Blob body in WebKit.
      const send = window.fetch
      window.fetch = (input, init) => {
        const body = init?.body
        if (String(input).includes('/api/stt/transcribe') && body instanceof Blob) {
          w.__wholeTake = new Promise((resolve) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
            reader.readAsDataURL(body)
          })
        }
        return send(input, init)
      }
    })
    const said = { text: 'Heard whole at the end', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    // The last one asked for: a sound after an earlier one drops its words.
    let heard: { format: string; sound: ReturnType<typeof loudMs> } | undefined
    let finals = 0
    let saved: { audio: string; format: string } | undefined
    await page.route('**/api/stt/draft', (route) => {
      const body = route.request().postDataJSON()
      if (!body.final) return route.fulfill({ json: { text: '', durationMs: 300 } })
      finals++
      // Its own length, as the server answers: the page decides whether to use its words, as in real use.
      heard = { format: body.format, sound: loudMs(body) }
      return route.fulfill({ json: { text: 'All of it', durationMs: 300, audioMs: Math.round(heard.sound.total) } })
    })
    await page.route('**/api/stt/save', (route) => { saved ??= route.request().postDataJSON(); return route.fulfill({ json: { recordingId: 'rec-ahead', debugAudioPath: '' } }) })
    await openVoice(page)
    // Two words with a gap too short for a pause: the first is in an earlier part of the recording, the last just before the cut.
    await wordAndGap(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    const sent = await sends(page)
    expect(sent).toHaveLength(1)
    expect(finals, 'the take was asked for before its end').toBeGreaterThan(0)
    const used = JSON.stringify(sent).includes('All of it')
    if (used) await expect.poll(() => !!saved).toBe(true)
    const { format, sound: ahead } = heard!
    const askedAtMs = await page.evaluate(() => (window as unknown as { __askedAtMs: number }).__askedAtMs)
    // Decoded the way the server does it: a recording cut while it goes on has no ending of its own.
    const kept = loudMs(used ? saved! : { audio: await page.evaluate(() => (window as unknown as { __wholeTake?: Promise<string> }).__wholeTake ?? ''), format })
    const measured = `${browserName}, early words ${used ? 'used' : 'refused'}: ahead ${JSON.stringify(ahead)} of a take of ${Math.round(askedAtMs)} ms, kept ${JSON.stringify(kept)}, ${finals} final request(s)`
    // Which way it went is worth knowing when it passes, too.
    console.log(`[heard ahead] ${measured}`)
    expect(kept.words, measured).toBeGreaterThanOrEqual(2)
    // Never longer; as long when the last request came just before the pause was over, on a machine too loaded to record more.
    expect(ahead.total, measured).toBeLessThanOrEqual(kept.total)
    if (used) expect(said.asked, measured).toEqual([])
    else {
      // Refused by the page's own rule: the whole take is heard at its end, and nothing of the early words is sent.
      expect(holdsWholeTake({ ms: askedAtMs }, Math.round(ahead.total)), measured).toBe(false)
      expect(JSON.stringify(sent), measured).toContain('Heard whole at the end')
      expect(said.asked, measured).toHaveLength(1)
      expect(saved, measured).toBeUndefined()
    }
    // WebKit may leave out the end (8 of 18 clips lacked a sound on a CI Mac, 2026-12-24), which is fine once refused.
    // Chromium hands over every sound, so there it is judged either way: a recorder that began late (0.9 s on a
    // loaded machine) makes the page refuse a clip that lacks nothing, as both recordings lack that alike.
    if (!used && browserName !== 'chromium') return
    expect(ahead.words, measured).toBe(kept.words)
    expect(Math.abs(ahead.loud - kept.loud), measured).toBeLessThanOrEqual(40)
    expect(Math.abs(ahead.lastLoud - kept.lastLoud), measured).toBeLessThanOrEqual(40)
    // It ends in the quiet.
    expect(ahead.total - ahead.lastLoud, measured).toBeGreaterThan(200)
  })

  test('a recorder that will not hand over the take so far: the whole take is heard at its end, as before', async ({ page }) => {
    await setup(page, { serverVoice: true })
    await page.addInitScript(() => {
      MediaRecorder.prototype.requestData = () => { throw new DOMException('not now', 'InvalidStateError') }
      // The take's size is read here: Playwright does not see a Blob body in WebKit.
      const w = window as unknown as { __takeSizes: number[] }
      w.__takeSizes = []
      const send = window.fetch
      window.fetch = (input, init) => {
        if (String(input).includes('/api/stt/transcribe') && init?.body instanceof Blob) w.__takeSizes.push(init.body.size)
        return send(input, init)
      }
    })
    const said = { text: 'Heard whole at the end', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    const finals: unknown[] = []
    await page.route('**/api/stt/draft', (route) => { if (route.request().postDataJSON().final) finals.push(1); return route.fulfill({ json: { text: '', durationMs: 5 } }) })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(JSON.stringify(await sends(page))).toContain('Heard whole at the end')
    expect(finals).toEqual([])
    expect(said.asked).toHaveLength(1)
    const sizes = await page.evaluate(() => (window as unknown as { __takeSizes: number[] }).__takeSizes)
    expect(sizes).toHaveLength(1)
    expect(sizes[0]!).toBeGreaterThan(1000)
  })

  test('a recorder that hands over less than was said: the whole take is heard at its end, as before', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const said = { text: 'Heard whole at the end', asked: [] as number[] }
    await takesTranscribeTo(page, said)
    const finals: unknown[] = []
    await page.route('**/api/stt/draft', (route) => { const { final } = route.request().postDataJSON(); if (final) finals.push(1); return route.fulfill({ json: { text: final ? 'Heard' : '', durationMs: 5, audioMs: 200 } }) })
    await page.clock.install()
    await openVoice(page)
    await holdTime(page)
    await talkUntilHeardAhead(page)
    await pauseOver(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(JSON.stringify(await sends(page))).toContain('Heard whole at the end')
    expect(finals).toHaveLength(1)
    expect(said.asked).toHaveLength(1)
  })

  test('someone who pauses and talks on is not cut in on: one message, with all of it', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const finals: number[] = []
    await page.route('**/api/stt/draft', (route) => {
      const body = route.request().postDataJSON()
      if (!body.final) return route.fulfill({ json: { text: '', durationMs: 5 } })
      finals.push(String(body.audio).length)
      return route.fulfill({ json: { text: finals.length === 1 ? 'Is the build' : 'Is the build green now?', durationMs: 300, audioMs: ALL_OF_IT } })
    })
    await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-ahead', debugAudioPath: '' } }))
    await page.clock.install()
    await openVoice(page)
    await holdTime(page)
    // They stop until the pause was heard ahead, not long enough for it to end the take, and go on.
    await talkUntilHeardAhead(page)
    expect(finals).toHaveLength(1)
    await talkUntilHeardAhead(page)
    await pauseOver(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    expect(finals).toHaveLength(2)
    expect(finals[1]!).toBeGreaterThan(finals[0]!)
    const sent = await sends(page)
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('Is the build green now?')
  })

  test('the local voice\'s streamed PCM (audio/L16) is played, each piece to its end, then it listens again', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true, pcm: true })
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, 'Two meetings today. The first is at ten.')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(() => captured.speaks.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
    expect(captured.streamAsked.every(Boolean)).toBe(true)
    // Two pieces of 1.5 s each, played through Web Audio: still speaking after the first one's length.
    await page.waitForTimeout(1_000)
    expect(await phase(page)).toBe('speaking')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 })
    // The server voice stayed: a stream is not a failure.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-engine', 'elevenlabs')
  })

  test('a refused microphone says why and keeps the composer', async ({ page }) => {
    await setup(page, { serverVoice: true, refuseMic: true })
    await open(page)
    await waitForWs(page)
    const column = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
    await column.getByTestId('voice-talk-entry').click()
    await expect(column.getByTestId('voice-mic-error')).toContainText('may not use the microphone')
    await expect(page.getByTestId('voice-bar')).toHaveCount(0)
    await expect(column.getByTestId('voice-talk-entry')).toBeVisible()
  })
}
