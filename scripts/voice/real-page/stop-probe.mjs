// What the harness reads of the stop word's listener from outside the app, with nothing added to the app:
// the clips its worker cuts with the delay it works on, and how loud the answer is in the unprocessed
// microphone against what the page plays.

/**
 * Runs in the page before its own scripts: notes each clip a worker hands over, with the delay (speaker
 * to microphone, ms) it was cut on.
 */
export const listenerScript = `(() => {
  const Orig = window.Worker
  window.__listenerClips = []
  window.Worker = class extends Orig {
    constructor(...a) { super(...a); this.addEventListener('message', (e) => { const d = e.data; if (d && d.clip && 'lagMs' in d) window.__listenerClips.push({ t: Math.round(performance.timeOrigin + performance.now()), lagMs: d.lagMs, ms: Math.round(d.clip.length / 16) }) }) }
  }
})()`

/**
 * The loop's gain as the page sees it: the answer's level in the second, unprocessed microphone over
 * seconds 1 to 6 of the answer, against the level of the files played in those seconds.
 * `series`: rows [time, rms of 21 ms, which microphone]; `pieces`: the answer's files in the order played ({ ms, wav: 48 kHz mono 16 bit }).
 */
export function loopGain(series, answerAt, pieces) {
  const rows = series.filter((r) => r[2] === 1 && r[0] >= answerAt + 1000 && r[0] < answerAt + 6000).map((r) => r[1])
  if (!rows.length) return null
  const micRms = Math.sqrt(rows.reduce((a, x) => a + x * x, 0) / rows.length)
  let at = 0, sum = 0, n = 0
  for (const piece of pieces) {
    for (let i = Math.max(0, 1000 - at) * 48; i < Math.min(piece.ms, 6000 - at) * 48 && 46 + i * 2 <= piece.wav.length; i++) { const x = piece.wav.readInt16LE(44 + i * 2) / 32768; sum += x * x; n++ }
    at += piece.ms
  }
  const playedRms = n ? Math.sqrt(sum / n) : null
  const round = (x) => Math.round(x * 10000) / 10000
  return { micRms: round(micRms), playedRms: playedRms === null ? null : round(playedRms), gain: playedRms ? Math.round(micRms / playedRms * 100) / 100 : null }
}
