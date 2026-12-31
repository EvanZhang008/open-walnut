// The takes of a run as the record keeps them (scripts/voice/hearing-rules.ts, HeardRun): one run
// per scenario and dip setting; and which takes are no test of the rules at all. Pure: no browser, no file.
import { clockSpoiled } from './audio-clock.mjs'

/** The takes a run of the record needs (scripts/voice/hearing-rules.ts). */
export const RECORD_TAKES = 3
/**
 * A reading of one clip that took the speech engine longer than this is an engine that was stuck, and its take
 * is no test of the page: the word was cut and sent, and the answer read on while the engine sat on it.
 * Chosen from the takes of 2026-12-29 (a 1.7B engine on two cores of a busy host): of 461 readings in the
 * folders whose engine kept up, 16 in 100 took over 4 s, 5 over 6 s and 2 over 8 s (the usual one 1.7 to 3.3 s);
 * in the one folder whose engine was stuck the usual reading took 7.2 s and 6 of its 9 takes had one over 6 s.
 * The page itself gives a reading 10 s (READ_DEADLINE_MS).
 */
export const ENGINE_SLOW_MS = 6000
/**
 * A take begun while the machine's 1-minute load was this many times its processors or more is no test of the
 * page either: other work had the machine. Picked on 2026-12-30 after seeing that day's takes, not beforehand (a
 * host of 16 processors that other work kept at a load of 30 to 66: of the takes begun at 40 or more, 43 in 100
 * were spoiled by the rules above, against 4 to 12 in 100 under 40), and like the 6 s line it leaves out more
 * misses than hits. A take says how many processors its machine has (`cpus`); one that does not is not judged by this.
 */
export const BUSY_LOAD_PER_CPU = 2.5
/** How long before the answer the waiting cue must have begun for a take to be one (ms): about the second real use has. */
export const CUE_BEFORE_MS = [700, 1300]

/**
 * Why a take's wait was not the one asked for, or null. `notesBeforeMs`: how long before the answer each note of
 * the waiting cue began in this wait (none: no cue sounded). With the cue, one must have begun about a second
 * before the answer: a cue that had only just begun (a wait that came back late) or began long before is another
 * test. With none asked for (--no-cue), none may have sounded: said from what the page did, not from when the
 * answer was handed over.
 */
export function cueWrong(cue, notesBeforeMs) {
  if (!cue) return notesBeforeMs.length ? 'a waiting cue sounded before the answer, in a take made with --no-cue' : null
  if (!notesBeforeMs.length) return 'the waiting cue did not sound before the answer'
  if (!notesBeforeMs.some((ms) => ms >= CUE_BEFORE_MS[0] && ms <= CUE_BEFORE_MS[1])) return `the waiting cue began ${notesBeforeMs.join(', ')} ms before the answer, not about a second`
  return null
}

const TALK_OVER = ['voice-activity', 'answer-duck']
const STOP = ['echo-subtract', 'stop-word']
/** Scenario id -> what was tried. `control`: nobody's voice; `talk`: a sentence; `stop`: a lone "Stop.". */
const FORMS = {
  a: ['control', 'the answer with nobody talking'],
  'a-2nd': ['control', 'the first two answers of a conversation with nobody talking'],
  'a-3rd': ['control', 'the first three answers of a conversation with nobody talking'],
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
  'd-stopslow': ['stop', 'a slow lone "Stop.", 3 s into the answer'],
  // A lone "Stop." as a made-up room gives it, at each time into the first answer after voice opens.
  ...Object.fromEntries([['near', 'close by'], ['1m', '1 m away']].flatMap(([at, where]) =>
    [['1', 1], ['2', 2], ['', 3], ['6', 6], ['12', 12]].map(([tail, s]) =>
      [`r-room-stop-${at}${tail}`, ['stop', `a quick lone "Stop." said ${where} in a made-up room, ${s} s into the first answer`]]))),
  'r-room-stopslow-1m12': ['stop', 'a slow lone "Stop." said 1 m away in a made-up room, 12 s into the first answer'],
  // And into a later answer of one conversation: the answers before it were read to their end.
  'r-room-stop-near1-2nd': ['stop', 'a quick lone "Stop." said close by in a made-up room, 1 s into the second answer of a conversation'],
  'r-room-stop-near1-3rd': ['stop', 'a quick lone "Stop." said close by in a made-up room, 1 s into the third answer of a conversation'],
  'r-room-stop-near1-each': ['stop', 'a quick lone "Stop." said close by in a made-up room, 1 s into the third answer of a conversation whose first two answers the same word was said over'],
}

/**
 * What a run says of the answer it had read aloud when that is not the first one (answers.mjs, --answer): what the
 * speech engine makes of a clip depends on the answer's words, and these hold the stop words or words like them.
 */
const ANSWER_SAYS = {
  report: 'another answer read aloud ("report")',
  halt: 'an answer that says stop, wait and start read aloud ("halt")',
  still: 'an answer that says still, stop, wait and start read aloud ("still")',
  words: 'an answer of short sentences of stop, wait, start and still read aloud ("words")',
  zh: 'a Chinese answer that says its words for stop and wait read aloud ("zh")',
}

