// How far a page's audio fell behind the clock, read from outside the page: the clocks of its sound
// contexts against the page's own clock (the render side), and what the browser counts for its
// microphone tracks (the capture side). Both are read through the debugger about twenty times a second.
// For that the page keeps two lists (`clockScript`): each sound context it makes and each microphone
// track it is given. Nothing they do is changed and no sound of the page takes another way.
// The lists are there because the other way to find those objects, the debugger's search of the page's
// memory, holds the page's own thread for about a second each time it is asked (measured: 0.8 s on an
// idle machine, 2.4 s and more on a busy one), and it would have to be asked while the answer is read.

/** A take whose audio fell this far behind the clock (ms) before the person's sound is no test of the page. */
export const AUDIO_LOST_LIMIT_MS = 20
/** The last samples have too little after them to say whether a wait was made good: not judged. */
const MARGIN = 10
/** How far (ms) the samples may begin after a span's start, or end before its end, and still speak for it. */
const SLACK_MS = 100
/** The same for the tracks' numbers, which are read every fifth time. */
const TRACK_SLACK_MS = 400
const round = (x) => Math.round(x * 10) / 10

/**
 * Runs in the page before its own scripts, after the harness's own (page-scripts.mjs, whose microphone
 * meter is so left out): lists every sound context the page makes and every microphone track it gets.
 */
export const clockScript = `(() => {
  const w = window, list = (w.__clock = { contexts: [], tracks: [] })
  const Ctx = w.AudioContext
  if (Ctx) {
    const Listed = class extends Ctx { constructor(...a) { super(...a); list.contexts.push(this) } }
    w.AudioContext = Listed
    w.webkitAudioContext = Listed
  }
  const md = navigator.mediaDevices
  if (!md) return
  const orig = md.getUserMedia.bind(md)
  md.getUserMedia = async (c) => { const s = await orig(c); for (const t of s.getAudioTracks()) list.tracks.push(t); return s }
})()`

const read = (withTracks) => `(() => {
  const k = window.__clock
  if (!k) return null
  const row = [performance.timeOrigin + performance.now(), k.contexts.map((c) => (c.state === 'running' ? c.currentTime : null))]
  ${withTracks ? "row.push(k.tracks.map((t) => { const s = t.readyState === 'live' ? t.stats : null; return s && typeof s.totalFramesDuration === 'number' ? [s.totalFramesDuration, s.deliveredFramesDuration, s.latency] : null }))" : ''}
  return row
})()`
const READ = read(false), READ_WITH_TRACKS = read(true)

/**
 * How far a clock of sound fell behind the wall clock for good between two times, where the points
 * reach over them (the callers see to that): `{ ms, falls, window }`, or null with too few points.
 * A point that comes later than its sound is long was held up; a wait the next points make good is not
 * counted (so a clock that moves in steps, or a reader that came late, counts nothing), one they never
 * make good is sound that was skipped or rendered late. `falls`: each one of `step` ms or more.
 * With `window` (ms) the answer is for the stretch of that length that lost the most, not for the whole.
 */
function fallen(points, from, to, { margin, step, window = null }) {
  const last = points.length - 1 - margin
  if (last < 1) return null
  const late = points.map((p) => p[0] - p[1])
  for (let k = late.length - 2; k >= 0; k--) late[k] = Math.min(late[k], late[k + 1])
  const index = (t) => { let i = 0; while (i < last && points[i + 1][0] <= t) i++; return i }
  let a = index(from), b = index(to)
  if (window !== null && points[b][0] - points[a][0] > window) {
    let most = -1
    const end = b
    for (let i = a, j = a; i <= end; i++) {
      if (j < i) j = i
      while (j < end && points[j + 1][0] <= points[i][0] + window) j++
      if (late[j] - late[i] > most) { most = late[j] - late[i]; a = i; b = j }
    }
  }
  const wall = (k) => Math.round(points[k][2] ?? points[k][0])
  const falls = []
  for (let k = a + 1; k <= b; k++) if (late[k] - late[k - 1] >= step) falls.push({ at: wall(k), ms: round(late[k] - late[k - 1]) })
  return { ms: round(late[b] - late[a]), falls, window: [wall(a), wall(b)] }
}

/**
 * `fallen` for points of any clock of sound: rows [wall time ms, sound so far ms] (a third number, where
 * there is one, is the time a fall is listed at). Null where the points do not reach over the whole
 * span, within `slack` ms at either end: a clock that was not read there has not kept time there, and
 * a number for it would read as "nothing was lost".
 */
export function lostBetween(points, from, to, { margin = MARGIN, step = 3, slack = SLACK_MS, window = null } = {}) {
  const last = points.length - 1 - margin
  if (last < 1 || points[0][0] > from + slack || points[last][0] < to - slack) return null
  const got = fallen(points, from, to, { margin, step, window })
  return got && { ms: got.ms, falls: got.falls }
}

/**
 * Why the audio under a span is no test of the page, from the two sides read over it (`lost()` and
 * `capture()` below, or their numbers kept in a result), or null. A side that was not read is no clean
 * side. `capture` null: a browser that counts nothing for its tracks, which spoils nothing.
 */
export function clockSpoiled(lostMs, capture) {
  if (typeof lostMs !== 'number' || (capture && typeof capture.droppedMs !== 'number')) return 'the audio clock was not read'
  const ms = Math.max(lostMs, capture?.droppedMs ?? 0)
  return ms >= AUDIO_LOST_LIMIT_MS ? `the audio fell behind the clock by ${Math.round(ms)} ms` : null
}

