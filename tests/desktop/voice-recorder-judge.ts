/**
 * Reads what voice-recorder-page.ts recorded (`bun tests/desktop/voice-recorder-judge.ts <file>`), with the
 * server's own decoding and the page's own rule. Fails when a clip taken in the middle of a take would be
 * used though it lacks a sound the finished take has, or when no finished take came at all. A clip that
 * is refused costs only the head start, and is counted.
 */
import { readFileSync } from 'node:fs'
import { cleanupTempFile, decodeToPcm, toHeardWav } from '../../src/core/stt/audio-convert.js'
import { holdsWholeTake } from '../../web/src/voice/hear-ahead'
import type { Clip, RecordedTake } from './voice-recorder-page'

const RATE = 16 // samples per ms
const STEP = 20
const HEARD = 0.05
const SLACK_MS = 40

/** The loud stretches of a clip (from and to, ms), up to `untilMs`. */
async function sounds(clip: Clip, untilMs = Infinity): Promise<[number, number][]> {
  const pcm = await decodeToPcm(Buffer.from(clip.audio, 'base64'), clip.format)
  const loud: [number, number][] = []
  for (let at = 0; at + STEP <= Math.min(untilMs, pcm.length / RATE); at += STEP) {
    let sum = 0
    for (let i = at * RATE; i < (at + STEP) * RATE; i++) sum += (pcm[i]! / 32768) ** 2
    if (Math.sqrt(sum / (STEP * RATE)) < HEARD) continue
    const last = loud.at(-1)
    if (last?.[1] === at) last[1] = at + STEP
    else loud.push([at, at + STEP])
  }
  return loud
}

/** How long, not where: a decoder may move what follows a late part by some ms. */
const total = (loud: [number, number][]) => loud.reduce((ms, [from, to]) => ms + to - from, 0)
const shown = (loud: [number, number][]) => loud.map(([from, to]) => `${from}-${to}`).join(' ')

async function audioMs(clip: Clip): Promise<number | undefined> {
  const wav = await toHeardWav(clip.audio, clip.format).catch(() => null)
  if (wav) await cleanupTempFile(wav.path)
  return wav?.audioMs
}

const { takes, agent, error } = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { takes: RecordedTake[]; agent: string; error?: string }
console.log(`recorded by: ${agent}${error ? ` (${error})` : ''}`)
let asked = 0
let used = 0
let short = 0
let kept = 0
const wrong: string[] = []
for (const [n, take] of takes.entries()) {
  if (take.error) console.log(`take ${n}: ${take.error}`)
  if (!take.kept) continue
  kept++
  for (const [part, clip] of take.ahead.entries()) {
    asked++
    if (!clip) { console.log(`take ${n}.${part}: nothing was handed over in time, heard whole`); continue }
    const held = await audioMs(clip)
    const use = holdsWholeTake(clip, held)
    const inClip = held === undefined ? [] : await sounds(clip)
    const inTake = await sounds(take.kept, clip.ms)
    const [got, all] = [total(inClip), total(inTake)]
    const later = take.again[part]
    const laterHeld = later ? await audioMs(later) : undefined
    if (use) used++
    console.log(`take ${n}.${part}: ${clip.format}, recorded ${Math.round(clip.ms)} ms, holds ${held ?? 'nothing readable'} ms, sound ${got} of ${all} ms, ${use ? 'used' : 'heard whole'}; 200 ms later: recorded ${later ? Math.round(later.ms) : '?'} ms, holds ${laterHeld ?? '?'} ms`)
    if (all - got <= SLACK_MS) continue
    short++
    if (use) wrong.push(`${n}.${part}`)
    console.log(`  sound at ${shown(inClip)} of ${shown(inTake)}`)
  }
}
console.log(`voice recorder: ${asked} asked, ${used} used, ${short} lacked a sound, ${wrong.length} of those used`)
if (!kept || !asked || wrong.length) { console.log(`FAILED${wrong.length ? `: words lost in ${wrong.join(', ')}` : ': no take was recorded'}`); process.exit(1) }
console.log('voice recorder: passed')
