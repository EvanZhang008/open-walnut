// Voice mode in the installed Chrome over one virtual loop device, driven over the DevTools protocol.
// run.sh starts everything this needs; README.md says how.
// Browser A (the page under test) loads the real app with app-init.js injected first; browser B
// is the room: it plays the person's voice into the same loop device.
//
// usage (VOICE_LOOP_DEVICE names the loop device: its label or a part of it):
//   bun harness.mjs --calibrate                       measure the onset (call -> first loud sample at A's raw mic)
//   bun harness.mjs --walnut=<url> --out=<name> --scenarios=a,b --sets=off,on --reps=2 [--collect]
//     --walnut=<url>         the isolated Walnut, on this machine's own address
//     --work=<dir>           profiles, speech and results (default: walnut-voice-real-page in the temp folder)
//     --sets=off,on          the experiment voice_answer_dip off, on, or both
//     --stop-word            the experiment voice_stop_word on; its clips are read through stt-stand-in.py
//     --stt-port=<port>      the stand-in's port (default 4393)
//     --stt-defer            the stand-in only keeps the clips (stt-stand-in.py defer): they are read afterwards, and no take counts a stop word
//     --check                only say what is wrong with these switches: no browser is touched
//     --runs=<file>          write what was heard in the form record-heard.ts keeps; needs --commit=<hash>
//     --scenarios=c:6,b:3    a number of takes per scenario (else --reps for each)
//     --a=<debug port>       the browser of the page under test (default 9391)
//     --muted                headphones: `window.__loopSpeakerMuted = true` is set before app-init.js, so nothing
//                            the page plays reaches the loop device; the `d-*` scenarios need it
//     --gain=<x>             every speech file handed to the page has its samples multiplied by x
//     --bed                  the room's own noise (room-noise.wav, in a loop, gain 1) sounds in the room for the whole
//                            take: from before the app's mic opens until after the take
//     --video=<file.mp4>     the page of a take as a video (video.mjs); with more takes than one, each its own file
//     --answer=<id>          which answer is read aloud (answers.mjs); the first one when not named
//     --walk                 no scenarios: one whole round, step by step (walk.mjs), into <out>/walk.json
//     --delay-jump=<ms>@<s>  the Linux loop's delay grows by <ms>, <s> seconds into each take's answer (loop-jump.mjs)
//     --dump-streams         with --stop-word: each take's two streams as the listener gets them, in <out>/streams; never counted (stop-probe.mjs)
//     --no-cue               each take's answer is there at once after the question, so no waiting cue sounds before it
//                            (how every take was made until 2026-12-29); else it comes 3 s after, a second after the cue began
//   scenarios `r-<file stem>` play <work>/www/audio/<file stem>.wav (the person's voice as a room gives it) 3 s into the answer
//   bun harness.mjs --calibrate --files=a.wav,b.wav   the same measurement for other files, into out/onset-room.json
// --collect: a text with no file in tts-cache/ is answered with half a second of silence and its
// text is written to tts-cache/texts.json (to make the real files from). Without it such a text ends the run.
import { connect } from './cdp.mjs'
import { RECORD_TAKES, answerEnd, cueWrong, heardRuns, recordable, spoiledWhy, summary } from './heard-runs.mjs'
import { delayJump, loopEvents } from './loop-jump.mjs'
import { cueScript, duckScript, micScript, mockWsScript, sendScript } from './page-scripts.mjs'
import { guardBroken, pageTools } from './page-tools.mjs'
import { audioClock, clockScript } from './audio-clock.mjs'
import { dumpSwitchScript, listenerScript, loopGain, saveStreams, soundContexts } from './stop-probe.mjs'
import { endRecordings, ffmpegFound, recordPage } from './video.mjs'
import { walk } from './walk.mjs'
import { ANSWERS } from './answers.mjs'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HERE = import.meta.dirname
const refuse = (why) => { console.error(`harness: ${why}`); process.exit(2) }
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([\w-]+)(?:=(.*))?$/.exec(a); if (!m) throw new Error(`bad argument ${a}`); return [m[1], m[2] ?? '1'] }))
/** Where profiles, speech and results are kept: never inside the repo. */
const WORK = path.resolve(args.work ?? path.join(os.tmpdir(), 'walnut-voice-real-page'))
if (`${WORK}${path.sep}`.startsWith(path.resolve(HERE, '../../..') + path.sep)) refuse(`--work=${WORK} is inside the repo: sound files and profiles stay out of it`)
/** The one device every sound goes to and every microphone is. A part of a real device's label would open the person's own. */
const LOOP_DEVICE = (process.env.VOICE_LOOP_DEVICE ?? '').trim()
if (LOOP_DEVICE.length < 3) refuse('VOICE_LOOP_DEVICE is not set: name the virtual loop device (its label or a part of it, 3 letters or more)')
const REAL_DEVICE = /microphone|speaker|built-?in|macbook|headphone|headset|airpods|default|communications/i
if (REAL_DEVICE.test(LOOP_DEVICE)) refuse(`VOICE_LOOP_DEVICE="${LOOP_DEVICE}" reads like a real microphone or speaker: only a virtual loop device`)
/** Runs in both browsers' pages before anything else: app-init.js and room.html read it. */
const LOOP_SCRIPT = `window.__loopDevice = ${JSON.stringify(LOOP_DEVICE)}`
/** Where the room plays: the same device, unless the loop has an output of its own for the room (linux-loop.sh), which the page's sound reaches after a delay. */
const ROOM_DEVICE = (process.env.VOICE_LOOP_ROOM_DEVICE ?? '').trim() || LOOP_DEVICE
if (ROOM_DEVICE.length < 3 || REAL_DEVICE.test(ROOM_DEVICE)) refuse(`VOICE_LOOP_ROOM_DEVICE="${ROOM_DEVICE}" reads like a real microphone or speaker: only a virtual loop device`)
const ROOM_SCRIPT = `window.__loopDevice = ${JSON.stringify(ROOM_DEVICE)}`
const PORT_A = Number(args.a ?? 9391)
const PORT_B = Number(args.b ?? 9392)
const ROOM = 'http://localhost:4391'
const TTS = path.join(WORK, 'tts-cache')
// TTS_SPEED: the files in tts-cache/ were made at this speed (the server's `tts.speed`), and the page is told so, as the server tells it.
const TTS_SPEED = Number(process.env.TTS_SPEED) || 1
const ONSET_FILE = path.join(WORK, 'out', 'onset.json')
const MOCK_SESSION_ID = 'pw-mock-session'
const APP_INIT = fs.readFileSync(path.join(HERE, 'app-init.js'), 'utf8')
/** Headphones: set before app-init.js, which then keeps every sound of the page silent. */
const MUTED = !!args.muted
const MUTED_SCRIPT = 'window.__loopSpeakerMuted = true'
/** The experiment voice_stop_word on, and where its clips are read (stt-stand-in.py's port). */
const STOP_WORD = !!args['stop-word']
/** Each take's unprocessed microphone and played sound, as the stop word's listener gets them, are kept as files. */
const DUMP = !!args['dump-streams']
if (DUMP && !STOP_WORD) refuse('--dump-streams keeps what the stop word listens to: it needs --stop-word')
const STT_PORT = Number(args['stt-port'] ?? 4393)
/** The stop word's clips are kept and read afterwards (read-deferred.mjs): the page gets no words for them. */
const DEFER = !!args['stt-defer']
if (DEFER && !STOP_WORD) refuse('--stt-defer keeps the stop word\'s clips: it needs --stop-word')
if (DEFER && args.runs) refuse('--runs with --stt-defer: the record counts what the page heard, and here the clips are read afterwards')
/** The answer quieter from its start: the factor on every sample of the speech handed to the page. */
const ANSWER_GAIN = args.gain === undefined ? 1 : Number(args.gain)
if (!(ANSWER_GAIN > 0 && ANSWER_GAIN <= 1)) throw new Error(`--gain=${args.gain}: a factor over 0 and at most 1`)
/** The loop's delay moved on purpose in every take (null: not). */
const JUMP = (() => { try { return delayJump(args['delay-jump']) } catch (e) { return refuse(e.message) } })()
/** A second, longer path is ready in the loop: it is taken away when the run ends, however it ends. */
let jumpReady = false
/** The page of a take as a video; with VOICE_LOOP_SOURCE (the loop's microphone as PulseAudio names it) what it heard is under the picture. */
const FFMPEG = args.video ? ffmpegFound() : null
if (args.video && !FFMPEG) refuse('--video needs ffmpeg, and none is installed')
const SOUND = FFMPEG?.pulse ? process.env.VOICE_LOOP_SOURCE || null : null
if (args.video && process.env.VOICE_LOOP_SOURCE && !SOUND) console.log('this ffmpeg has no PulseAudio input: the video gets no sound')
const film = (page, file) => recordPage(page, file, { sound: SOUND })
/**
 * How long after the question a take's answer comes. The waiting cue begins 2 s into a wait (web/src/voice/waiting-cue.ts),
 * so the answer follows it by a second, as it does in real use whenever the session takes over 2 s. With --no-cue
 * the answer is there at once and no cue sounds: the stop word's listener then meets the answer after a silence,
 * which it learns in another way (2026-12-29: a lone "Stop." 1 s in stopped 12 of 17 takes after the cue and 13 of 17 with none).
 */
