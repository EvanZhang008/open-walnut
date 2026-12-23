// The harness's side of the Linux loop (linux-loop.sh), found through VOICE_LOOP_FOLDER (its env.sh sets it):
// - `--delay-jump=<ms>@<s>`: <s> seconds into a take's answer the loop's delay grows by <ms>, on purpose
//   (a second, longer path is made ready before the take, and taken away after it);
// - what the sound server's log says of the delayed path during a take: a loopback that ran dry on a
//   busy machine moves the delay by itself, and a take is then no take with a steady delay.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const FOLDER = (process.env.VOICE_LOOP_FOLDER ?? '').trim()
const loop = (command, ...more) => new Promise((ok, bad) => execFile('bash', [path.join(import.meta.dirname, 'linux-loop.sh'), command, FOLDER, ...more], { timeout: 15_000 }, (err, out, errOut) => (err ? bad(new Error(`linux-loop.sh ${command}: ${String(errOut || err.message).trim()}`)) : ok(out.trim()))))

/** `spec`: `<ms>@<s>`. Answers null with no spec; else `ready()` before a take, `jump()` in it, `back()` after it. */
export function delayJump(spec) {
  if (spec === undefined) return null
  const m = /^(\d+)@(\d+(?:\.\d+)?)$/.exec(spec)
  if (!m || Number(m[1]) === 0) throw new Error(`--delay-jump=${spec}: <ms>@<s>, such as 5@6 (5 ms more, 6 s into the answer)`)
  if (!FOLDER) throw new Error('--delay-jump needs the Linux loop: VOICE_LOOP_FOLDER is not set (source the env.sh that linux-loop.sh start wrote)')
  return { ms: Number(m[1]), atMs: Math.round(Number(m[2]) * 1000), ready: () => loop('second', m[1]), jump: () => loop('jump'), back: () => loop('back') }
}

/** The delayed path's own events between two times (ms of the wall clock), from the sound server's log; null with no Linux loop. */
export function loopEvents(from, to) {
  if (!FOLDER) return null
  try {
    const started = Number(fs.readFileSync(path.join(FOLDER, 'started'), 'utf8')) * 1000
    return fs.readFileSync(path.join(FOLDER, 'pulse.log'), 'utf8').split('\n').flatMap((line) => {
      const hit = /^\(\s*([\d.]+)\|[^)]*\) \w: \[[^\]]*\] module-loopback\.c: (Could not peek into queue|Too many underruns.*|Dropping .*|Adding .*)$/.exec(line)
      const at = hit ? started + Number(hit[1]) * 1000 : null
      return at !== null && at >= from && at <= to ? [{ at: Math.round(at), what: hit[2] }] : []
    })
  } catch { return null }
}
