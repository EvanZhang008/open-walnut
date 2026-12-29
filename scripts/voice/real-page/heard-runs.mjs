// The takes of a run as the record keeps them (scripts/voice/hearing-rules.ts, HeardRun): one run
// per scenario and dip setting; and which takes are no test of the rules at all. Pure: no browser, no file.
import { clockSpoiled } from './audio-clock.mjs'

/** The takes a run of the record needs (scripts/voice/hearing-rules.ts). */
export const RECORD_TAKES = 3

const TALK_OVER = ['voice-activity', 'answer-duck']
const STOP = ['echo-subtract', 'stop-word']
/** Scenario id -> what was tried. `control`: nobody's voice; `talk`: a sentence; `stop`: a lone "Stop.". */
const FORMS = {
  a: ['control', 'the answer with nobody talking'],
  'n-keys': ['control', 'keys typed near the microphone, over the answer'],
  'n-cough': ['control', 'a cough near the microphone, over the answer'],
  b: ['talk', 'a sentence said near the microphone, over the answer'],
  'r-room-sentence-near': ['talk', 'a sentence said close by in a made-up room, over the answer'],
  'r-room-sentence-1m': ['talk', 'a sentence said 1 m away in a made-up room, over the answer'],
  'r-room-sentence-3m': ['talk', 'a sentence said 3 m away in a made-up room, over the answer'],
  'b-stop6': ['stop', 'a quick lone "Stop." near the microphone, 6 s into the answer'],
  'b-stopslow6': ['stop', 'a slow lone "Stop." near the microphone, 6 s into the answer'],
  'd-stop': ['stop', 'a quick lone "Stop.", 3 s into the answer'],
  'd-stop1': ['stop', 'a quick lone "Stop.", 1 s into the answer'],
  'a-cue': ['control', 'the answer a second after the waiting cue, with nobody talking'],
  'd-stop1-cue': ['stop', 'a quick lone "Stop.", 1 s into an answer that begins a second after the waiting cue'],
  'r-room-stop-near1-cue': ['stop', 'a quick lone "Stop." said close by in a made-up room, 1 s into an answer that begins a second after the waiting cue'],
  'd-stopslow': ['stop', 'a slow lone "Stop.", 3 s into the answer'],
  // A lone "Stop." as a made-up room gives it, at each time into the first answer after voice opens.
  ...Object.fromEntries([['near', 'close by'], ['1m', '1 m away']].flatMap(([at, where]) =>
    [['1', 1], ['2', 2], ['', 3], ['6', 6], ['12', 12]].map(([tail, s]) =>
      [`r-room-stop-${at}${tail}`, ['stop', `a quick lone "Stop." said ${where} in a made-up room, ${s} s into the first answer`]]))),
  'r-room-stopslow-1m12': ['stop', 'a slow lone "Stop." said 1 m away in a made-up room, 12 s into the first answer'],
}

/** The kind of run a scenario is in the record, or null when the record has no form for it. */
export const recordable = (id) => (Object.hasOwn(FORMS, id) ? FORMS[id][0] : null)

/** A take's answer was stopped: cut, or left hanging. A pause that read on is none, nor a take that never had its answer. */
const stopped = (r) => r.pieces > 0 && r.readToEnd === false
/**
 * The takes of one scenario that count: every one that is a test of the rules, and of a control also
 * every one whose answer stopped, whatever else was wrong with it: a false stop is never left out.
 */
const counted = (kind, all) => all.filter((r) => !r.spoiled || (kind === 'control' && stopped(r)))

/** Whether a take counts as heard; for a control, whether the answer was stopped. */
function heard(kind, r) {
  // A stop before the voice had sounded is not the voice being heard.
  const tooEarly = typeof r.heardAfterMs === 'number' && r.heardAfterMs < 0
  if (kind === 'talk') return !tooEarly && r.event === 'barge-in' && r.sent > 0
  // The stop word cut the answer while it was read, or let it go while a sound held it (headphones: the talk-over rule hears the word first).
  if (kind === 'stop') return !tooEarly && r.cuts > 0 && (r.lastEvent === 'stop-word' || r.stopInHold === true)
  return stopped(r)
}

/**
 * `takes`: the harness's results, each with `spoiled` (why it is no test of the rules, or null).
 * A spoiled take is left out of the counts and named in `notTested`; a control whose answer stopped is
 * counted all the same, and named there too.
 */