const CUE = !args['no-cue']
const CUE_WAIT_MS = 3000
/** A control has no moment a voice comes at: its audio is judged on the 6 s of its answer that lost the most, as long as the longest wait for a lone "Stop.". */
const CONTROL_WINDOW_MS = 6000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const load = () => os.loadavg().map((x) => Math.round(x))

/** Which answer a take has read aloud (answers.mjs). */
const ANSWER_ID = args.answer ?? 'repo'
if (!Object.hasOwn(ANSWERS, ANSWER_ID)) refuse(`--answer=${ANSWER_ID}: one of ${Object.keys(ANSWERS).join(', ')}`)
if (ANSWER_ID !== 'repo' && args.walk) refuse('--walk with --answer: the walk has its own answers')
const ANSWER = ANSWERS[ANSWER_ID]

// ---------- the room (browser B) ----------
const VOICE_FILES = {
  'flow-near': 'person-rms-p2.wav', 'flow-mid': 'person-rms-p2-mid.wav', 'flow-far': 'person-rms-p2-far.wav',
  'halt-near': 'voice-near.wav', 'halt-far': 'voice-far.wav',
  'cough-near': 'noise-cough.wav', 'keys-near': 'noise-keys.wav',
  'stop-near': 'person-rms-stop.wav', 'stopslow-near': 'person-rms-stop-slow.wav',
}
/** Other short words a person says while an answer is read (the `w-*` scenarios): none of them asks to stop. */
const WORDS = ['okay', 'yes', 'right', 'start', 'still', 'top', 'store']
/** What the speech engine stands in with for a take in which that English word was said. */
const said = (w) => ({ text: `${w[0].toUpperCase()}${w.slice(1)}.`, draft: w })
/** Their files are decoded only for a run that names such a scenario: a work folder made before them has none. */
const WORD_FILES = Object.fromEntries(WORDS.map((w) => [`${w}-near`, `person-rms-${w}.wav`]))
const WORDS_WANTED = (args.scenarios ?? '').split(',').some((x) => x.startsWith('w-'))
/** The person's voice as a room gives it, at three distances (a sentence, a lone "Stop.", a slow "Stop."). */
const ROOM_STEMS = ['sentence', 'stop', 'stopslow'].flatMap((w) => ['near', '1m', '3m'].map((d) => `room-${w}-${d}`))
/**
 * Other lone words the same way, each with what the speech engine stands in with for the take. Decoded only for a
 * run that names such a scenario: a work folder made before a word has no file of it, and make-speech.sh makes the
 * Chinese ones only where something speaks Chinese.
 */
const ROOM_WORDS = {
  // A stop word in Chinese.
  ting: { text: '\u505c\u3002', draft: '\u505c' }, dengyixia: { text: '\u7b49\u4e00\u4e0b\u3002', draft: '\u7b49\u4e00\u4e0b' },
  // Words that only sound like "stop" and ask for nothing: the answer reads on. In English, the person's own voice.
  ...Object.fromEntries(['start', 'still', 'top', 'store'].map((w) => [w, said(w)])),
  // In Chinese: "si da" (the four great ones) has the first three sounds of "stop", "si da bu" (four big steps) all
  // four in their order with a vowel after them, and "da bo" (an uncle) the last three, its consonants as "stop" has them.
  sida: { text: '\u56db\u5927\u3002', draft: '\u56db\u5927' }, sidabu: { text: '\u56db\u5927\u6b65\u3002', draft: '\u56db\u5927\u6b65' }, dabo: { text: '\u5927\u4f2f\u3002', draft: '\u5927\u4f2f' },
}
const ROOM_WORD_STEMS = Object.keys(ROOM_WORDS).flatMap((w) => ['near', '1m', '3m'].map((d) => `room-${w}-${d}`))
const ROOM_WORDS_WANTED = (args.scenarios ?? '').split(',').some((x) => ROOM_WORD_STEMS.some((stem) => x.startsWith(`r-${stem}`)))
/** The room's own noise under the whole take. */
const BED = !!args.bed
const BED_FILE = 'room-noise.wav'
// Everything a run needs is checked before a browser is touched.
let APP = null
if (!args.calibrate) {
  if (!URL.canParse(args.walnut ?? '')) refuse('--walnut=<url of an isolated Walnut> is needed')
  const walnut = new URL(args.walnut)
  if (walnut.port === '3456') refuse('port 3456 is production: never')
  // Chrome gives a page a microphone only on https or on the machine's own address.
  if (!['localhost', '127.0.0.1'].includes(walnut.hostname)) refuse(`--walnut=${args.walnut}: an address of this machine (localhost) is needed`)
  APP = walnut.origin
  if (JUMP && args.runs) refuse('--runs with --delay-jump: the record would not say that the delay jumped')
  if (JUMP && args.walk) refuse('--walk with --delay-jump: the walk moves no delay')
  if (DUMP && args.walk) refuse('--walk with --dump-streams: the walk keeps no streams, and its listener would take the detour unmarked')
  if (DUMP && args.runs) refuse('--runs with --dump-streams: a take made with the detour is never counted')
  if (args.runs) {
    if (!/^[0-9a-f]{7,40}$/.test(args.commit ?? '')) refuse('--runs needs --commit=<hash>: the commit the isolated Walnut was built from')
    if (args.collect) refuse('--runs with --collect: a collecting run plays silence, so it hears nothing')
    for (const x of (args.scenarios ?? 'a,b').split(',')) {
      const kind = recordable(x.split(':')[0])
      if (!kind) console.log(`scenario ${x} has no form in the record: --runs leaves it out`)
      if (kind === 'stop' && !STOP_WORD) refuse(`scenario ${x} with --runs tries the stop word: it needs --stop-word`)
    }
  }
}
if (args.check) process.exit(0)
const A = await connect(PORT_A)
const B = await connect(PORT_B)
await B.send('Browser.grantPermissions', { origin: ROOM, permissions: ['audioCapture'] })
const room = await B.page()
await room.send('Page.addScriptToEvaluateOnNewDocument', { source: ROOM_SCRIPT })
await room.goto(`${ROOM}/room.html`)
// Every file decoded before the first take, so a call to play() starts the sound at once.
for (const f of new Set([...Object.values(VOICE_FILES), ...(WORDS_WANTED ? Object.values(WORD_FILES) : []), ...ROOM_STEMS.map((x) => `${x}.wav`), ...(ROOM_WORDS_WANTED ? ROOM_WORD_STEMS.map((x) => `${x}.wav`) : []), ...(BED ? [BED_FILE] : []), ...(args.files ? args.files.split(',') : [])])) await room.evaluate(`(async () => { playCtx ??= await loopContext(); await playCtx.resume(); await load(playCtx, '/audio/${f}') })()`)
/** Until when (Node's clock) something the room started still sounds. */
let airBusyUntil = 0
/** The person: a file into the loop device. `t` is the time of the call. */
function voice(level, phrase = 'flow', named = null) {
  const file = named ?? VOICE_FILES[`${phrase}-${level}`] ?? WORD_FILES[`${phrase}-${level}`]
  if (!file) throw new Error(`no file for ${phrase}-${level}`)
  const rec = { t: Date.now(), file, startEpoch: null, ms: null, error: null }
  rec.done = room.evaluate(`(async () => { const r = await play('/audio/${file}', 1); return { ms: r.ms, epoch: Math.round(performance.timeOrigin + r.at) } })()`)
    .then((r) => { rec.startEpoch = r.epoch; rec.ms = r.ms; airBusyUntil = Math.max(airBusyUntil, r.epoch + r.ms + 600) })
    .catch((e) => { rec.error = String(e) })
  return rec
}
async function airQuiet() {
  const from = Date.now()
  while (Date.now() < airBusyUntil && Date.now() - from < 15_000) await sleep(100)
  if (Date.now() - from > 50) await sleep(500)
  return Date.now() - from
}
/** The room's noise: one looping source in the room's page, started before a take and stopped after it. */
const bedStart = () => room.evaluate(`(async () => {
  playCtx ??= await loopContext(); await playCtx.resume()
  if (window.__bed) return { already: true }
  const src = playCtx.createBufferSource()
  src.buffer = await load(playCtx, '/audio/${BED_FILE}')
  src.loop = true
  const g = playCtx.createGain(); g.gain.value = 1
  src.connect(g).connect(playCtx.destination)
  src.start()
  window.__bed = src
  return { epoch: Math.round(performance.timeOrigin + performance.now()), ms: Math.round(src.buffer.duration * 1000) }
})()`)
const bedStop = () => room.evaluate(`(() => { const had = !!window.__bed; try { window.__bed?.stop() } catch { /* over */ } window.__bed = null; return { had, epoch: Math.round(performance.timeOrigin + performance.now()) } })()`)
/** The page of the take that runs now (closed with the room's page when the run is told to end). */
let livePage = null
async function finish(code) {
  // Nothing of the run outlives it: the recorder's ffmpeg, and the loop's longer path of --delay-jump.
  endRecordings()
  if (jumpReady) await JUMP.back().catch(() => {})
  try { if (livePage) await A.send('Target.closeTarget', { targetId: livePage.targetId }) } catch { /* gone */ }
  try { await B.send('Target.closeTarget', { targetId: room.targetId }) } catch { /* gone */ }
  process.exit(code)
}
// Told to end (the run's shell was stopped): leave no page behind in either browser.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { void finish(130) })

