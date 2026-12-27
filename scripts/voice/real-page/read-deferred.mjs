// Reads the stop word's clips that a run only kept (run.sh --stt defer), on a machine that reaches a
// speech engine: each clip goes through a Walnut's draft route as the page would have sent it (its own
// fields go with it), one at a time, and the words are judged by the app's own rule for a stop phrase.
// It plays nothing and opens no microphone. The route keeps nothing; the header keeps the requests off
// the person's board.
//
//   bun read-deferred.mjs --clips <folder with clip-<n>.wav and log.jsonl> --walnut <url> [--only <n,n,...>]
//
// Writes <folder>/read.jsonl: one line per clip { n, atMs, text, stop, ms, error }. A clip already in
// it is not read again, so a run that broke off goes on where it was. `--only` reads just those clips.
// The clip run.sh sends before the first take (`preflight` in the log) is read and named, not counted.
// An answer with no words in it is no reading: it is asked for again, three times in all, then an error.
import fs from 'node:fs'
import path from 'node:path'
import { isStopPhrase } from '../../../web/src/voice/stop-word.ts'

const args = Object.fromEntries(process.argv.slice(2).flatMap((a, i, all) => (a.startsWith('--') ? [[a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '']] : [])))
const CLIPS = args.clips, WALNUT = (args.walnut ?? '').replace(/\/$/, '')
if (!CLIPS || !URL.canParse(WALNUT)) { console.error('usage: bun read-deferred.mjs --clips <folder> --walnut <url of an isolated Walnut with a speech engine> [--only <n,n,...>]'); process.exit(2) }
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
if (!fs.existsSync(path.join(CLIPS, 'log.jsonl'))) { console.error(`read-deferred: ${CLIPS} has no log.jsonl: not the clips folder of a run`); process.exit(2) }
const only = args.only ? new Set(args.only.split(',').map(Number)) : null
const out = path.join(CLIPS, 'read.jsonl')
const done = new Set(lines(out).filter((r) => !r.error).map((r) => r.n))
const kept = lines(path.join(CLIPS, 'log.jsonl')).filter((c) => (!only || only.has(c.n)) && !done.has(c.n))
/** The clip's words as the route gives them: a string, empty for a sound with no words. Anything else is no reading. */
async function words(c) {
  const wav = path.join(CLIPS, `clip-${String(c.n).padStart(4, '0')}.wav`)
  const res = await fetch(`${WALNUT}/api/v1/stt/draft`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-test-run': 'voice-real-page' }, signal: AbortSignal.timeout(240_000),
    body: JSON.stringify({ format: 'wav', ...(c.asked ?? {}), audio: fs.readFileSync(wav).toString('base64') }) })
  if (!res.ok) throw new Error(`the clip was not read (${res.status}: ${(await res.text()).slice(0, 200)})`)
  const got = await res.json()
  if (typeof got?.text !== 'string') throw new Error(`the answer has no text (${JSON.stringify(got).slice(0, 200)})`)
  return got.text.trim()
}
let stops = 0, failed = 0, takes = 0, first = null
for (const c of kept) {
  const t = Date.now()
  let text = null, error = null
  for (let tries = 1; tries <= 3 && text === null; tries++) {
    try { text = await words(c); error = null } catch (e) { error = String(e); if (tries < 3) await new Promise((r) => setTimeout(r, 2000)) }
  }
  const stop = text !== null && isStopPhrase(text)
  if (c.preflight) first = error ?? JSON.stringify(text)
  else { takes++; if (error) failed++; if (stop) stops++ }
  fs.appendFileSync(out, `${JSON.stringify({ n: c.n, atMs: c.atMs ?? null, text, stop, ms: Date.now() - t, error, ...(c.preflight ? { preflight: true } : {}) })}\n`)
}
console.log(`${takes} clips of takes read into ${out}: ${stops} read as a stop phrase, ${failed} not read${first === null ? '' : `; the clip sent before the first take (not counted) reads as ${first}`}${done.size ? `; ${done.size} were read before` : ''}`)
process.exit(failed ? 1 : 0)
