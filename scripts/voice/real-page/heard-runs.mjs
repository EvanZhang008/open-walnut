// The takes of a run as the record keeps them (scripts/voice/hearing-rules.ts, HeardRun): one run
// per scenario and dip setting. Pure: no browser, no file.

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
  'd-stopslow': ['stop', 'a slow lone "Stop.", 3 s into the answer'],
}

/** The kind of run a scenario is in the record, or null when the record has no form for it. */
export const recordable = (id) => (Object.hasOwn(FORMS, id) ? FORMS[id][0] : null)

/** Whether a take counts as heard; for a control, whether the answer was stopped. */
function heard(kind, r) {
  // A stop before the voice had sounded is not the voice being heard.
  const tooEarly = typeof r.heardAfterMs === 'number' && r.heardAfterMs < 0
  if (kind === 'talk') return !tooEarly && r.event === 'barge-in' && r.sent > 0
  // The stop word cut the answer while it was read, or let it go while a sound held it (headphones: the talk-over rule hears the word first).
  if (kind === 'stop') return !tooEarly && r.cuts > 0 && (r.lastEvent === 'stop-word' || r.stopInHold === true)
  // A pause that reads on is no stop. An answer that never got to its end is one, cut or left hanging.
  return !r.readToEnd
}

/**
 * `takes`: the harness's results, each with `spoiled` (why it is no test of the rules, or null).
 * A spoiled take is left out of the counts and named in `notTested`.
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
    const good = all.filter((r) => !r.spoiled)
    if (good.length) runs.push({ what, how: 'real-page-sound-card', covers, said: kind !== 'control', takes: good.length, heard: good.filter((r) => heard(kind, r)).length, date, commit })
    for (const why of new Set(all.filter((r) => r.spoiled).map((r) => r.spoiled))) {
      const left = all.filter((r) => r.spoiled === why)
      const stopped = left.filter((r) => r.pieces > 0 && r.readToEnd === false).length
      notTested.push(`${left.length} ${left.length === 1 ? 'take' : 'takes'} left out of "${what}": ${why} (the answer stopped in ${stopped})`)
    }
  }
  if (endedEarly) notTested.push('the takes still to come when this run ended early')
  return { runs, notTested }
}