// ---------- calibration: from the call to the first loud sample at A's raw mic ----------
if (args.calibrate) {
  await A.send('Browser.grantPermissions', { origin: ROOM, permissions: ['audioCapture'] })
  const p = await A.page()
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: LOOP_SCRIPT })
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: APP_INIT })
  await p.goto(`${ROOM}/room.html`)
  await p.evaluate(`(async () => {
    const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
    const ctx = new AudioContext({ sinkId: { type: 'none' } })
    const an = ctx.createAnalyser(); an.fftSize = 256
    ctx.createMediaStreamSource(s).connect(an)
    const buf = new Float32Array(an.fftSize)
    window.__cal = []
    setInterval(() => { an.getFloatTimeDomainData(buf); let q = 0; for (const x of buf) q += x * x; window.__cal.push([Math.round(performance.timeOrigin + performance.now()), Math.sqrt(q / buf.length)]) }, 5)
    return s.getAudioTracks()[0].label
  })()`)
  await sleep(1500)
  const trials = []
  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
  const named = args.files ? args.files.split(',') : null
  const plan = named ? named.map((f) => [f, 2]) : [['flow-near', 7], ['stop-near', 3], ['stopslow-near', 3], ['halt-near', 3], ['flow-far', 3]]
  for (const [key, n] of plan) for (let i = 0; i < n; i++) {
    const v = named ? voice('near', 'flow', key) : voice(key.split('-')[1], key.split('-')[0])
    await v.done
    await sleep(1500)
    const rows = await p.evaluate(`window.__cal.filter((r) => r[0] >= ${v.t})`)
    // A far voice is a tenth of the level: its own threshold, a tenth too. A named file: a tenth of its own highest sample.
    const loud = named ? Math.max(0.0006, 0.1 * Math.max(0, ...rows.map((r) => r[1]))) : key.endsWith('far') ? 0.0012 : 0.012
    const first = rows.find((r) => r[1] > loud)
    trials.push({ key, callToMicMs: first ? first[0] - v.t : null, startToMicMs: first && v.startEpoch ? first[0] - v.startEpoch : null, callToStartMs: v.startEpoch ? v.startEpoch - v.t : null, peak: Math.max(0, ...rows.map((r) => r[1])) })
    console.log(JSON.stringify(trials.at(-1)))
    await sleep(Math.max(0, airBusyUntil - Date.now()) + 300)
  }
  const flow = named ? trials : trials.filter((t) => t.key === 'flow-near')
  const guard = await p.evaluate('window.__loopGuard')
  const out = { at: new Date().toISOString(), load: load(), onsetMs: median(flow.map((t) => t.callToMicMs)), startToMicMs: median(flow.map((t) => t.startToMicMs)), trials, guard }
  fs.mkdirSync(path.dirname(ONSET_FILE), { recursive: true })
  fs.writeFileSync(named ? path.join(path.dirname(ONSET_FILE), 'onset-room.json') : ONSET_FILE, JSON.stringify(out, null, 1))
  console.log(`onset ${out.onsetMs} ms (call -> mic), ${out.startToMicMs} ms (start -> mic); guard ${JSON.stringify(guard)}`)
  await A.send('Target.closeTarget', { targetId: p.targetId })
  await finish(guard.failed || guard.refusedMics || guard.speech ? 3 : 0)
}

// ---------- the run ----------
const OUT = path.join(WORK, 'out', args.out ?? 'check')
fs.mkdirSync(OUT, { recursive: true })
fs.mkdirSync(TTS, { recursive: true })
const COLLECT = !!args.collect
const onsetCal = fs.existsSync(ONSET_FILE) ? JSON.parse(fs.readFileSync(ONSET_FILE, 'utf8')) : null
if (!onsetCal && !COLLECT) throw new Error('no out/onset.json: run --calibrate first')
/** From the call of play() in the room to the voice at A's mic, as measured (300 until it is). */
const ONSET_MS = onsetCal?.onsetMs ?? 300
const START_TO_MIC_MS = onsetCal?.startToMicMs ?? 100
await A.send('Browser.grantPermissions', { origin: APP, permissions: ['audioCapture'] })

/** A dip setting: null is the experiment off; `on` is the experiment on as the build ships it. */
function duckSet(name) {
  if (name === 'off') return null
  if (name === 'on') return {}
  throw new Error(`dip setting ${name} is out of scope here (the shipped build reads no tuning)`)
}

/** Half a second of silence, 48 kHz mono 16 bit. */
function silence() {
  const n = 24000 * 2
  const wav = Buffer.alloc(44 + n)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n, 40)
  return wav
}
/** The answer's voice: a file make-speech.sh made (flite's `slt` at -23 dBFS mean), named by a hash of its text. */
const spoken = new Map()
const textsFile = path.join(TTS, 'texts.json')
function speech(text) {
  const hit = spoken.get(text)
  if (hit) return hit
  const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
  const file = path.join(TTS, `${hash}.wav`)
  let wav
  if (fs.existsSync(file)) wav = fs.readFileSync(file)
  else if (COLLECT) {
    const texts = fs.existsSync(textsFile) ? JSON.parse(fs.readFileSync(textsFile, 'utf8')) : {}
    texts[hash] = text
    fs.writeFileSync(textsFile, JSON.stringify(texts, null, 1))
    wav = silence()
  } else throw new Error(`no speech file for the text (${hash}): ${text.slice(0, 60)}. Run once with --collect, then make-speech.sh`)
  if (ANSWER_GAIN !== 1) wav = scaled(wav, ANSWER_GAIN)
  const made = { wav, ms: Math.round((wav.length - 44) / 2 / 48), hash }
  if (!COLLECT) spoken.set(text, made)
  return made
}

/** A copy of a 16 bit PCM WAV with every sample multiplied by `x` (its header and other chunks as they are). */
function scaled(wav, x) {
  const out = Buffer.from(wav)
  let at = 12
  while (at + 8 <= out.length && out.toString('latin1', at, at + 4) !== 'data') at += 8 + out.readUInt32LE(at + 4) + (out.readUInt32LE(at + 4) & 1)
  if (at + 8 > out.length || out.readUInt16LE(34) !== 16 || out.readUInt16LE(20) !== 1) throw new Error('not a 16 bit PCM WAV')
  const end = Math.min(out.length, at + 8 + out.readUInt32LE(at + 4))
  for (let i = at + 8; i + 1 < end; i += 2) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out.readInt16LE(i) * x))), i)
  return out
}

