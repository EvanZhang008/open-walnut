// The delayed path of the Linux loop (linux-loop.sh start <folder> <ms> creep=<ms per s>[:<span ms>]) when its
// delay is to move at a speed that is set: what the page plays comes in on stdin (mono float32 at 48 kHz, from
// `parec`), goes out on stdout (to `pacat`) one sample for each sample that came, and is read between the samples
// at a delay that grows by <ms per s> each second until it is <span ms> longer, then shrinks back as fast, and so on.
// A speaker and a microphone on two clocks do that (0.1 ms a second is a hundred parts in a million); PulseAudio's
// own loopback moves its delay too, but at a speed nobody sets.
// usage: parec ... | bun linux-loop-creep.mjs <base ms> <ms per s> <span ms> | pacat ...      (its log: stderr)
const RATE = 48000
const [BASE_MS, SPEED, SPAN_MS] = process.argv.slice(2).map(Number)
if (!(BASE_MS >= 0) || !(SPEED > 0) || !(SPAN_MS > 0)) { console.error('usage: linux-loop-creep.mjs <base ms> <ms per s> <span ms>'); process.exit(2) }
const HALF = 8
const PLACES = 256
// A windowed sinc, one row for each place between two samples.
const SINC = new Float32Array((PLACES + 1) * HALF * 2)
for (let p = 0; p <= PLACES; p++) {
  let sum = 0
  for (let j = 0; j < HALF * 2; j++) {
    const u = j - HALF + 1 - p / PLACES
    const c = (u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)) * (0.5 + 0.5 * Math.cos(Math.PI * u / HALF))
    SINC[p * HALF * 2 + j] = c
    sum += c
  }
  for (let j = 0; j < HALF * 2; j++) SINC[p * HALF * 2 + j] /= sum
}
const SIZE = 1 << 18
const ring = new Float32Array(SIZE)
const base = BASE_MS / 1000 * RATE
const span = SPAN_MS / 1000 * RATE
const step = SPEED / 1000
let written = 0
let delay = base
let up = true
let rest = Buffer.alloc(0)
let lastChunkAt = null
let worstGapMs = 0
let lastTold = 0
process.stdin.on('data', (chunk) => {
  const now = performance.now()
  if (lastChunkAt !== null) worstGapMs = Math.max(worstGapMs, now - lastChunkAt)
  lastChunkAt = now
  const bytes = rest.length ? Buffer.concat([rest, chunk]) : chunk
  const count = bytes.length >> 2
  rest = bytes.subarray(count * 4)
  const out = Buffer.alloc(count * 4)
  for (let n = 0; n < count; n++) {
    ring[written & (SIZE - 1)] = bytes.readFloatLE(n * 4)
    written++
    delay += up ? step : -step
    if (delay >= base + span) up = false
    else if (delay <= base) up = true
    // The sample `delay` samples old, with HALF newer ones kept back for the reading between samples.
    const at = written - 1 - HALF - delay
    const whole = Math.floor(at)
    const row = Math.round((at - whole) * PLACES) * HALF * 2
    let sum = 0
    for (let j = 0; j < HALF * 2; j++) sum += SINC[row + j] * ring[(whole + j - HALF + 1) & (SIZE - 1)]
    out.writeFloatLE(whole < HALF ? 0 : sum, n * 4)
  }
  process.stdout.write(out)
  // Every ten seconds: where the delay is, and the longest wait for sound (a wait near what the player holds ahead is a gap in it).
  if (now - lastTold >= 10_000) {
    lastTold = now
    console.error(JSON.stringify({ at: new Date().toISOString(), addedMs: Math.round((delay + HALF) / RATE * 1e5) / 100, growing: up, worstGapMs: Math.round(worstGapMs) }))
    worstGapMs = 0
  }
})
process.stdin.on('end', () => process.exit(0))
process.stdout.on('error', () => process.exit(0))
