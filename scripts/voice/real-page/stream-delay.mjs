// After a run with --dump-streams: for each take, the delay the played sound really had in the unprocessed
// microphone, second by second, beside the delay the stop word's listener worked on (its `lagMs`).
// It reads <out>/results.jsonl and <out>/streams, plays nothing and opens no device.
//   usage: bun stream-delay.mjs <work>/out/<name>      prints one block per take, writes <out>/stream-delay.json
// The real delay of a second: where the microphone follows the played sound best, looked for from 0 to
// 600 ms sample by sample, in both streams brought down to 16 kHz exactly as the listener brings them
// down (so a delay here and its `lagMs` count the same samples), and pre-emphasised to sharpen the place.
// The listener's filter starts 2 ms before the delay it found and spans 32 ms: a real delay from 2 ms
// under its `lagMs` to 30 ms over it is one it can take out, any other is not.
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2]
if (!OUT || !fs.existsSync(path.join(OUT, 'results.jsonl'))) { console.error('usage: bun stream-delay.mjs <work>/out/<name> (a run made with --dump-streams)'); process.exit(2) }
const RATE = 16000
const MAX_LAG = RATE * 0.6
/** The filter's reach around the delay it reports, in ms (echo-delay.ts: LAG_GUARD 32 samples; echo-subtract.ts: 512 taps). */
const UNDER_MS = 2.5
const OVER_MS = 30.5
/** A real delay that moved by more than this from one second to another has changed (the search steps by 1/16 ms). */
const MOVED_MS = 1

/**
 * A file of 32-bit float samples (stop-probe.mjs) at 16 kHz, pre-emphasised; `raw` is it before that.
 * Brought down as stop-word.ts's Downsampler does: each sample the mean of the input over its span,
 * a span that may end inside an input sample (44.1 kHz has 2.76 to one).
 */
function load(file, rate) {
  const b = fs.readFileSync(file)
  const all = new Float32Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + 44 + ((b.length - 44) >> 2 << 2)))
  const span = Math.max(1, rate / RATE)
  const out = new Float64Array(Math.floor(all.length / span) + 1)
  let sum = 0, filled = 0, n = 0
  for (let i = 0; i < all.length; i++) {
    const room = span - filled
    if (room > 1) { sum += all[i]; filled += 1 } else { out[n++] = (sum + all[i] * room) / span; sum = all[i] * (1 - room); filled = 1 - room }
  }
  const raw = out.subarray(0, n)
  const x = new Float64Array(raw.length)
  for (let i = 1; i < raw.length; i++) x[i] = raw[i] - 0.95 * raw[i - 1]
  return { raw, x, span }
}