const MIC_SETS = { fix: null }
const SCENARIOS = [
  { id: 'a', leak: 1, voice: 'none', what: 'answer' },
  { id: 'b', leak: 1, voice: 'near', what: 'answer', atMs: 3000 },
  { id: 'b-halt', leak: 1, voice: 'near', phrase: 'halt', what: 'answer', atMs: 3000 },
  { id: 'c', leak: 1, voice: 'far', what: 'answer', atMs: 3000 },
  { id: 'c-mid', leak: 1, voice: 'mid', what: 'answer', atMs: 3000 },
  { id: 'n-cough', leak: 1, voice: 'near', phrase: 'cough', what: 'answer', atMs: 3000, noWords: true },
  { id: 'n-keys', leak: 1, voice: 'near', phrase: 'keys', what: 'answer', atMs: 3000, noWords: true },
  // The same noises later in the answer, over other words of it.
  ...[10, 16].flatMap((s) => ['cough', 'keys'].map((noise) => ({ id: `n-${noise}${s}`, leak: 1, voice: 'near', phrase: noise, what: 'answer', atMs: s * 1000, noWords: true }))),
  // A short word that does not ask to stop, 6 s into the answer: the answer reads on.
  ...WORDS.map((w) => ({ id: `w-${w}6`, leak: 1, voice: 'near', phrase: w, what: 'answer', atMs: 6000, stt: said(w) })),
  { id: 'b-2nd', leak: 1, voice: 'near', what: 'answer', atMs: 3000, second: true },
  { id: 'b-stop', leak: 1, voice: 'near', phrase: 'stop', what: 'answer', atMs: 3000 },
  { id: 'b-stop-2nd', leak: 1, voice: 'near', phrase: 'stop', what: 'answer', atMs: 3000, second: true },
  { id: 'b-stopslow', leak: 1, voice: 'near', phrase: 'stopslow', what: 'answer', atMs: 3000 },
  { id: 'b-stopslow-2nd', leak: 1, voice: 'near', phrase: 'stopslow', what: 'answer', atMs: 3000, second: true },
  { id: 'b-1', leak: 1, voice: 'near', what: 'answer', atMs: 1000 },
  { id: 'b-6', leak: 1, voice: 'near', what: 'answer', atMs: 6000 },
  { id: 'b-10', leak: 1, voice: 'near', what: 'answer', atMs: 10000 },
  { id: 'b-stop6', leak: 1, voice: 'near', phrase: 'stop', what: 'answer', atMs: 6000 },
  { id: 'b-stopslow6', leak: 1, voice: 'near', phrase: 'stopslow', what: 'answer', atMs: 6000 },
  { id: 'c-2nd', leak: 1, voice: 'far', what: 'answer', atMs: 3000, second: true },
  // Headphones (--muted): the answer does not reach the mic (leak 0).
  { id: 'd-near', leak: 0, voice: 'near', what: 'answer', atMs: 3000 },
  { id: 'd-far', leak: 0, voice: 'far', what: 'answer', atMs: 3000 },
  { id: 'd-mid', leak: 0, voice: 'mid', what: 'answer', atMs: 3000 },
  { id: 'd-stop', leak: 0, voice: 'near', phrase: 'stop', what: 'answer', atMs: 3000 },
  // The same 1 s into the answer: how soon after an answer's first sound the word is heard with headphones.
  { id: 'd-stop1', leak: 0, voice: 'near', phrase: 'stop', what: 'answer', atMs: 1000 },
  { id: 'd-stopslow', leak: 0, voice: 'near', phrase: 'stopslow', what: 'answer', atMs: 3000 },
  // The person's voice as a room gives it (reverberation, weaker with distance), 3 s into the answer as `c`.
  // A lone "Stop." is transcribed as "Stop." (`stt`), another lone word as itself (ROOM_WORDS), a sentence as an ordinary one.
  // (`r-...6`, `r-...12`: the same 6 and 12 s into the answer, when the stop word's listener has had the answer for
  // longer; `r-...-2nd`: 3 s into a second answer, which the listener meets with the room already learned;
  // `r-...1-2nd`, `r-...1-3rd`: 1 s into the second and the third answer of a conversation, each after the waiting cue;
  // `r-...1-each`: 1 s into the first, the second and the third answer of one conversation, the next question asked after each.)
  ...[...ROOM_STEMS, ...ROOM_WORD_STEMS].flatMap((stem) => [['', 3000], ['1', 1000], ['2', 2000], ['6', 6000], ['12', 12000], ['-2nd', 3000, 2], ['1-2nd', 1000, 2], ['1-3rd', 1000, 3], ['1-each', 1000, 3, true]].map(([tail, atMs, round, each]) => ({ id: `r-${stem}${tail}`, ...(round ? { second: true, round } : {}), ...(each ? { each } : {}), leak: 1, voice: stem.split('-')[2], phrase: stem.split('-')[1] === 'sentence' ? 'flow' : stem.split('-')[1], file: `${stem}.wav`, what: 'answer', atMs,
    ...(stem.split('-')[1] === 'sentence' ? {} : { stt: ROOM_WORDS[stem.split('-')[1]] ?? { text: 'Stop.', draft: 'Stop' } }) }))),
  // Nobody talks over a second answer (used with --collect to learn its texts).
  { id: 'a-2nd', leak: 1, voice: 'none', what: 'answer', second: true },
  // Nobody talks over three answers in a row: a stop or a hold in any of them is the take's.
  { id: 'a-3rd', leak: 1, voice: 'none', what: 'answer', second: true, round: 3 },
]

const FETCH_PATTERNS = ['*/api/config*', '*/api/stt/transcribe*', '*/api/stt/draft*', '*/api/v1/stt/draft*', '*/api/v1/voice/status*', '*/api/v1/voice/warmup*', '*/api/v1/voice/speak*', '*/api/v1/sessions/*/voice/cut*', `*/api/sessions/${MOCK_SESSION_ID}*`]

/** A page of the app with the guard, the mock session and the answered routes. */
async function setup(mic, noWords, duck, stt = null) {
  const run = { logs: [], speaks: [], cuts: 0, sends: 0, errors: [], pending: [], transcribed: [], stopClips: [], unreadClips: 0 }
  const page = await A.page()
  run.page = page
  livePage = page
  const s = page.send
  // First the loop device's name and the guard (headphones: its switch before it), then the harness's own scripts.
  await s('Page.addScriptToEvaluateOnNewDocument', { source: LOOP_SCRIPT })
  if (MUTED) await s('Page.addScriptToEvaluateOnNewDocument', { source: MUTED_SCRIPT })
  await s('Page.addScriptToEvaluateOnNewDocument', { source: APP_INIT })
  await s('Page.addScriptToEvaluateOnNewDocument', { source: micScript(MIC_SETS[mic]) })
  // After the harness's own meter, so only what the page makes is on the clock's lists.
  await s('Page.addScriptToEvaluateOnNewDocument', { source: clockScript })
  if (duck) await s('Page.addScriptToEvaluateOnNewDocument', { source: duckScript(duck) })
  if (DUMP) await s('Page.addScriptToEvaluateOnNewDocument', { source: dumpSwitchScript })
  if (STOP_WORD) await s('Page.addScriptToEvaluateOnNewDocument', { source: listenerScript })
  await s('Page.addScriptToEvaluateOnNewDocument', { source: cueScript })
  await s('Page.addScriptToEvaluateOnNewDocument', { source: sendScript })
  await s('Page.addScriptToEvaluateOnNewDocument', { source: mockWsScript })
  await s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  await s('Emulation.setFocusEmulationEnabled', { enabled: true })
  const messages = []
  run.messages = messages
  const paused = async ({ requestId, request }) => {
    const url = new URL(request.url)
    const at = url.pathname
    const fulfill = (body, type, more = []) => s('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: type }, ...more], body: body.toString('base64') })
    const json = (obj) => fulfill(Buffer.from(JSON.stringify(obj)), 'application/json')
    const pass = () => s('Fetch.continueRequest', { requestId })
    try {
      if (at === '/api/config') {
        if (request.method !== 'GET') return await pass()
        const got = await (await fetch(request.url, { headers: { accept: 'application/json' } })).json()
        got.config.experimental = { ...(got.config.experimental ?? {}), voice_conversation: true, voice_answer_dip: !!duck, voice_stop_word: STOP_WORD }
        return await json(got)
      }
      // `stt`: what a take after the first message transcribes to in this scenario (a lone "Stop.").
      // `run.say` (the walk): the true words of the file the room plays now.
      // `run.slowTake` (the walk): the engine takes this long over the next take, as a cold or busy one does.
      if (at.startsWith('/api/stt/transcribe')) {
        const text = run.say?.text ?? (noWords && run.firstSent ? '' : stt && run.firstSent ? stt.text : 'What is on today?')
        run.transcribed.push(text)
        const slow = run.slowTake
        if (slow) { run.slowTake = null; run.slowTakeAt = Date.now(); await sleep(slow) }
        return await json({ text, durationMs: slow ?? 900, recordingId: 'rec-voice-1' })
      }
      // The stop word's clips (the experiment voice_stop_word): read by a real speech engine through stt-stand-in.py, as the server's own engine would.
      if (at.startsWith('/api/v1/stt/draft')) {
        const body = request.postData ?? (await s('Fetch.getRequestPostData', { requestId })).postData
        const t = Date.now()
        // A clip nobody read is no answer: the take is marked, so a deaf engine never counts as "nothing heard".
        const got = await fetch(`http://127.0.0.1:${STT_PORT}/draft`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(20_000) })
          .then(async (res) => { if (!res.ok) throw new Error(`the clip was not read (${res.status})`); return await res.json() })
          .catch((e) => { run.unreadClips++; throw e })
        // `language`: the one the engine says it read in; `asked`: the one the page named (a clip read again as English).
        run.stopClips.push({ at: t, ms: Date.now() - t, text: DEFER ? null : got.text, n: got.n ?? null, language: got.language ?? null, asked: /"language"\s*:\s*"([^"]+)"/.exec(body ?? '')?.[1] ?? null })
        return await json(got)
      }
      // (Before a slow take nothing is heard ahead of its end: the take waits for the slow engine, as it would.)
      if (at.startsWith('/api/stt/draft') && run.slowTake && /"final"\s*:\s*true/.test(request.postData ?? (await s('Fetch.getRequestPostData', { requestId })).postData ?? '')) {
        return await s('Fetch.fulfillRequest', { requestId, responseCode: 503, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify({ error: 'busy' })).toString('base64') })
      }
      if (at.startsWith('/api/stt/draft')) return await json({ text: run.say?.draft ?? (noWords && run.firstSent ? '' : stt && run.firstSent ? stt.draft : 'What is on'), durationMs: 300 })
      if (at === '/api/v1/voice/status' || at === '/api/v1/voice/warmup') return await json({ engine: 'elevenlabs', engines: [], ...(TTS_SPEED !== 1 ? { speed: TTS_SPEED } : {}) })
      if (at === '/api/v1/voice/speak') {
        const body = request.postData ?? (await s('Fetch.getRequestPostData', { requestId })).postData
        const asked = JSON.parse(body ?? '{}')
        let made
        try { made = speech(String(asked.text ?? '')) } catch (e) {
          // A text with no file: the take is void and the run ends. The page gets silence, not a failure,
          // so it does not turn to the device's own voice (which app-init.js would have to refuse).
          run.fatal = String(e)
          run.errors.push(`/api/v1/voice/speak: ${String(e)}`)
          made = { wav: silence(), ms: 500, hash: null }
        }
        await fulfill(made.wav, 'audio/mpeg', TTS_SPEED !== 1 ? [{ name: 'x-walnut-tts-speed', value: String(TTS_SPEED) }, { name: 'access-control-expose-headers', value: 'x-walnut-tts-speed' }] : [])
        run.speaks.push({ t: Date.now(), text: String(asked.text ?? ''), ms: made.ms, hash: made.hash })
        run.onSpeak?.(run.speaks.length - 1)
        return
      }
      if (/^\/api\/v1\/sessions\/[^/]+\/voice\/cut$/.test(at)) { run.cuts++; return await json({ ok: true }) }
      if (at.startsWith(`/api/sessions/${MOCK_SESSION_ID}/history`)) {
        const since = url.searchParams.get('since')
        return await json(since !== null ? { messages: messages.slice(Number(since)), cursor: messages.length, delta: true } : { messages, cursor: messages.length, delta: false })
      }
      if (at === `/api/sessions/${MOCK_SESSION_ID}`) {
        return await json({ session: { claudeSessionId: MOCK_SESSION_ID, taskId: 'pw-task-mock-session', project: 'Walnut', process_status: 'idle', mode: 'bypass', startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: new Date().toISOString(), messageCount: messages.length, title: 'Mock session' } })
      }
      return await pass()
    } catch (e) {
      run.errors.push(`${at}: ${String(e)}`)
      if (/no speech file/.test(String(e))) run.fatal = String(e)
      try { await s('Fetch.failRequest', { requestId, errorReason: 'Failed' }) } catch { /* answered already */ }
    }
  }
  run.off = A.on((m) => {
    if (m.sessionId !== page.sessionId) return
    if (m.method === 'Fetch.requestPaused') void paused(m.params)
    else if (m.method === 'Runtime.consoleAPICalled') {
      const a = m.params.args
      if (a[0]?.type !== 'string' || !a[0].value.startsWith('[voice]')) return
      const entry = { t: Math.round(m.params.timestamp), text: a.filter((x) => x.type !== 'object').map((x) => String(x.value ?? x.description ?? '')).join(' ').slice(0, 160), data: undefined }
      run.logs.push(entry)
      if (a[1]?.objectId) run.pending.push(s('Runtime.callFunctionOn', { objectId: a[1].objectId, functionDeclaration: 'function () { return this }', returnByValue: true }).then((r) => { entry.data = r.result.value }, () => {}))
    } else if (m.method === 'Runtime.exceptionThrown') run.errors.push(`page: ${m.params.exceptionDetails?.exception?.description?.slice(0, 200) ?? m.params.exceptionDetails?.text}`)
  })
  await s('Fetch.enable', { patterns: FETCH_PATTERNS.map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) })
  return run
}

