// Records one page of the harness as an MP4 (--video): the page is photographed a few times a second
// (Page.captureScreenshot) and the pictures are piped to ffmpeg. Nothing is injected into the page.
// Why photographs and not Chrome's screencast: a headless Chrome sends screencast frames in the size of
// its own small window, not of the page's set size, and stops sending them for seconds at a time.
// The film's clock is this process's: `fps` times a second the newest picture is written, again where
// no newer one came, so the film keeps the take's time however slowly a busy machine encodes it.
// With `sound` (the loop's microphone as the sound server names it, VOICE_LOOP_SOURCE on Linux) what
// the microphone heard is recorded beside it and put under the picture.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'

const ended = (child) => new Promise((ok) => { if (child.exitCode !== null) ok(child.exitCode); else child.once('exit', (code) => ok(code)) })
const ffmpeg = (args, stdio) => spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio })

/** Is there an ffmpeg, and can it record from PulseAudio (the video's sound)? Null with none. Asked before a run starts. */
export function ffmpegFound() {
  const got = spawnSync('ffmpeg', ['-hide_banner', '-devices'], { encoding: 'utf8' })
  return got.error || got.status !== 0 ? null : { pulse: /^\s*D\S*\s+pulse\b/m.test(`${got.stdout}\n${got.stderr}`) }
}

/** The recordings that run now. A run that ends before their `stop()` (a hung take, a signal) ends them: no ffmpeg outlives it. */
const live = new Set()
export function endRecordings() { for (const end of [...live]) end() }
process.once('exit', endRecordings)

/**
 * `page`: a handle of cdp.mjs. Answers `stop()`, which ends the file and answers
 * `{ file, photos, photosMissed, ms, sound }`; `startedAt` is the wall clock of the first picture once there is one.
 */
export async function recordPage(page, file, { fps = 8, sound = null } = {}) {
  const video = sound ? `${file}.picture.mp4` : file
  const enc = ffmpeg(['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0',
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', video], ['pipe', 'ignore', 'inherit'])
  enc.stdin.on('error', () => {})
  const wav = `${file}.sound.wav`
  const mic = sound ? ffmpeg(['-f', 'pulse', '-i', sound, '-ac', '1', '-ar', '48000', wav], ['pipe', 'ignore', 'inherit']) : null
  mic?.stdin.on('error', () => {})
  const rec = { startedAt: null, photos: 0, missed: 0 }
  let last = null
  let written = 0
  let busy = false
  /** As many pictures as the time since the first one asks for: the newest one, again where nothing newer came. */
  const write = () => {
    if (!last || !enc.stdin.writable) return
    rec.startedAt ??= Date.now()
    for (const due = Math.floor((Date.now() - rec.startedAt) * fps / 1000) + 1; written < due; written++) enc.stdin.write(last)
  }
  const tick = setInterval(() => {
    write()
    if (busy) return
    busy = true
    // A photograph asked for while the page changes its address is never answered: it is given up after a second.
    Promise.race([page.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }), new Promise((_, bad) => setTimeout(() => bad(new Error('no photograph')), 1000))])
      .then((shot) => { last = Buffer.from(shot.data, 'base64'); rec.photos++ }, () => { rec.missed++ })
      .finally(() => { busy = false })
  }, Math.round(1000 / fps))
  const end = () => {
    live.delete(end)
    clearInterval(tick)
    try { enc.stdin.end() } catch { /* closed */ }
    for (const child of [enc, mic]) if (child && child.exitCode === null) child.kill('SIGINT')
  }
  live.add(end)
  rec.stop = async () => {
    live.delete(end)
    clearInterval(tick)
    write()
    const endedAt = Date.now()
    enc.stdin.end()
    mic?.stdin.write('q')
    // One that does not end when asked is interrupted (it is this process's own child).
    const slow = mic ? setTimeout(() => mic.kill('SIGINT'), 3000) : null
    mic?.once('exit', () => clearTimeout(slow))
    const codes = await Promise.all([ended(enc), mic ? ended(mic) : 0])
    const out = { file, photos: rec.photos, photosMissed: rec.missed, ms: rec.startedAt ? endedAt - rec.startedAt : 0, sound: null, error: codes[0] ? `ffmpeg ended with ${codes[0]}` : null }
    if (!mic) return out
    // The sound file ends when it was told to; from its length, where it began against the first picture.
    const bytes = fs.existsSync(wav) ? fs.statSync(wav).size - 44 : 0
    if (bytes <= 0 || !rec.startedAt || codes[0]) { fs.renameSync(video, file); return { ...out, sound: 'no sound was recorded' } }
    const lead = (endedAt - bytes / 96 - rec.startedAt) / 1000
    const mux = ffmpeg(['-i', video, '-itsoffset', lead.toFixed(3), '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', file], ['ignore', 'ignore', 'inherit'])
    if (await ended(mux)) { fs.renameSync(video, file); return { ...out, sound: 'the sound could not be put under the picture' } }
    fs.rmSync(video, { force: true })
    return { ...out, sound: wav }
  }
  return rec
}
