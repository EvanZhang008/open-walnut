/**
 * Voice mode's own recorder (web/src/voice/take-recorder.ts) on a made-up voice, in whatever page
 * loads this: takes of two words, each asked for its sound so far 0.4 s after the last word, as
 * hearing ahead does, and finished when the pause is over. Half of them talk on after the first
 * pause. Nothing is played: the voice goes to a stream only. The clips go to the page's host in
 * `window.__voiceClips`; voice-recorder-judge.ts reads them.
 */
import { TakeRecorder, type Take } from '../../web/src/voice/take-recorder'

const LOUD = 0.3
const QUIET = 0.0005
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export interface Clip { audio: string; format: string; ms: number }
/** `again`: each clip asked for a second time, 200 ms later: says whether what a clip lacks only comes late. */
export interface RecordedTake { ahead: (Clip | null)[]; again: (Clip | null)[]; kept: Clip | null; error?: string }

async function clipOf(take: Take | null): Promise<Clip | null> {
  if (!take) return null
  const bytes = new Uint8Array(await take.blob.arrayBuffer())
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return { audio: btoa(text), format: take.format, ms: take.ms }
}

async function record(takes: number): Promise<RecordedTake[]> {
  const context = new AudioContext()
  await context.resume()
  const voice = context.createOscillator()
  voice.frequency.value = 220
  const gain = context.createGain()
  gain.gain.value = QUIET
  const out = context.createMediaStreamDestination()
  voice.connect(gain).connect(out)
  voice.start()
  const level = (value: number) => gain.gain.setValueAtTime(value, context.currentTime)
  const word = async (ms: number) => { level(LOUD); await wait(ms); level(QUIET) }
  const recorder = new TakeRecorder(out.stream, () => false)
  // Never longer than the pause: a recorder that hands nothing over is no clip.
  const asked = async () => clipOf(await Promise.race([recorder.soFar(), wait(800).then(() => null)]))
  const all: RecordedTake[] = []
  for (let n = 0; n < takes; n++) {
    const take: RecordedTake = { ahead: [], again: [], kept: null }
    all.push(take)
    try {
      recorder.start()
      await wait(300)
      for (let part = 0; part <= n % 2; part++) {
        await word(500 + 130 * (n % 5))
        await wait(150)
        await word(300 + 170 * (n % 4))
        await wait(400)
        take.ahead.push(await asked())
        await wait(200)
        take.again.push(await asked())
        // Still quiet for a while: a recording that began late runs behind the clock, and the judge
        // compares up to the clip's length by the clock, so the next word must not be in that yet.
        await wait(400)
      }
      await wait(400)
      take.kept = await clipOf(await recorder.finish())
    } catch (err) {
      take.error = String(err)
      recorder.discard()
    }
  }
  await context.close()
  return all
}

const host = window as unknown as {
  __voiceClips?: { takes: RecordedTake[]; agent: string; error?: string }
  webkit?: { messageHandlers?: { voiceClips?: { postMessage(text: string): void } } }
}
void record(12)
  .then((takes) => ({ takes }), (err) => ({ takes: [], error: String(err) }))
  .then((got) => {
    host.__voiceClips = { ...got, agent: navigator.userAgent }
    host.webkit?.messageHandlers?.voiceClips?.postMessage(JSON.stringify(host.__voiceClips))
  })