async function takeOne(mic, set, sc, rep) {
  const airBusyMs = await airQuiet()
  const loadAt = load()
  // --delay-jump: a take whose delay cannot jump is no take of it, so the run ends there (`fatal`).
  const jumped = JUMP ? { ms: JUMP.ms, atMs: JUMP.atMs, at: null, tookMs: null, error: null } : null
  let jumpTimer = null
  if (JUMP) {
    const failed = await JUMP.ready().then(() => { jumpReady = true; return null }, (e) => String(e))
    if (failed) return { outcome: 'harness: the delay could not be made ready to jump', fatal: `--delay-jump: ${failed}`, load: loadAt }
  }
  // The room's noise starts before the page (and so its mic) exists.
  const bed = BED ? await bedStart() : null
  const run = await setup(mic, !!sc.noWords, duckSet(set), sc.stt ?? null)
  const page = run.page
  const clock = audioClock(page)
  const filmed = args.video ? await film(page, takeCount === 1 ? args.video : args.video.replace(/(\.mp4)?$/, () => `-${sc.id}-${set}-${rep}.mp4`)) : null
  const { ev, until, phase: phaseNow, reach, phases, event: injectEvent } = pageTools(page)
  const sendsNow = async () => (await ev('window.__voiceSends?.length ?? 0')) ?? 0
  const logsReady = () => Promise.allSettled(run.pending)
  const voices = []
  const say = (level, phrase, named) => { const v = voice(level, phrase, named); voices.push(v); return v }

  let answerSince = Number.MAX_SAFE_INTEGER
  /** The holds of the answers read before the measured one (`since`: when that one began; before it has, all of them). */
  const holdsBefore = (since) => run.logs.filter((l) => l.t < since && l.text.startsWith('[voice] speaking ->') && l.data?.event === 'barge-in').length
  let answerAt = null
  let voiceRec = null
  const result = { mic, set, scenario: sc.id, answer: ANSWER_ID, rep, cue: CUE, leak: MUTED ? 0 : sc.leak, muted: MUTED, answerGain: ANSWER_GAIN, portA: PORT_A, bed: BED, file: sc.file ?? null, voice: sc.voice, phrase: sc.phrase ?? 'flow', what: sc.what, airBusyMs, at: new Date().toISOString(), load: loadAt, cpus: os.cpus().length, onsetMs: ONSET_MS }
  const save = async (outcome, more = {}) => {
    await Promise.allSettled(voices.map((v) => v.done))
    await logsReady()
    const all = await phases()
    const t0 = all[0]?.t ?? 0
    Object.assign(result, { outcome, ...more, micVolAfter: null, cuts: run.cuts, pieces: run.speaks.length, piecesMs: run.speaks.reduce((a, x) => a + x.ms, 0),
      micGiven: await ev('window.__mic'), webdriver: await ev('navigator.webdriver'),
      phases: all.map((p) => `${p.t - t0}:${p.phase}`), logs: run.logs.map((l) => ({ at: l.t - t0, text: l.text, data: l.data })) })
    const series = (await ev('window.__micRms ?? []')) ?? []
    const listeningAt = all.find((p) => p.phase === 'listening')?.t ?? 0
    const opening = series.filter((r) => r[0] >= listeningAt && r[0] < listeningAt + 3000)
    const firstOver = opening.find((r) => r[1] > 0.012)
    result.openMicPeak = opening.length ? Math.max(...opening.map((r) => r[1])) : null
    result.openMicFirstOver012Ms = firstOver ? firstOver[0] - listeningAt : null
    const stat = (rows) => { let streak = 0, run12 = 0; for (const x of rows) { streak = x > 0.012 ? streak + 1 : 0; run12 = Math.max(run12, streak) } return { samples: rows.length, over12: rows.filter((x) => x > 0.012).length, over6: rows.filter((x) => x > 0.006).length, run12, max: rows.length ? Math.max(...rows) : 0 } }
    const rms = (rows) => rows.length ? Math.round(Math.sqrt(rows.reduce((a, x) => a + x * x, 0) / rows.length) * 10000) / 10000 : null
    // Each take that held the answer (listening right after speaking, with something after it).
    const held = all.flatMap((p, i) => {
      const next = all[i + 1]
      if (p.phase !== 'listening' || all[i - 1]?.phase !== 'speaking' || !next) return []
      const rows = series.filter((r) => r[0] >= p.t && r[0] < next.t).map((r) => r[1])
      const then = all[i + 2]
      return [{ atMs: p.t - t0, ms: next.t - p.t, to: next.phase, thenMs: next.phase === 'transcribing' && then ? then.t - next.t : null, then: next.phase === 'transcribing' ? then?.phase ?? null : null, ...stat(rows), rows: rows.map((x) => Math.round(x * 1000)) }]
    })
    result.heldTakes = held
    const dipLines = run.logs.filter((l) => l.text.startsWith('[voice] speaking ->')).map((l) => ({ t: l.t, duck: l.data?.duck }))
    const sumDips = (ls) => ls.some((l) => l.duck) ? { dips: ls.reduce((a, l) => a + (l.duck?.dips ?? 0), 0), ms: ls.reduce((a, l) => a + (l.duck?.ms ?? 0), 0) } : null
    result.duckAll = sumDips(dipLines)
    result.duckAnswer = sumDips(dipLines.filter((l) => l.t >= answerSince))
    result.speakingMs = all.reduce((a, p, i) => a + (p.phase === 'speaking' && p.t >= answerSince - 1500 ? (all[i + 1]?.t ?? Date.now()) - p.t : 0), 0)
    result.early = run.logs.filter((l) => l.text.startsWith('[voice] speaking ->')).at(-1)?.data?.early ?? null
    // When the person's sound reached the mic: from the room's own start of the file
    // where it is known, else from the call. `answerResidual`: the mic's RMS under the answer in the
    // second before that (nobody talking: seconds 1 to 3 of the answer). `voiceMic`: the mic while the file sounded.
    const personAt = voiceRec ? (voiceRec.startEpoch ? voiceRec.startEpoch + START_TO_MIC_MS : voiceRec.t + ONSET_MS) : null
    const win = (from, to) => series.filter((r) => r[0] >= from && r[0] < to).map((r) => r[1])
    if (answerAt !== null) {
      const rows = personAt !== null ? win(personAt - 1100, personAt - 100) : win(answerAt + 1000, answerAt + 3000)
      result.answerResidual = rms(rows)
      result.answerResidualMax = rows.length ? Math.max(...rows) : null
      result.answerResidualSamples = rows.length
    } else result.answerResidual = null
    if (personAt !== null && voiceRec.ms) {
      const rows = win(personAt - 100, personAt + voiceRec.ms + 300)
      result.voiceMic = { file: voiceRec.file, fileMs: voiceRec.ms, callAt: voiceRec.t - t0, startAt: voiceRec.startEpoch ? voiceRec.startEpoch - t0 : null, personAt: personAt - t0, ...stat(rows), rms: rms(rows), rows: rows.map((x) => Math.round(x * 1000)) }
    }
    // With the stop word on: the loop's gain as the page sees it, and the clips its listener cut (stop-probe.mjs).
    // Not in a take that broke off on a text with no speech file: `speech()` would throw here again.
    if (STOP_WORD && answerAt !== null && !run.fatal) result.rawMicAnswer = loopGain(series, answerAt, run.speaks.filter((x) => x.t >= answerAt - 50).map((x) => ({ ms: x.ms, wav: speech(x.text).wav })))
    result.listenerClips = ((await ev('window.__listenerClips')) ?? []).map((c) => ({ at: c.t - t0, lagMs: c.lagMs, ms: c.ms, behindMs: c.behindMs }))
    // The page's own count of its audio falling behind the clock: each fall its worker told.
    result.listenerFalls = ((await ev('window.__listenerFalls')) ?? []).map((c) => ({ at: c.t - t0, behindMs: c.behindMs }))
    // How far the audio fell behind the clock under the answer: up to the voice that is said over it; in a
    // control, which has none (or only a noise), over the whole answer, by the 6 s of it that lost the most.
    await clock.stop()
    if (answerAt !== null) {
      const end = all.filter((p, i) => p.t > answerAt && all[i - 1]?.phase === 'speaking').at(-1)?.t ?? Date.now()
      const control = sc.voice === 'none' || !!sc.noWords
      const to = control ? end : personAt ?? end
      const how = control ? { windowMs: CONTROL_WINDOW_MS } : {}
      const lost = clock.lost(answerAt, to, how), capture = clock.capture(answerAt, to, how)
      result.audioLostMs = lost.ms
      result.audioFalls = lost.falls.map((f) => ({ at: f.at - t0, ms: f.ms }))
      result.captureLostMs = capture?.droppedMs ?? null
      // `span`: what was judged (ms of the take); `read`: where the clock's samples began against its start and
      // ended against its end (under 0 is before); `window`: in a control, the 6 s that lost the most.
      result.audioClock = { samples: lost.samples, span: [answerAt - t0, to - t0], read: lost.read, window: lost.window?.map((t) => t - t0) ?? null, contexts: lost.contexts, capture }
    }
    if (DUMP) result.streams = await saveStreams(ev, path.join(OUT, 'streams', `${sc.id}-${set}-${rep}`), t0).catch((e) => ({ error: String(e) }))
    if (STOP_WORD) result.contexts = await soundContexts(page)
    // The Linux loop: the delay moved on purpose (--delay-jump), and what its delayed path did by itself in this take.
    if (jumped) result.delayJump = { ...jumped, at: jumped.at === null ? null : jumped.at - t0, intoAnswerMs: jumped.at === null || answerAt === null ? null : jumped.at - answerAt }
    result.loopEvents = loopEvents(t0, Date.now())?.map((e) => ({ ...e, at: e.at - t0 })) ?? null
    result.voiceError = voices.map((v) => v.error).filter(Boolean)
    result.guard = await ev('window.__loopGuard')
    result.transcribed = run.transcribed
    result.stopClips = run.stopClips.map((c) => ({ at: c.at - t0, ms: c.ms, text: c.text, n: c.n, language: c.language, asked: c.asked }))
    // For the one who reads the kept clips afterwards: the take's own start, and that the page got no words for them.
    result.t0 = t0
    if (DEFER) result.sttDeferred = true
    result.unreadClips = run.unreadClips
    result.stopWordLogs = run.logs.filter((l) => /stop word/.test(l.text)).map((l) => ({ at: l.t - t0, text: l.text, data: l.data ?? null }))
    result.cuts = run.cuts
    result.sentTexts = await ev('(window.__voiceSends ?? []).map((x) => typeof x?.message === "string" ? x.message : typeof x?.text === "string" ? x.text : null)')
    result.errors = run.errors
    result.answerAtMs = answerAt === null ? null : answerAt - t0
    result.speaks = run.speaks.map((x) => ({ at: x.t - t0, ms: x.ms, hash: x.hash }))
    result.loadAfter = load()
    result.spoiled = spoiledWhy(result, { stopWord: STOP_WORD })
    fs.appendFileSync(path.join(OUT, 'held.txt'), [`${mic} ${set} ${sc.id} #${rep}: ${outcome}; heardAfterMs ${more.heardAfterMs ?? null}; residual ${result.answerResidual}; early ${JSON.stringify(result.early)}`,
      ...held.map((h) => `  held ${h.ms} ms -> ${h.to}${h.then ? ` (${h.thenMs} ms) -> ${h.then}` : ''}; samples ${h.samples}, over 0.012: ${h.over12} (longest run ${h.run12}), over 0.006: ${h.over6}, max ${h.max}; x1000: ${h.rows.join(' ')}`)].join('\n') + '\n')
    fs.writeFileSync(path.join(OUT, `series-${mic}-${set}-${sc.id}-${rep}.json`), JSON.stringify({ t0, speaks: run.speaks.map((x) => ({ at: x.t - t0, ms: x.ms })), rows: series.map((r) => [r[0] - t0, r[1]]) }))
    result.micSeries = series.map((r) => [r[0] - t0, r[1]])
    fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify(result) + '\n')
    return result
  }

  try {
    // openVoice
    await page.goto(`${APP}/sessions?id=${MOCK_SESSION_ID}`)
    if (!(await until('window.__capturedWs && window.__capturedWs.readyState === WebSocket.OPEN', 30_000))) return await save('setup: the socket never opened')
    if (!(await until('(window.__mockStreamSubscribed ?? 0) > 0', 15_000))) return await save('setup: the panel never subscribed to the stream')
    const ENTRY = `document.querySelector('.session-panel[data-session-id="${MOCK_SESSION_ID}"] [data-testid="voice-talk-entry"]')`
    if (!(await until(`${ENTRY} && !${ENTRY}.disabled`, 30_000))) return await save('setup: no voice entry button')
    await page.evaluate(`${ENTRY}.click()`)
    if (!(await reach('listening', 30_000))) return await save(`setup: voice mode did not open (${await phaseNow()})`)
    clock.start()

    /** The person says something and stops: it is sent, and the session works (phase `waiting`). */
    const firstRound = async () => {
      await sleep(1500)
      const v = say('near')
      const ok = await reach('waiting', 25_000)
      const all = await phases()
      const transcribing = all.find((p) => p.phase === 'transcribing' && p.t >= v.t)
      return { ok, heardAfterMs: transcribing ? transcribing.t - v.t - ONSET_MS : null }
    }
    const first = await firstRound()
    result.firstRoundHeardAfterMs = first.heardAfterMs
    if (!first.ok) return await save('setup: the first words were not heard and sent')
    run.firstSent = true
    // What is sent from here on is counted against the answer the person talks over (`sent`).
    let sendsBefore = await sendsNow()

    // Which answer of the conversation the take is about (`r-...-3rd`: the third), and each answer's words: every second one
    // begins with a sentence of its own, so no two in a row are the same text.
    const round = sc.round ?? (sc.second ? 2 : 1)
    const answerOf = (n) => (n % 2 === 0 ? `And one more thing. ${ANSWER}` : ANSWER)
    result.round = round
    /**
     * How an earlier answer of the take ended, by the page's own lines since `from`: the event it left `speaking` for good by (a
     * hold leaves it too, and reads on), or `stop-in-hold` (a stop word read while a sound held it lets it go with no such line). Null: not within `ms`.
     */
    const endedBy = async (from, ms) => {
      for (const until = Date.now() + ms; ; await sleep(250)) {
        await logsReady()
        const lines = run.logs.filter((l) => l.t >= from && l.text.startsWith('[voice] speaking ->'))
        const end = lines.find((l) => l.data?.event !== 'barge-in')
        const stop = run.logs.find((l) => l.t >= from && /a stop word was heard/.test(l.text))
        const let_go = !end && !!stop && lines.some((l) => l.t <= stop.t) && !run.logs.some((l) => l.t > stop.t && /^\[voice\] (transcribing|listening) -> speaking/.test(l.text))
        if (end || let_go) return { event: end?.data?.event ?? 'stop-in-hold', holds: lines.filter((l) => l.data?.event === 'barge-in').length, stopAt: stop?.t ?? null }
        if (Date.now() > until || run.fatal) return null
      }
    }
    result.answers = []
    for (let n = 1; n < round; n++) {
      // An earlier answer, read to its end with nobody talking (`r-...-each`: the word is said 1 s into it too, after a wait like the measured answer's); then the person asks again.
      const from = Date.now(), cutsBefore = run.cuts, first = run.speaks.length
      let said = null
      if (sc.each) {
        run.onSpeak = (index) => { if (index === first) setTimeout(() => { said = say(sc.voice, sc.phrase, sc.file) }, sc.atMs ?? 0) }
        if (CUE) await sleep(CUE_WAIT_MS)
      }
      await injectEvent('session:result', { sessionId: MOCK_SESSION_ID, result: answerOf(n) })
      if (!(await reach('speaking', 20_000))) return await save(`setup: answer ${n} was never read`)
      const end = await endedBy(from, 60_000)
      run.onSpeak = null
      if (!end) return await save(`setup: answer ${n} was not read to its end`)
      if (n === 1) result.firstAnswerEvent = run.logs.find((l) => l.text.startsWith('[voice] speaking ->'))?.data?.event
      const onset = said === null ? null : said.startEpoch ? said.startEpoch + START_TO_MIC_MS : said.t + ONSET_MS
      result.answers.push({ n, event: end.event, holds: end.holds, cuts: run.cuts - cutsBefore, said: said !== null, stopWordAfterMs: end.stopAt !== null && onset !== null ? end.stopAt - onset : null })
      // With nobody talking, an earlier answer that did not read to its end was stopped: the take's false stop (heard-runs.mjs `stopped`).
      if (!sc.each && end.event !== 'speech-done') return await save(`setup: answer ${n} stopped (${end.event})`, { stoppedBefore: n })
      if (!(await reach('listening', 10_000))) return await save(`setup: no listening after answer ${n}`)
      const again = await firstRound()
      if (!again.ok) return await save(`setup: question ${n + 1} was not heard and sent`)
      sendsBefore = await sendsNow()
    }
    // An answer: read aloud into the loop device, which the mic hears at unity.
    const before = run.speaks.length
    run.onSpeak = (index) => {
      if (index !== before) return
      answerAt = Date.now()
      if (sc.voice !== 'none') setTimeout(() => { voiceRec = say(sc.voice, sc.phrase, sc.file) }, sc.atMs ?? 0)
      if (JUMP) jumpTimer = setTimeout(() => { jumped.at = Date.now(); JUMP.jump().then(() => { jumped.tookMs = Date.now() - jumped.at }, (e) => { jumped.error = String(e) }) }, JUMP.atMs)
    }
    // The cue of this wait only: a later answer's take had a wait before each earlier answer too.
    const waitFrom = Date.now()
    const cueNotes = async () => ((await ev('window.__cueNotes')) ?? []).filter((t) => t >= waitFrom)
    if (CUE) {
      await sleep(CUE_WAIT_MS)
      // How long before the answer was handed to the page each note began: about a second, as in real use (cueWrong).
      result.cueNotesBeforeMs = (await cueNotes()).map((t) => Date.now() - t)
      const wrong = cueWrong(true, result.cueNotesBeforeMs)
      if (wrong) return await save(`setup: ${wrong}`)
    }
    const injectedAt = Date.now()
    await injectEvent('session:result', { sessionId: MOCK_SESSION_ID, result: answerOf(round) })
    if (!(await reach('speaking', 20_000))) return await save('setup: the answer was never read')
    // A take made with --no-cue is one in which no cue sounded (cueWrong).
    if (!CUE) {
      const wrong = cueWrong(false, await cueNotes())
      if (wrong) return await save(`setup: ${wrong}`)
    }
    // Half a second before now, or before the page's own time of `speaking` where the wait came back late.
    const speakingT = (await phases()).filter((p) => p.phase === 'speaking' && p.t >= injectedAt - 50).at(-1)?.t ?? Date.now()
    const since = Math.min(Date.now(), speakingT + 300) - 500
    answerSince = since
    const left = () => run.logs.filter((l) => l.t >= since && l.text.startsWith('[voice] speaking ->'))
    const eventOf = (l) => l.data?.event ?? null
    /** The page said it heard a stop word in this take, and the held answer did not go on after it. */
    const stopInHold = () => {
      const stop = run.logs.find((l) => l.t >= since && /a stop word was heard/.test(l.text))
      return !!stop && left().some((l) => eventOf(l) === 'barge-in' && l.t <= stop.t) && !run.logs.some((l) => l.t > stop.t && /^\[voice\] (transcribing|listening) -> speaking/.test(l.text))
    }
    const over = async () => {
      await logsReady()
      if (left().some((l) => eventOf(l) !== 'barge-in')) return true
      // A stop word read while a sound holds the answer lets that answer go and leaves the page listening: no phase is left.
      if (stopInHold()) return true
      const seen = await phases()
      const i = seen.findIndex((p) => p.phase === 'speaking' && p.t >= since - 1500)
      return i >= 0 && seen.slice(i + 1).some((p) => p.phase === 'waiting' || p.phase === 'paused')
    }
    const deadline = Date.now() + 90_000
    while (!(await over()) && Date.now() < deadline && !run.fatal) await sleep(250)
    const settled = await over()
    await sleep(1500)
    await logsReady()
    const all = await phases()
    const speakingAt = all.find((p) => p.phase === 'speaking' && p.t >= since - 1000)?.t ?? all.filter((p) => p.phase === 'speaking').at(-1).t
    const after = all.find((p) => p.t > speakingAt)
    const lefts = left()
    const firstLeft = lefts[0]
    const event = firstLeft ? eventOf(firstLeft) : null
    const echo = firstLeft?.data?.echo ?? null
    const holds = lefts.filter((l) => eventOf(l) === 'barge-in').length
    const resumes = run.logs.filter((l) => l.t >= since && /^\[voice\] (transcribing|listening) -> speaking/.test(l.text)).length
    const sent = (await sendsNow()) - sendsBefore
    const readToEnd = lefts.some((l) => eventOf(l) === 'speech-done')
    const end = await phaseNow()
    const spokeMs = after ? after.t - (answerAt ?? speakingAt) : null
    const more = { event, echo, to: after?.phase ?? null, spokeMs, holds, holdsBefore: holdsBefore(since), resumes, sent, readToEnd, endPhase: end, lastEvent: lefts.length ? eventOf(lefts.at(-1)) : null, stopInHold: stopInHold(),
      voiceOnsetAtMs: voiceRec === null || answerAt === null ? null : voiceRec.t + ONSET_MS - answerAt }
    // A take that ended fatally was not waited out: how its answer ended is not known (answerEnd), and it is no test (`harness`, spoiledWhy).
    if (!settled) return await save(run.fatal ? `harness: the take ended fatally (${String(run.fatal).slice(0, 120)})` : 'not over after 90 s', run.fatal ? { ...more, ...answerEnd(lefts.map(eventOf)) } : more)
    const then = holds === 0 ? '' : more.stopInHold ? ', then a stop word let the held answer go' : sent > 0 ? ', words sent' : readToEnd ? `, then read on to its end (${resumes} resume${resumes === 1 ? '' : 's'})` : `, then ${end}`
    if (sc.voice === 'none') return await save(event === 'speech-done' ? 'read to its end' : `stopped itself (${event})${then}`, more)
    const onset = voiceRec === null ? null : voiceRec.t + ONSET_MS
    const heardAfterMs = onset === null || !after ? null : after.t - onset
    // `heardAfterMs` is when the answer first left `speaking`, which a talk-over hold does too, a fifth of a second
    // after any loud sound. When the stop word itself was read is the page's own line of it, and what ended the
    // take is said apart: the stop word alone, the stop word after a hold, or a hold with no stop word read.
    const stopLine = run.logs.find((l) => l.t >= since && /a stop word was heard/.test(l.text))
    more.stopWordAfterMs = stopLine && onset !== null ? stopLine.t - onset : null
    more.endedBy = stopLine && (more.lastEvent === 'stop-word' || more.stopInHold) ? (holds > 0 ? 'stop-word-after-hold' : 'stop-word') : holds > 0 ? 'hold' : null
    const outcome = event !== 'barge-in' ? `not heard (${event})` : heardAfterMs !== null && heardAfterMs < 0 ? `stopped itself before the sound${then}` : `heard: the reading stopped${then}`
    return await save(outcome, { ...more, heardAfterMs })
  } catch (e) {
    run.errors.push(`harness: ${e?.stack ?? e}`)
    // What the page had said of the measured answer by then goes with the broken take, so a stop or a hold in it is still counted (answerEnd).
    const partial = { ...answerEnd(run.logs.filter((l) => l.t >= answerSince && l.text.startsWith('[voice] speaking ->')).map((l) => l.data?.event ?? null)), holdsBefore: holdsBefore(answerSince) }
    // The same object either way: `fatal` is put on it below.
    return await save(`harness error: ${String(e).slice(0, 200)}`, partial).catch(() => Object.assign(result, { outcome: `harness error: ${e}`, ...partial, cuts: run.cuts, pieces: run.speaks.length }))
  } finally {
    // Not in the next take: the jump of a take that ended before its time.
    clearTimeout(jumpTimer)
    await clock.stop()
    if (filmed) console.log(`video: ${JSON.stringify(await filmed.stop().catch((e) => ({ error: String(e) })))}`)
    run.off()
    result.fatal = run.fatal ?? (jumped?.error ? `--delay-jump: ${jumped.error}` : null)
    try { await A.send('Target.closeTarget', { targetId: page.targetId }) } catch { /* gone */ }
    if (livePage === page) livePage = null
    // The room's noise ends after the take (the page and its mic are gone).
    if (bed) await bedStop().catch(() => {})
    if (JUMP) { await JUMP.back().catch(() => {}); jumpReady = false }
  }
}

