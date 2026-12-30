// What the harness reads of the stop word's listener from outside the app, with nothing added to the app:
// the clips its worker cuts with the delay it works on, how loud the answer is in the unprocessed
// microphone against what the page plays, the two streams the listener works on (--dump-streams), and
// what the browser says of the page's sound contexts.
import fs from 'node:fs'
import path from 'node:path'
import { lostBetween } from './audio-clock.mjs'

/** `--dump-streams`: set in the page before `listenerScript`, which then keeps both streams. */
export const dumpSwitchScript = 'window.__dumpStreams = true'

/**
 * Runs in the page before its own scripts: notes each clip a worker hands over, with the delay (speaker
 * to microphone, ms) it was cut on and how far the worker says the audio had fallen behind the clock
 * (`behindMs`), and each fall the worker tells with no clip. That only listens to what the worker tells
 * the page anyway.
 * With `--dump-streams`, and only then, it also keeps the unprocessed microphone and the played sound
 * exactly as the audio thread hands them to the worker. The app gives the worker a line straight from
 * the audio thread, which the page cannot read; so the worker gets a line from the page instead, and the
 * page passes every chunk on, the same samples in the same order, after keeping a copy with the time it
 * arrived (`window.__listenerLines`). That puts the page's own thread in the listener's way, which the
 * app never does: a take made so is a look inside, and is never counted.
 */
export const listenerScript = `(() => {
  const Orig = window.Worker
  window.__listenerClips = []
  window.__listenerFalls = []
  window.__listenerLines = []
  window.Worker = class extends Orig {
    constructor(...a) { super(...a); this.addEventListener('message', (e) => { const d = e.data; const t = Math.round(performance.timeOrigin + performance.now()); if (d && d.clip && 'lagMs' in d) window.__listenerClips.push({ t, lagMs: d.lagMs, ms: Math.round(d.clip.length / 16), behindMs: d.behindMs ?? null }); else if (d && typeof d.behindMs === 'number') window.__listenerFalls.push({ t, behindMs: d.behindMs }) }) }
    postMessage(msg, transfer) {
      if (!window.__dumpStreams || !msg || typeof msg.rate !== 'number' || !(msg.port instanceof MessagePort)) return super.postMessage(msg, transfer)
      const on = new MessageChannel(), line = { rate: msg.rate, at: [], chunks: [], marks: [], frames: 0 }
      window.__listenerLines.push(line)
      msg.port.onmessage = (e) => {
        const c = e.data, both = !!(c && c.mic && c.played)
        if (both) { line.at.push([performance.timeOrigin + performance.now(), c.mic.length, c.played.length]); line.chunks.push({ mic: c.mic.slice(), played: c.played.slice() }); line.frames += c.mic.length }
        // The page's word that an answer begins (so many frames after the last chunk): kept as the frame it names, for a replay.
        else if (c && typeof c.answerIn === 'number') line.marks.push(line.frames + c.answerIn)
        on.port1.postMessage(c, both ? [c.mic.buffer, c.played.buffer] : [])
      }
      return super.postMessage({ ...msg, port: on.port2 }, [on.port2])
    }
  }
})()`

/**
 * `--dump-streams`: when each chunk reached the listener of the page's conversation (`ev` evaluates
 * there): `at` rows are [time, frames of the microphone, frames of the played sound]. A conversation
 * opens the listener once; where it opened more often, the longest line is the take's (`index`).
 */
export async function tapChunks(ev) {
  const lines = (await ev('(window.__listenerLines ?? []).map((d) => ({ rate: d.rate, at: d.at, marks: d.marks ?? [] }))')) ?? []
  const index = lines.reduce((best, d, k) => (d.at.length > (lines[best]?.at.length ?? -1) ? k : best), -1)
  return { listeners: lines.length, index, rate: lines[index]?.rate ?? null, at: lines[index]?.at ?? [], marks: lines[index]?.marks ?? [] }
}

/**
 * How far the listener's chunks fell behind the clock for good between two times (`lostBetween`): each
 * chunk holds a fixed length of sound, so its arrival is a clock of the audio thread. A fall of a render
 * block or more is listed.
 */
export function audioLost(tap, from, to) {
  const { rate, at } = tap ?? {}
  if (!rate || !at?.length) return null
  let frames = -at[0][1]
  return lostBetween(at.map((c) => { frames += c[1]; return [c[0], frames / rate * 1000] }), from, to, { margin: 5, step: 128 / rate * 1000 })
}

/** One channel of 32-bit float samples as a WAV file: 44 bytes of header, then the samples as they were. */
function floatWav(samples, rate) {
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + samples.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16)
  head.writeUInt16LE(3, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 4, 28)
  head.writeUInt16LE(4, 32); head.writeUInt16LE(32, 34); head.write('data', 36); head.writeUInt32LE(samples.length, 40)
  return Buffer.concat([head, samples])
}

/**
 * Writes what `--dump-streams` kept in the page (`ev` evaluates there): `<stem>-mic.wav` and
 * `<stem>-played.wav` (the context's rate, 32-bit float, sample for sample in step) and
 * `<stem>-chunks.json` (each chunk's arrival in ms from `t0`, and its frames of each stream).
 * Answers what the chunks say of the audio thread: `unevenChunks` (the two streams of one chunk differ
 * in length), and `lostMs`: how far the audio fell behind the clock for good over the whole take
 * (`audioLost`), with each fall of a block or more.
 */