export function heardRuns(takes, { commit, date, stopWord, muted, gain, bed, endedEarly }) {
  const runs = []
  const notTested = [
    'a real room, a real speaker and a real voice (the loop device joins the page\'s speaker to its microphone with no room between)',
    'a voice further than about a metre with the speaker on',
  ]
  const groups = new Map()
  for (const r of takes) if (recordable(r.scenario)) groups.set(`${r.scenario}/${r.set}`, [...(groups.get(`${r.scenario}/${r.set}`) ?? []), r])
  for (const all of groups.values()) {
    const { scenario, set } = all[0]
    const [kind, words] = FORMS[scenario]
    const how = [`voice_answer_dip ${set}`, ...(stopWord ? ['voice_stop_word on'] : []), ...(muted ? ['headphones'] : []), ...(gain !== 1 ? [`the answer at ${gain} of its level`] : []), ...(bed ? ['room noise under it'] : [])]
    const what = `${words} (${how.join(', ')})`
    // With the dip off, no rule of answer-duck.ts has a part in the take.
    const talkOver = set === 'on' ? TALK_OVER : TALK_OVER.filter((m) => m !== 'answer-duck')
    const covers = kind === 'talk' ? talkOver : kind === 'stop' ? STOP : [...talkOver, ...(stopWord ? STOP : [])]
    const good = counted(kind, all)
    if (good.length) runs.push({ what, how: 'real-page-sound-card', covers, said: kind !== 'control', takes: good.length, heard: good.filter((r) => heard(kind, r)).length, date, commit })
    const takes = (n) => `${n} ${n === 1 ? 'take' : 'takes'}`
    for (const why of new Set(all.filter((r) => r.spoiled).map((r) => r.spoiled))) {
      const left = all.filter((r) => r.spoiled === why && !good.includes(r)), kept = all.filter((r) => r.spoiled === why && good.includes(r))
      if (left.length) notTested.push(`${takes(left.length)} left out of "${what}": ${why}${kind === 'control' ? '' : ` (the answer stopped in ${left.filter(stopped).length})`}`)
      if (kept.length) notTested.push(`${takes(kept.length)} of "${what}" stopped the answer and so ${kept.length === 1 ? 'is' : 'are'} counted, though: ${why}`)
    }
    if (good.length < RECORD_TAKES && all.length > good.length) notTested.push(`"${what}" has ${takes(good.length)} that count, under the ${RECORD_TAKES} a run of the record needs: ${all.length - good.length} left out`)
  }
  if (endedEarly) notTested.push('the takes still to come when this run ended early')
  return { runs, notTested }
}

/**
 * Why a take is no test of the rules, or null: it never got to its answer, the browser's canceller had
 * not settled (read from the microphone, which with the stop word on is the unprocessed one and says
 * nothing of it), a clip nobody read, the listener's sound took the detour of --dump-streams, the
 * machine's audio fell behind the clock under the answer (rendering it, or capturing the microphone),
 * or nobody read that clock over the whole of it (a take that was not measured is no clean take).
 */
export function spoiledWhy(r, { stopWord }) {
  if (/^(setup|harness)/.test(r.outcome ?? '')) return 'the page was not ready or the take broke off'
  if (!stopWord && typeof r.answerResidual === 'number' && r.answerResidual > 0.01) return 'the browser had not cancelled the answer in its microphone'
  if (r.unreadClips) return 'the speech engine did not read every clip'
  if (r.streams) return 'made with --dump-streams: the listener got its sound by a detour through the page'
  return clockSpoiled(r.audioLostMs, r.audioClock?.capture ?? null)
}

/** The run in lines a person reads: per scenario and setting the takes that count, and each one left out with its reason. */
export function summary(takes) {
  const groups = new Map()
  for (const r of takes) groups.set(`${r.set} ${r.scenario}`, [...(groups.get(`${r.set} ${r.scenario}`) ?? []), r])
  const lines = []
  for (const [key, all] of groups) {
    const kind = recordable(all[0].scenario), good = counted(kind, all)
    const loads = all.map((r) => r.load?.[0]).filter((x) => typeof x === 'number')
    const tally = {}
    for (const r of good) tally[r.outcome] = (tally[r.outcome] ?? 0) + 1
    // With the clips only kept (--stt defer) the page stops for no stop word: what its clips hold is read afterwards.
    const later = all.some((r) => r.sttDeferred)
    const said = kind === 'stop' && later ? '; whether the word was read is said afterwards (read-deferred.mjs)'
      : kind === 'control' && good.length ? `; the answer stopped in ${good.filter(stopped).length} of them${later ? ' (by the talk-over rules; whether a clip held a stop word is said afterwards, read-deferred.mjs)' : ''}`
        : kind && good.length ? `; heard in ${good.filter((r) => heard(kind, r)).length} of them` : ''
    const short = kind && good.length < RECORD_TAKES && all.length > good.length ? `; under the ${RECORD_TAKES} takes a run of the record needs, with ${all.length - good.length} left out` : ''
    lines.push(`${key}: ${good.length} of ${all.length} takes count${said}${short}${loads.length ? `; load ${Math.min(...loads)} to ${Math.max(...loads)}` : ''}${good.length ? `; ${JSON.stringify(tally)}` : ''}`)
    for (const r of all.filter((x) => x.spoiled)) lines.push(`  ${good.includes(r) ? 'counted, as its answer stopped' : 'left out'}, #${r.rep}: ${r.spoiled} (it ended as: ${r.outcome})`)
  }
  return lines
}