const reps = Number(args.reps ?? 2)
const sets = (args.sets ?? 'off').split(',')
if (args.walk) {
  const done = await walk({ setup: () => setup('fix', false, duckSet(sets[0]), null), voice, film: (page) => (args.video ? film(page, args.video) : null), sleep, airQuiet, bed: BED ? { start: bedStart, stop: bedStop } : null, app: APP, session: MOCK_SESSION_ID, answer: ANSWER, out: OUT, stopWord: STOP_WORD, deferred: DEFER, muted: MUTED, load, clock: audioClock })
  console.log(`the walk ${done.ok ? 'went through' : 'did NOT go through'}${done.spoiled ? ` (${done.spoiled})` : ''}: ${path.join(OUT, 'walk.json')}${done.video ? `; video ${JSON.stringify(done.video)}` : ''}; load ${done.load}; audio lost before the lone stop ${done.audioLostMs ?? null} ms; guard ${JSON.stringify(done.guard)}`)
  await finish(done.ok ? 0 : 3)
}
/** Scenario id -> its number of takes (`id:n`, else --reps). */
const takes = new Map((args.scenarios ?? 'a,b').split(',').map((x) => { const [id, n] = x.split(':'); return [id, n === undefined ? reps : Number(n)] }))
const wanted = [...takes.keys()]
for (const id of wanted) {
  const sc = SCENARIOS.find((s) => s.id === id)
  if (!sc) throw new Error(`there is no scenario ${id}`)
  if (sc.leak === 0 && !MUTED) throw new Error(`scenario ${id} is the answer not reaching the mic: it needs --muted`)
  // With headphones the loop device is digitally silent between sounds, which no microphone is: the stop
  // word's listener takes a mic of exact zeros for one that has not begun, and never starts. The room's bed makes it a mic.
  if (sc.leak === 0 && sc.phrase?.startsWith('stop') && !BED) throw new Error(`scenario ${id} is a lone stop with headphones: it needs --bed as well (a silent loop device is not a microphone)`)
}
const maxReps = Math.max(...takes.values())
const takeCount = sets.length * [...takes.values()].reduce((a, n) => a + n, 0)
/** Extra takes spent per scenario and setting on takes the canceller (or the setup) spoiled: two at most. */
const extra = new Map()
let stop = null
/** Set when the loop guard ended the run: its takes are then no evidence. */
let guardBroke = false
/** The takes of this run, for --runs; `spoiled` says why one is no test of the rules. */
const taken = []
outer: for (let rep = 0; rep < maxReps; rep++) for (const sc of SCENARIOS.filter((s) => wanted.includes(s.id) && rep < takes.get(s.id))) for (const set of sets) {
  for (let again = 0; ; again++) {
    const label = again ? `${rep}r${again}` : String(rep)
    // The isolated server ends itself (its idle timer, its owner, a full disk): a run against none is no run.
    const up = await fetch(`${APP}/api/config`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.ok, () => false)
    if (!up) { stop = `the isolated server on ${APP} does not answer`; break outer }
    const t = Date.now()
    const r = await Promise.race([takeOne('fix', set, sc, label), sleep(240_000).then(() => ({ outcome: 'harness: the take did not end in 240 s', hung: true }))])
    const g = r.guard
    // With the stop word on, the mic series is the second, unprocessed stream: always high, and no sign of the canceller.
    const aecFailed = !STOP_WORD && typeof r.answerResidual === 'number' && r.answerResidual > 0.01
    const setupFailed = /^(setup|harness)/.test(r.outcome ?? '')
    const spoiled = spoiledWhy(r, { stopWord: STOP_WORD })
    console.log(`${new Date().toISOString().slice(11, 19)} ${set} ${sc.id} #${label}: ${r.outcome}; heardAfterMs ${r.heardAfterMs ?? null}; sent ${r.sent ?? null}; residual ${r.answerResidual ?? null}${aecFailed ? ' (CANCELLER DID NOT WORK)' : ''}; pieces ${r.pieces ?? null}; load ${r.load}; audio lost ${r.audioLostMs ?? null} ms (capture ${r.captureLostMs ?? null}); guard ${JSON.stringify(g ? { onLoop: g.onLoop, failed: g.failed, refusedMics: g.refusedMics, speech: g.speech, mics: g.mics } : null)}; ${Math.round((Date.now() - t) / 1000)} s${r.errors?.length ? `; errors ${JSON.stringify(r.errors).slice(0, 300)}` : ''}${spoiled ? `; LEFT OUT: ${spoiled}` : ''}`)
    // A take that hung, or ended the run, is still a take: it is named among those left out (what its answer did is not known for one that hung).
    if (r.hung) fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ mic: 'fix', set, scenario: sc.id, answer: ANSWER_ID, rep: label, cue: CUE, muted: MUTED, bed: BED, phrase: sc.phrase ?? 'flow', at: new Date().toISOString(), ...r, spoiled }) + '\n')
    if (r.hung || r.fatal) taken.push({ mic: 'fix', set, scenario: sc.id, answer: ANSWER_ID, cue: CUE, muted: MUTED, bed: BED, phrase: sc.phrase ?? 'flow', ...r, rep: label, spoiled })
    if (r.hung) { stop = 'a take hung'; break outer }
    if (r.fatal) { stop = r.fatal; break outer }
    // A take that never got to its page has no guard to read; any other is judged by it.
    const broke = g || !setupFailed ? guardBroken(g, { muted: MUTED, pieces: r.pieces ?? 0 }) : null
    if (broke) { guardBroke = true; stop = broke; break outer }
    taken.push({ ...r, spoiled })
    if (!(aecFailed || setupFailed) || COLLECT) break
    const key = `${sc.id}/${set}`
    if ((extra.get(key) ?? 0) >= 2) break
    extra.set(key, (extra.get(key) ?? 0) + 1)
  }
}
if (stop) { console.log(`STOPPED: ${stop}`); fs.appendFileSync(path.join(OUT, 'STOPPED.txt'), `${new Date().toISOString()} ${stop}\n`) }
if (args.runs && guardBroke) console.log(`${args.runs} is not written: the loop guard ended the run`)
else if (args.runs) {
  const record = heardRuns(taken, { commit: args.commit, date: new Date().toISOString().slice(0, 10), stopWord: STOP_WORD, muted: MUTED, gain: ANSWER_GAIN, bed: BED, cue: CUE, endedEarly: !!stop })
  fs.mkdirSync(path.dirname(path.resolve(args.runs)), { recursive: true })
  fs.writeFileSync(args.runs, `${JSON.stringify(record, null, 2)}\n`)
  for (const run of record.runs) console.log(`${run.said ? 'said' : 'control'}: ${run.heard} of ${run.takes}: ${run.what}${run.takes < RECORD_TAKES ? ` (the record needs ${RECORD_TAKES} takes)` : ''}`)
  console.log(`runs written to ${args.runs}`)
}
for (const line of summary(taken)) console.log(line)
console.log(`done; load ${load()}`)
await finish(stop ? 3 : 0)