/** Where `mic` follows `played[from, from + n)` best: the delay in samples, how much of the mic follows there (0..1), and the best place 3 ms or more away. */
function follow(played, mic, from, n) {
  const most = Math.min(MAX_LAG, mic.length - from - n - 1)
  if (most < 1) return null
  let pe = 0, me = 0
  for (let i = 0; i < n; i++) { pe += played[from + i] ** 2; me += mic[from + i] ** 2 }
  const at = new Float64Array(most + 1)
  for (let lag = 0; lag <= most; lag++) {
    let c = 0
    for (let i = 0, k = from + lag; i < n; i++, k++) c += played[from + i] * mic[k]
    at[lag] = pe > 0 && me > 0 ? c / Math.sqrt(pe * me) : 0
    me += mic[from + lag + n] ** 2 - mic[from + lag] ** 2
  }
  let best = 0
  for (let lag = 1; lag <= most; lag++) if (at[lag] > at[best]) best = lag
  let next = -1
  for (let lag = 0; lag <= most; lag++) if (Math.abs(lag - best) >= 48 && (next < 0 || at[lag] > at[next])) next = lag
  return { lag: best, follows: at[best], nextLag: next, nextFollows: next < 0 ? 0 : at[next] }
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
const round = (x, d = 1) => (x === null || x === undefined ? null : Math.round(x * 10 ** d) / 10 ** d)

const takes = []
for (const line of fs.readFileSync(path.join(OUT, 'results.jsonl'), 'utf8').split('\n').filter(Boolean)) {
  const r = JSON.parse(line)
  const stem = path.join(OUT, 'streams', `${r.scenario}-${r.set}-${r.rep}`)
  if (!r.streams?.chunks || !fs.existsSync(`${stem}-chunks.json`)) continue
  const { rate, chunks } = JSON.parse(fs.readFileSync(`${stem}-chunks.json`, 'utf8'))
  const played = load(`${stem}-played.wav`, rate)
  const mic = load(`${stem}-mic.wav`, rate)
  /** When a sample of the 16 kHz stream was at the tap, in ms of the take: from the arrival of the chunk that holds it. */
  const starts = []
  let frames = 0
  for (const c of chunks) { starts.push(frames); frames += c[1] }
  const timeOf = (i) => { const f = i * played.span; let k = Math.min(chunks.length - 1, Math.floor(f / chunks[0][1])); while (k > 0 && starts[k] > f) k--; return chunks[k][0] - (starts[k] + chunks[k][1] - f) / rate * 1000 }
  // Second by second, where something was played.
  const seconds = []
  for (let from = 0; from + RATE <= played.x.length; from += RATE) {
    let e = 0
    for (let i = 0; i < RATE; i++) e += played.raw[from + i] ** 2
    if (Math.sqrt(e / RATE) < 0.005) continue
    const f = follow(played.x, mic.x, from, RATE)
    if (f) seconds.push({ atMs: Math.round(timeOf(from)), delayMs: round(f.lag / RATE * 1000, 2), follows: round(f.follows, 2), nextMs: round(f.nextLag / RATE * 1000, 1), nextFollows: round(f.nextFollows, 2) })
  }
  // Only seconds in which the mic clearly follows the played sound say what the delay was.
  const sure = seconds.filter((s) => s.follows >= 0.5)
  const delays = sure.map((s) => s.delayMs)
  const real = delays.length ? { median: median(delays), least: Math.min(...delays), most: Math.max(...delays) } : null
  const realAt = (ms) => sure.reduce((best, s) => (best === null || Math.abs(s.atMs - ms) < Math.abs(best.atMs - ms) ? s : best), null)
  const lags = (r.listenerClips ?? []).map((c) => { const s = realAt(c.at); const off = s && c.lagMs !== null ? round(s.delayMs - c.lagMs, 1) : null; return { atMs: c.at, lagMs: c.lagMs, realMs: s?.delayMs ?? null, realMinusLagMs: off, inReach: off === null ? null : off >= -UNDER_MS && off <= OVER_MS } })
  const heard = r.lastEvent === 'stop-word' || r.stopInHold === true
  // What counts for the word: from the answer's start to a second after the word began (to the end with no word).
  const wordAt = r.voiceMic?.personAt ?? null
  const upTo = wordAt === null ? Infinity : wordAt + 1000
  const before = sure.filter((x) => x.atMs >= (r.answerAtMs ?? 0) - 500 && x.atMs <= upTo)
  // A move lies between the start of the last second with the old delay and the end of the first with the new one:
  // `fallsThenMs` is how far the audio fell behind the clock in that time (the audio thread missed its turn).
  const fallsIn = (from, to) => round((r.streams.falls ?? []).filter((f) => f.atMs >= from && f.atMs <= to).reduce((a, f) => a + f.ms, 0))
  const movesOf = (list) => list.flatMap((x, k) => (k > 0 && Math.abs(x.delayMs - list[k - 1].delayMs) > MOVED_MS ? [{ atMs: x.atMs, fromMs: list[k - 1].delayMs, toMs: x.delayMs, fallsThenMs: fallsIn(list[k - 1].atMs, x.atMs + 1000) }] : []))
  const moves = movesOf(before)
  const allMoves = movesOf(sure)
  const known = lags.filter((l) => l.lagMs !== null && l.realMs !== null)
  // The delay the listener worked on when the word came: of the clip nearest to it.
  const lagAtWord = known.length ? known.reduce((best, l) => (Math.abs(l.atMs - (wordAt ?? l.atMs)) < Math.abs(best.atMs - (wordAt ?? best.atMs)) ? l : best)) : null
  const realAtWord = before.at(-1) ?? null
  const reach = (realMs, lagMs) => realMs - lagMs >= -UNDER_MS && realMs - lagMs <= OVER_MS
  const lastMove = moves.at(-1) ?? null
  let verdict
  if (!real || !realAtWord) verdict = 'the real delay could not be read (the microphone followed the played sound in no second)'
  else if (!lagAtWord) verdict = (r.listenerClips ?? []).some((c) => c.lagMs === null) ? 'the listener had found no delay (lagMs null)' : 'the listener cut no clip, so the delay it worked on is not known'
  else if (!reach(realAtWord.delayMs, lagAtWord.lagMs)) {
    if (!before.some((x) => reach(x.delayMs, lagAtWord.lagMs))) verdict = `the listener read a wrong delay: ${lagAtWord.lagMs} ms, and the real one was ${realAtWord.delayMs} ms and never within its filter's reach`
    else if (moves.length) verdict = `the real delay changed and left the filter's reach: ${lastMove.fromMs} to ${lastMove.toMs} ms, ${wordAt === null ? '' : `${round((wordAt - lastMove.atMs) / 1000)} s before the word, `}while the listener stayed on ${lagAtWord.lagMs} ms`
    else verdict = `the listener lost the right delay: it moved to ${lagAtWord.lagMs} ms while the real one stayed at ${realAtWord.delayMs} ms`
  } else if (moves.length) verdict = `the real delay changed ${moves.length} time(s) before the word (last: ${lastMove.fromMs} to ${lastMove.toMs} ms${wordAt === null ? '' : `, ${round((wordAt - lastMove.atMs) / 1000)} s before it`}), inside the reach of the listener's ${lagAtWord.lagMs} ms: its filter had to learn the echo's place again`
  else verdict = `the listener had the right delay (${lagAtWord.lagMs} ms, real ${realAtWord.delayMs} ms) and it held still: ${heard ? 'heard' : 'this miss has another cause'}`
  const device = Array.isArray(r.contexts) ? r.contexts.filter((c) => c.onDevice) : []
  const take = { take: `${r.scenario} ${r.set} #${r.rep}`, outcome: r.outcome, lastEvent: r.lastEvent ?? null, heard, load: r.load ?? null, loadAfter: r.loadAfter ?? null, answerAtMs: r.answerAtMs ?? null, wordAtMs: wordAt,
    real, realAtWordMs: realAtWord?.delayMs ?? null, lagAtWordMs: lagAtWord?.lagMs ?? null, movesBeforeWord: moves, moves: allMoves, lags, verdict, streams: { rate: r.streams.rate, unevenChunks: r.streams.unevenChunks, chunkFrames: r.streams.chunkFrames, lostMs: r.streams.lostMs, falls: r.streams.falls, spanMs: r.streams.spanMs, audioMs: r.streams.audioMs, listeners: r.streams.listeners },
    contexts: r.contexts ?? null, clipsCut: (r.listenerClips ?? []).length, clipsRead: (r.stopClips ?? []).map((c) => c.text), seconds }
  takes.push(take)
  const lagLine = []
  for (const l of lags) if (!lagLine.length || lagLine.at(-1).lagMs !== l.lagMs) lagLine.push(l)
  console.log(`== ${take.take}: ${heard ? 'HEARD' : 'missed'} (${take.lastEvent}); load ${JSON.stringify(take.load)} -> ${JSON.stringify(take.loadAfter)}`)
  console.log(`   real delay, ms: ${real ? `median ${real.median}, ${real.least} to ${real.most} over ${sure.length} of ${seconds.length} s` : 'none'}; by second from the answer's start: ${sure.map((s) => `${Math.round((s.atMs - (r.answerAtMs ?? 0)) / 1000)}s ${s.delayMs}`).join(', ')}`)
  console.log(`   listener's lagMs: ${lagLine.map((l) => `${l.lagMs} from ${Math.round((l.atMs - (r.answerAtMs ?? 0)) / 100) / 10}s (real minus lag ${l.realMinusLagMs}, ${l.inReach ? 'in reach' : 'OUT of reach'})`).join('; ') || 'no clip'}; clips cut ${take.clipsCut}`)
  console.log(`   at the word: real ${realAtWord?.delayMs ?? null} ms, listener ${lagAtWord?.lagMs ?? null} ms; real delay moved before it: ${moves.map((m) => `${m.fromMs} to ${m.toMs} at ${Math.round((m.atMs - (r.answerAtMs ?? 0)) / 100) / 10}s`).join(', ') || 'never'}; in the whole take ${allMoves.length} time(s), ${allMoves.filter((m) => m.fallsThenMs > 0).length} of them where the audio fell behind the clock`)
  console.log(`   ${rate} Hz, chunks: ${r.streams.chunks} of ${JSON.stringify(r.streams.chunkFrames)} frames, uneven ${r.streams.unevenChunks}; audio fell behind the clock by ${r.streams.lostMs} ms${r.streams.falls?.length ? `, falls ${JSON.stringify(r.streams.falls)}` : ''}; contexts on a device: ${JSON.stringify(device)}`)
  console.log(`   ${verdict}`)
}
fs.writeFileSync(path.join(OUT, 'stream-delay.json'), `${JSON.stringify(takes, null, 1)}\n`)
const every = takes.flatMap((t) => t.moves)
console.log(`${every.length} move(s) of the real delay in all takes, ${every.filter((m) => m.fallsThenMs > 0).length} where the audio fell behind the clock in the same seconds`)
console.log(`${takes.length} take(s); ${takes.filter((t) => t.heard).length} heard; written to ${path.join(OUT, 'stream-delay.json')}`)