/** The kind of run a scenario is in the record, or null when the record has no form for it. */
export const recordable = (id) => (Object.hasOwn(FORMS, id) ? FORMS[id][0] : null)

/**
 * How the measured answer ended, for a take the harness could not see to its end (it threw, or ended fatally): `events`
 * are the page's lines of leaving `speaking` since that answer began, in order (the answers before it in the same
 * conversation are not among them: one of those read to its end would hide a stop in this one). `readToEnd` null: only
 * holds were seen, or nothing, so how it ended is not known, and the page's cuts say whether it stopped (`stopped`).
 */
export function answerEnd(events) {
  const ends = events.filter((e) => e !== 'barge-in')
  return { holds: events.length - ends.length, readToEnd: ends.length ? ends.includes('speech-done') : null, lastEvent: events.at(-1) ?? null }
}

/**
 * A take's answer was stopped: cut, or left hanging. A pause that read on is none, nor a take that never had its
 * answer. A take that broke off before the harness could say how the answer ended (no `readToEnd`) counts as
 * stopped when the page had cut the reading by then (`cuts`): a false stop must not vanish with the take that broke.
 * So does a take in which an answer before the measured one did not read to its end with nobody talking (`stoppedBefore`).
 */
const stopped = (r) => r.pieces > 0 && (r.stoppedBefore != null || r.readToEnd === false || (r.readToEnd == null && r.cuts > 0))
/** An earlier answer of a take that said the word over each of its answers (`answers`, `r-...-each`) was stopped by the stop word. */
const roundHeard = (a) => a.cuts > 0 && (a.event === 'stop-word' || a.event === 'stop-in-hold')
/** An answer of the take was held for a while by the talk-over rule, whether it then read on or not: the measured one, or one read before it in the same conversation (`holdsBefore`). */
const held = (r) => (r.holds ?? 0) + (r.holdsBefore ?? 0) > 0
/**
 * The takes of one scenario that count: every one that is a test of the rules, and of a control also
 * every one whose answer stopped or was held, whatever else was wrong with it: a false stop or a false
 * hold is never left out.
 */
const counted = (kind, all) => all.filter((r) => !r.spoiled || (kind === 'control' && (stopped(r) || held(r))))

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
export function heardRuns(takes, { commit, date, stopWord, muted, gain, bed, cue, endedEarly }) {
  const runs = []
  const notTested = [
    'a real room, a real speaker and a real voice (the loop device joins the page\'s speaker to its microphone with no room between)',
    'a voice further than about a metre with the speaker on',
  ]
  const groups = new Map()
  // One run per scenario, dip setting and answer read aloud.
  const of = (r) => `${r.scenario}/${r.set}/${r.answer ?? 'repo'}`
  for (const r of takes) if (recordable(r.scenario)) groups.set(of(r), [...(groups.get(of(r)) ?? []), r])
  for (const all of groups.values()) {
    const { scenario, set } = all[0]
    const answer = all[0].answer ?? 'repo'
    const [kind, words] = FORMS[scenario]
    // Every run says which order it was made in: the answer a second after the waiting cue began, or at once with no cue.
    const how = [`voice_answer_dip ${set}`, ...(stopWord ? ['voice_stop_word on'] : []), ...(muted ? ['headphones'] : []), ...(gain !== 1 ? [`the answer at ${gain} of its level`] : []), ...(bed ? ['room noise under it'] : []), ...(answer !== 'repo' ? [ANSWER_SAYS[answer] ?? `the answer "${answer}" read aloud`] : []), cue ? 'the waiting cue a second before the answer' : 'no waiting cue before the answer']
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
      // A spoiled take that was only held is no test of the stop word, yet it adds to the takes the record counts stops over: said here.
      const onlyHeld = kept.filter((r) => !stopped(r)).length
      if (kept.length) notTested.push(`${takes(kept.length)} of "${what}" stopped or held the answer and so ${kept.length === 1 ? 'is' : 'are'} counted, though: ${why}${onlyHeld ? ` (${onlyHeld} of them only held: among the takes the stops are counted over, and no test of them)` : ''}`)
    }
    if (good.length < RECORD_TAKES && all.length > good.length) notTested.push(`"${what}" has ${takes(good.length)} that count, under the ${RECORD_TAKES} a run of the record needs: ${all.length - good.length} left out`)
  }
  if (endedEarly) notTested.push('the takes still to come when this run ended early')
  return { runs, notTested }
}

/**
 * Why a take is no test of the rules, or null: it never got to its answer, the browser's canceller had
 * not settled (read from the microphone, which with the stop word on is the unprocessed one and says
 * nothing of it), a clip nobody read or one the speech engine sat on (ENGINE_SLOW_MS), the listener's sound took the detour of --dump-streams, the
 * machine's audio fell behind the clock under the answer (rendering it, or capturing the microphone),
 * nobody read that clock over the whole of it (a take that was not measured is no clean take), or other work
 * had the machine when the take began (BUSY_LOAD_PER_CPU).
 */