/**
 * Reads the clocks of `page` (a handle of cdp.mjs, with `clockScript` installed) every `everyMs`, from
 * `start()` to `stop()`.
 */
export function audioClock(page, { everyMs = 50 } = {}) {
  let timer = null, busy = null, ticks = 0
  const rows = []
  const trackRows = []
  const tick = async () => {
    if (busy) return
    busy = page.send('Runtime.evaluate', { expression: ticks++ % 5 === 0 ? READ_WITH_TRACKS : READ, returnByValue: true }).then((r) => {
      const row = r.result?.value
      if (!Array.isArray(row)) return
      rows.push([row[0], row[1]])
      if (row[2]) trackRows.push([row[0], row[2]])
    }, () => {}).finally(() => { busy = null })
    await busy
  }
  /** One context's clock as points; a time it was not running is taken out, so its clock goes on where it stopped. */
  const points = (k) => {
    const out = []
    let off = 0, gap = false, prev = null
    for (const [t, times] of rows) {
      const c = times[k]
      if (c === null || c === undefined) { gap = prev !== null; continue }
      if (gap && prev) off += (t - c * 1000) - (prev[0] - prev[1] * 1000)
      gap = false; prev = [t, c]
      out.push([t - off, c * 1000, t])
    }
    return out
  }
  /** Where the samples begin against a span's start and where they end against its end (ms; under 0 is before). */
  const reach = (all, from, to, margin) => ({ firstMs: all.length ? round(all[0][0] - from) : null, lastMs: all.length > margin ? round(all[all.length - 1 - margin][0] - to) : null })
  const reaches = (r, slack) => r.firstMs !== null && r.lastMs !== null && r.firstMs <= slack && r.lastMs >= -slack
  return {
    start: () => { timer ??= setInterval(tick, everyMs) },
    stop: async () => { clearInterval(timer); timer = null; await busy },
    /**
     * The render side between two times: `ms` is the most any context of the page fell behind, `falls` are
     * that context's, `contexts` has each one's number (null: it was not running there) and `read` says
     * where the samples began and ended against the span. `ms` is null where they do not reach over the
     * whole span, or no context of the page was read in it: such a span was not measured.
     * `windowMs`: each context is judged on its stretch of that length that lost the most (`window`: where it was).
     * With no times: over all that was read.
     */
    lost: (from, to, { windowMs = null } = {}) => {
      if (from === undefined) { from = rows[0]?.[0] ?? 0; to = rows[rows.length - 1 - MARGIN]?.[0] ?? from }
      const over = reach(rows, from, to, MARGIN)
      const whole = reaches(over, SLACK_MS)
      const n = Math.max(0, ...rows.map((r) => r[1].length))
      const each = []
      for (let k = 0; k < n; k++) {
        const p = points(k)
        const samples = p.filter((x) => x[2] >= from && x[2] <= to).length
        // The span in the context's own time line (stops taken out), found by the wall times kept beside it.
        const at = (t) => { let i = 0; while (i < p.length - 1 && p[i + 1][2] <= t) i++; return p[i][0] }
        const got = whole && samples ? fallen(p, at(from), at(to), { margin: MARGIN, step: 3, window: windowMs }) : null
        each.push({ ms: got?.ms ?? null, falls: got?.falls ?? [], window: got?.window ?? null, samples })
      }
      const worst = each.filter((c) => c.ms !== null).sort((x, y) => y.ms - x.ms)[0] ?? null
      return { ms: worst?.ms ?? null, falls: worst?.falls ?? [], window: windowMs === null ? null : worst?.window ?? null, contexts: each.map((c) => ({ ms: c.ms, samples: c.samples })), samples: rows.length, read: over }
    },
    /**
     * The capture side between two times, where the browser counts it (a track's `stats`): the sound the
     * microphone had and never delivered (`droppedMs`, the most of any track; null where the numbers do not
     * reach over the whole span) and each track's latency. With `windowMs`: over the stretch of that
     * length that dropped the most. Null where the browser gives no such numbers.
     */
    capture: (from, to, { windowMs = null } = {}) => {
      const n = Math.max(0, ...trackRows.map((r) => r[1].length))
      const tracks = []
      for (let k = 0; k < n; k++) {
        // [time, sound the microphone had and did not deliver so far, latency]
        const got = trackRows.filter((r) => r[1][k]).map((r) => [r[0], r[1][k][0] - r[1][k][1], r[1][k][2]])
        if (got.length < 2) continue
        let a = Math.max(0, got.findLastIndex((r) => r[0] <= from)), b = got.findIndex((r) => r[0] >= to)
        if (b < 0) b = got.length - 1
        const lat = got.slice(a, b + 1).map((r) => r[2]).filter((x) => typeof x === 'number')
        if (windowMs !== null && got[b][0] - got[a][0] > windowMs) {
          let most = -1
          const end = b
          for (let i = a, j = a; i <= end; i++) {
            if (j < i) j = i
            while (j < end && got[j + 1][0] <= got[i][0] + windowMs) j++
            if (got[j][1] - got[i][1] > most) { most = got[j][1] - got[i][1]; a = i; b = j }
          }
        }
        tracks.push({ droppedMs: round(got[b][1] - got[a][1]), latencyMs: lat.length ? [round(Math.min(...lat)), round(Math.max(...lat))] : null, samples: got.length })
      }
      if (!tracks.length) return null
      const over = reach(trackRows, from, to, 0)
      return { droppedMs: reaches(over, TRACK_SLACK_MS) ? Math.max(...tracks.map((t) => t.droppedMs)) : null, tracks, read: over }
    },
  }
}