export async function saveStreams(ev, stem, t0) {
  const tap = await tapChunks(ev)
  const { rate, at: chunks, index: i } = tap
  if (i < 0 || !chunks.length) return { listeners: tap.listeners, chunks: 0 }
  fs.mkdirSync(path.dirname(stem), { recursive: true })
  for (const which of ['mic', 'played']) {
    const parts = []
    // Never past the chunks counted above: the page goes on keeping new ones while these are fetched.
    for (let from = 0; from < chunks.length; from += 64) {
      const b64 = await ev(`(() => { const cs = window.__listenerLines[${i}].chunks.slice(${from}, ${Math.min(from + 64, chunks.length)}); const all = new Float32Array(cs.reduce((a, c) => a + c.${which}.length, 0)); let at = 0; for (const c of cs) { all.set(c.${which}, at); at += c.${which}.length } const b = new Uint8Array(all.buffer); let s = ''; for (let k = 0; k < b.length; k += 0x8000) s += String.fromCharCode.apply(null, b.subarray(k, k + 0x8000)); return btoa(s) })()`)
      if (typeof b64 !== 'string') return { listeners: tap.listeners, chunks: chunks.length, error: `the ${which} stream could not be fetched from the page` }
      parts.push(Buffer.from(b64, 'base64'))
    }
    fs.writeFileSync(`${stem}-${which}.wav`, floatWav(Buffer.concat(parts), rate))
  }
  // `answers`: the frames at which the page said an answer begins (stop-word.worklet.ts), for a replay to say the same.
  fs.writeFileSync(`${stem}-chunks.json`, JSON.stringify({ rate, t0, answers: tap.marks, chunks: chunks.map((c) => [Math.round((c[0] - t0) * 10) / 10, c[1], c[2]]) }))
  const frames = chunks.reduce((a, c) => a + c[1], 0)
  // Up to the last chunk that can be judged (audioLost leaves the last five out).
  const lost = audioLost(tap, chunks[0][0], chunks.at(-6)?.[0] ?? chunks[0][0])
  return { listeners: tap.listeners, rate, chunks: chunks.length, frames, chunkFrames: [...new Set(chunks.map((c) => c[1]))], unevenChunks: chunks.filter((c) => c[1] !== c[2]).length,
    spanMs: Math.round(chunks.at(-1)[0] - chunks[0][0]), audioMs: Math.round((frames - chunks[0][1]) / rate * 1000), lostMs: lost?.ms ?? null,
    falls: (lost?.falls ?? []).map((f) => ({ atMs: Math.round(f.at - t0), ms: f.ms })), files: `${stem}-{mic,played}.wav` }
}

/**
 * What the browser says of the page's sound contexts, read once at a take's end: the ones on the list
 * audio-clock.mjs's script keeps in the page (so the harness's own microphone meters are not among them).
 */
export async function soundContexts(page) {
  try {
    const ms = 'const ms = (x) => (typeof x === "number" ? Math.round(x * 10000) / 10 : null)'
    const got = await page.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { ${ms}; return (window.__clock?.contexts ?? []).map((c) => ({ state: c.state, rate: c.sampleRate, onDevice: typeof c.sinkId === 'string' && c.sinkId !== '', baseLatencyMs: ms(c.baseLatency), outputLatencyMs: ms(c.outputLatency) })) })()` })
    return got.result?.value ?? { error: String(got.exceptionDetails?.exception?.description ?? got.exceptionDetails?.text ?? 'no value').slice(0, 200) }
  } catch (e) { return { error: String(e).slice(0, 200) } }
}

/**
 * The loop's gain as the page sees it: the answer's level in the second, unprocessed microphone over
 * seconds 1 to 6 of the answer, against the level of the files played in those seconds.
 * `series`: rows [time, rms of 21 ms, which microphone]; `pieces`: the answer's files in the order played ({ ms, wav: 48 kHz mono 16 bit }).
 */
export function loopGain(series, answerAt, pieces) {
  const rows = series.filter((r) => r[2] === 1 && r[0] >= answerAt + 1000 && r[0] < answerAt + 6000).map((r) => r[1])
  if (!rows.length) return null
  const micRms = Math.sqrt(rows.reduce((a, x) => a + x * x, 0) / rows.length)
  let at = 0, sum = 0, n = 0
  for (const piece of pieces) {
    for (let i = Math.max(0, 1000 - at) * 48; i < Math.min(piece.ms, 6000 - at) * 48 && 46 + i * 2 <= piece.wav.length; i++) { const x = piece.wav.readInt16LE(44 + i * 2) / 32768; sum += x * x; n++ }
    at += piece.ms
  }
  const playedRms = n ? Math.sqrt(sum / n) : null
  const round = (x) => Math.round(x * 10000) / 10000
  return { micRms: round(micRms), playedRms: playedRms === null ? null : round(playedRms), gain: playedRms ? Math.round(micRms / playedRms * 100) / 100 : null }
}