export function spoiledWhy(r, { stopWord }) {
  if (/^(setup|harness)/.test(r.outcome ?? '')) return 'the page was not ready or the take broke off'
  if (!stopWord && typeof r.answerResidual === 'number' && r.answerResidual > 0.01) return 'the browser had not cancelled the answer in its microphone'
  if (r.unreadClips) return 'the speech engine did not read every clip'
  const slowest = Math.max(0, ...(r.stopClips ?? []).map((c) => c.ms ?? 0))
  if (slowest > ENGINE_SLOW_MS) return `the speech engine took ${Math.round(slowest / 100) / 10} s over one clip`
  if (r.streams) return 'made with --dump-streams: the listener got its sound by a detour through the page'
  const clock = clockSpoiled(r.audioLostMs, r.audioClock?.capture ?? null)
  if (clock) return clock
  if (typeof r.cpus === 'number' && Array.isArray(r.load) && r.load[0] >= BUSY_LOAD_PER_CPU * r.cpus) return `the machine was busy with other work (a load of ${r.load[0]} on its ${r.cpus} processors)`
  return null
}

/**
 * How the takes that heard a lone stop word ended, and how soon: by the stop word alone, or by the stop word
 * read while a talk-over hold held the answer; and of all the takes, those a hold ended with no stop word read
 * (a hold is no stop word read, and is in none of the counts of heard). The time is the page's own line of the
 * stop word after the word began (`stopWordAfterMs`), not when the answer first left `speaking`: a hold does
 * that too, a fifth of a second after any loud sound.
 */
function stopWays(heardTakes, all) {
  const alone = heardTakes.filter((r) => r.endedBy === 'stop-word').length
  const afterHold = heardTakes.filter((r) => r.endedBy === 'stop-word-after-hold').length
  const hold = all.filter((r) => r.endedBy === 'hold').length
  const ms = heardTakes.map((r) => r.stopWordAfterMs).filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return ` (by the stop word alone ${alone}, by the stop word after a talk-over hold ${afterHold}; a hold with no stop word read in ${hold} more${ms.length ? `; the stop word was read ${ms[0]} to ${ms.at(-1)} ms after it began, ${ms[ms.length >> 1]} in the middle` : ''})`
}

/** The run in lines a person reads: per scenario and setting the takes that count, and each one left out with its reason. */
export function summary(takes) {
  const groups = new Map()
  const of = (r) => `${r.set} ${r.scenario}${(r.answer ?? 'repo') === 'repo' ? '' : ` (answer ${r.answer})`}`
  for (const r of takes) groups.set(of(r), [...(groups.get(of(r)) ?? []), r])
  const lines = []
  for (const [key, all] of groups) {
    // A lone stop word is counted as one whether the record has a form for its scenario or not (a later answer of a conversation).
    const kind = recordable(all[0].scenario) ?? (/^stop/.test(all[0].phrase ?? '') ? 'stop' : null), good = counted(kind, all)
    const loads = all.map((r) => r.load?.[0]).filter((x) => typeof x === 'number')
    const tally = {}
    for (const r of good) tally[r.outcome] = (tally[r.outcome] ?? 0) + 1
    // With the clips only kept (--stt defer) the page stops for no stop word: what its clips hold is read afterwards.
    const later = all.some((r) => r.sttDeferred)
    const said = kind === 'stop' && later ? '; whether the word was read is said afterwards (read-deferred.mjs)'
      : kind === 'control' && good.length ? `; the answer stopped in ${good.filter(stopped).length} of them and was held in ${good.filter(held).length}${later ? ' (by the talk-over rules; whether a clip held a stop word is said afterwards, read-deferred.mjs)' : ''}`
        : kind && good.length ? `; heard in ${good.filter((r) => heard(kind, r)).length} of them${kind === 'stop' ? stopWays(good.filter((r) => heard(kind, r)), good) : ''}` : ''
    const short = kind && good.length < RECORD_TAKES && all.length > good.length ? `; under the ${RECORD_TAKES} takes a run of the record needs, with ${all.length - good.length} left out` : ''
    lines.push(`${key}: ${good.length} of ${all.length} takes count${said}${short}${loads.length ? `; load ${Math.min(...loads)} to ${Math.max(...loads)}` : ''}${good.length ? `; ${JSON.stringify(tally)}` : ''}`)
    // The word said over the earlier answers of the same takes too (`r-...-each`): each of those answers, over the takes that count.
    const rounds = new Map()
    for (const r of good) for (const a of r.answers ?? []) if (a.said) rounds.set(a.n, [...(rounds.get(a.n) ?? []), a])
    for (const [n, as] of rounds) lines.push(`  answer ${n} of the same takes: heard in ${as.filter(roundHeard).length} of ${as.length}`)
    for (const r of all.filter((x) => x.spoiled)) lines.push(`  ${good.includes(r) ? 'counted, as its answer stopped or was held' : 'left out'}, #${r.rep}: ${r.spoiled} (it ended as: ${r.outcome})`)
  }
  return lines
}
