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

/** How much of a clip is loud (ms), up to `untilMs`. Not where: a decoder may move what follows a late part by some ms. */
async function soundMs(clip: Clip, untilMs = Infinity): Promise<number> {
  const pcm = await decodeToPcm(Buffer.from(clip.audio, 'base64'), clip.format)
  let loud = 0
  for (let at = 0; at + STEP <= Math.min(untilMs, pcm.length / RATE); at += STEP) {
    let sum = 0
    for (let i = at * RATE; i < (at + STEP) * RATE; i++) sum += (pcm[i]! / 32768) ** 2
    if (Math.sqrt(sum / (STEP * RATE)) >= HEARD) loud += STEP
  }
  return loud
}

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
    const got = held === undefined ? 0 : await soundMs(clip)
    const all = await soundMs(take.kept, clip.ms)
    if (use) used++
    if (all - got > SLACK_MS) { short++; if (use) wrong.push(`${n}.${part}`) }
    console.log(`take ${n}.${part}: ${clip.format}, recorded ${Math.round(clip.ms)} ms, holds ${held ?? 'nothing readable'} ms, sound ${got} of ${all} ms, ${use ? 'used' : 'heard whole'}`)
  }
}
console.log(`voice recorder: ${asked} asked, ${used} used, ${short} lacked a sound, ${wrong.length} of those used`)
if (!kept || !asked || wrong.length) { console.log(`FAILED${wrong.length ? `: words lost in ${wrong.join(', ')}` : ': no take was recorded'}`); process.exit(1) }
console.log('voice recorder: passed')
