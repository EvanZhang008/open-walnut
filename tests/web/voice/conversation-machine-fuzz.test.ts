/**
 * The voice conversation machine under random use: taps, talk, pauses, answers,
 * pieces, stops and failures in any order, late and repeated ones included. The
 * hand-written cases walk the paths someone thought of; this walks the rest and
 * holds the rules that must survive any order:
 *
 *  - a take in which speech was heard is never thrown away, and words that came
 *    back from it are sent or kept in the composer, never dropped;
 *  - nothing is sent that nobody said (no empty send, none from an old take, none
 *    from a take the tap meant to pause on);
 *  - the voice never starts over the person's words, nor into a take they asked for
 *    (until that take has stayed quiet);
 *  - one take at a time, open exactly while listening;
 *  - an answer the speaker holds (a sound over it) is resumed once or cut once, never
 *    both and never neither: the state says it is held exactly while the speaker holds it,
 *    and only inside the take that decides;
 *  - while a dictation has the microphone nothing it hears is a take, a talk-over or a stop
 *    word, no take ends as a message, and the voice starts only when asked (Replay), with
 *    nothing new read behind it; an answer being read is held and goes on when the dictation
 *    ends, never cut by it, and a pause stays a pause;
 *  - only the person pauses it: a tap, at once or once the take it ended was heard (or no microphone opens);
 *  - no state is a dead end: a tap, or the events the machine waits for, always
 *    lead back to listening.
 */
import { describe, expect, it } from 'vitest'
import { openVoice, reduceVoice, type VoiceEffect, type VoiceEvent, type VoiceState } from '../../../web/src/voice/conversation-machine'

function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** What the hook's side would hold: the open take, whether speech was heard in it, and whether the speaker holds an answer. */
interface World { openTake: number | null; heard: boolean; held: boolean; trail: string[] }

function randomEvent(r: () => number, state: VoiceState): VoiceEvent {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!
  // The current take mostly, an old or a future one sometimes (a late answer of the speech engine).
  const take = r() < 0.8 ? state.take : Math.max(0, state.take + pick([-2, -1, 1]))
  const words = r() < 0.75 ? pick(['ok', 'what is next', '好的', 'stop']) : pick(['', '   '])
  const spoken = r() < 0.8 ? pick(['Done.', 'I will look.', '好。']) : null
  return pick<VoiceEvent>([
    { type: 'speech-start' }, { type: 'speech-start' },
    { type: 'end-of-speech' }, { type: 'end-of-speech' },
    { type: 'transcribed', take, text: words }, { type: 'transcribed', take, text: words },
    { type: 'transcribe-failed', take, error: 'no engine' },
    { type: 'send-failed', error: 'offline' },
    { type: 'reply', spoken, streamed: r() < 0.5, continues: r() < 0.2 },
    { type: 'piece', spoken: spoken ?? 'One moment.' }, { type: 'piece', spoken: spoken ?? 'One moment.' },
    { type: 'run-stopped' },
    { type: 'replay', spoken: 'Done.' },
    { type: 'barge-in' },
    { type: 'stop-word' },
    { type: 'speech-done' }, { type: 'speech-done' },
    { type: 'speak-failed', error: 'no voice' },
    { type: 'mic-failed', error: 'no mic' },
    { type: 'tap', sound: r() < 0.5 }, { type: 'tap', sound: r() < 0.5 },
    { type: 'take-quiet' },
    { type: 'dictation', on: r() < 0.5 },
  ])
}

/** Apply one event and check every rule; returns the next state. */
function step(state: VoiceState, event: VoiceEvent, world: World): VoiceState {
  const { state: next, effects } = reduceVoice(state, event)
  const where = () => `after ${world.trail.slice(-12).join(' ')}`
  world.trail.push(`${event.type}${'take' in event ? `#${event.take}` : ''}@${state.phase}`)
  const has = (type: VoiceEffect['type']) => effects.some((e) => e.type === type)

  // (Not while a dictation records: the hook hears nothing then, and the machine takes no speech for its own.)
  if (event.type === 'speech-start' && state.phase === 'listening' && !state.dictating) world.heard = true
  // The mic is gone: whatever take was open went with it.
  if (event.type === 'mic-failed') world.openTake = null

  for (const effect of effects) {
    switch (effect.type) {
      case 'start-take':
        expect(world.openTake, `a second take opened over an open one, ${where()}`).toBeNull()
        world.openTake = effect.take
        world.heard = false
        break
      case 'finish-take':
        expect(effect.take, `finished a take that is not the open one, ${where()}`).toBe(world.openTake)
        world.openTake = null
        break
      case 'leave-take':
        expect(world.openTake, `discarded with no take open, ${where()}`).not.toBeNull()
        // (A dictation that begins leaves it unsent: the hook hears it aside, and its words wait over the box.)
        expect(world.heard && event.type !== 'dictation', `a take with speech in it was thrown away, ${where()}`).toBe(false)
        world.openTake = null
        break
      case 'send':
        expect(effect.text.trim(), `an empty send, ${where()}`).not.toBe('')
        expect(event.type === 'transcribed' && event.take === state.take && state.phase === 'transcribing', `a send nobody's take asked for, ${where()}`).toBe(true)
        expect(state.pauseIfEmpty, `a take the tap meant to pause on was sent, ${where()}`).toBeFalsy()
        break
      case 'hold-speaking':
        expect(state.phase, `held an answer that was not being read, ${where()}`).toBe('speaking')
        expect(world.held, `held an answer over a held one, ${where()}`).toBe(false)
        world.held = true
        break
      case 'resume-speaking':
        expect(world.held, `resumed with nothing held, ${where()}`).toBe(true)
        // (Or the dictation that held it ended: nobody spoke to the voice meanwhile.)
        expect(event.type === 'take-quiet' || (event.type === 'transcribed' && !event.text.trim()) || (event.type === 'dictation' && !event.on), `resumed on ${event.type}, ${where()}`).toBe(true)
        expect(next.phase, `resumed with no speaking phase, ${where()}`).toBe('speaking')
        world.held = false
        break
      case 'stop-speaking':
        world.held = false
        break
      case 'speak':
      case 'enqueue':
        expect(world.held, `a voice started over an answer still held, ${where()}`).toBe(false)
        // Replay is the person's own ask, so it may start in a take they asked for, and so may an answer once
        // that take stayed quiet (take-quiet: nobody spoke into it); never over words already heard.
        // The same once a dictation ended: what was said went to a box, and nobody spoke to the voice.
        expect(state.phase === 'listening' && !!(state.heard || (state.listenFirst && event.type !== 'replay' && event.type !== 'take-quiet' && event.type !== 'dictation')), `the voice started over the person, ${where()}`).toBe(false)
        // While a dictation records only a replay is read (their own press), also behind a replay being read.
        if (state.dictating) expect(event.type === 'replay' || event.type === 'dictation', `the voice started over a dictation on ${event.type}, ${where()}`).toBe(true)
        expect(next.phase, `a voice with no speaking phase, ${where()}`).toBe('speaking')
        break
    }
  }

  // A dictation has the microphone: what it hears moves nothing, no take ends as a message, and a wait is a take.
  if (state.dictating) {
    if (['speech-start', 'end-of-speech', 'barge-in', 'stop-word', 'take-quiet'].includes(event.type)) expect(next, `${event.type} was heard over a dictation, ${where()}`).toBe(state)
    expect(has('finish-take'), `a take ended as a message while a dictation recorded, ${where()}`).toBe(false)
  }
  // A dictation holds an answer and never cuts one, and it neither pauses the conversation nor ends a pause.
  if (event.type === 'dictation') {
    expect(has('stop-speaking') || has('mute-turn') || has('mute-begun'), `a dictation cut an answer, ${where()}`).toBe(false)
    expect(next.phase === 'paused', `a dictation changed a pause, ${where()}`).toBe(state.phase === 'paused')
    if (event.on && !state.dictating && state.phase === 'speaking') expect(has('hold-speaking') && !!next.hold, `an answer being read was not held for a dictation, ${where()}`).toBe(true)
    if (!event.on && state.dictating && state.hold && state.phase === 'listening') expect(has('resume-speaking'), `a held answer did not go on after the dictation, ${where()}`).toBe(true)
  }
  if (next.dictating) {
    expect(next.phase, `waiting with a dictation recording, ${where()}`).not.toBe('waiting')
    if (next.phase === 'listening') expect(next.heard, `speech heard in a dictation's take, ${where()}`).toBe(false)
  }
  // Only the person pauses it (conversation-machine-pause.test.ts tries every state and event).
  if (next.phase === 'paused' && state.phase !== 'paused') expect(event.type === 'tap' || event.type === 'mic-failed' || !!state.pauseIfEmpty, `paused by itself on ${event.type}, ${where()}`).toBe(true)
  // A stop word that cut an answer leaves nothing of it waiting to be read later.
  if (event.type === 'stop-word' && (has('stop-speaking') || has('mute-turn')) && state.phase !== 'speaking') {
    expect(next.pending ?? null, `a stopped answer still waits to be read, ${where()}`).toBeNull()
  }
  // Words that came back from the take being transcribed go somewhere.
  if (event.type === 'transcribed' && state.phase === 'transcribing' && event.take === state.take) {
    if (event.text.trim()) expect(has('send') || has('keep-words'), `words of a take were dropped, ${where()}`).toBe(true)
    expect(next.phase, `still transcribing after its answer, ${where()}`).not.toBe('transcribing')
  }
  // A late answer of another take changes nothing.
  if ((event.type === 'transcribed' || event.type === 'transcribe-failed') && event.take !== state.take) {
    expect(next, `an old take's answer moved the state, ${where()}`).toBe(state)
  }
  expect(next.phase === 'listening', `the mic and the phase disagree (${next.phase}, take ${world.openTake}), ${where()}`).toBe(world.openTake !== null)
  if (next.phase !== 'transcribing') expect(next.pauseIfEmpty, `pauseIfEmpty outside transcribing, ${where()}`).toBeFalsy()
  expect(!!next.hold, `the state and the speaker disagree on a held answer, ${where()}`).toBe(world.held)
  if (next.hold) expect(next.phase === 'listening' || next.phase === 'transcribing', `an answer held outside its take (${next.phase}), ${where()}`).toBe(true)
  expect(next.take, `the take number went back, ${where()}`).toBeGreaterThanOrEqual(state.take)
  return next
}

/** The events the machine waits for in a phase, which the hook always delivers in the end. */
function settle(state: VoiceState): VoiceEvent {
  switch (state.phase) {
    case 'transcribing': return { type: 'transcribed', take: state.take, text: '' }
    case 'waiting': return { type: 'reply', spoken: null }
    case 'speaking': return { type: 'speech-done' }
    case 'paused': return { type: 'tap' }
    case 'listening': return { type: 'speech-start' }
  }
}

describe('voice conversation machine under random use', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('seed %i: 400 conversations of 80 random events keep every rule', (seed) => {
    const r = seeded(seed)
    for (let run = 0; run < 400; run++) {
      const opened = openVoice()
      const world: World = { openTake: null, heard: false, held: false, trail: [] }
      for (const e of opened.effects) if (e.type === 'start-take') world.openTake = e.take
      let state = opened.state
      for (let i = 0; i < 80; i++) state = step(state, randomEvent(r, state), world)
      // No dead end: what the machine waits for arrives, and it listens again within a few steps.
      for (let i = 0; i < 8 && state.phase !== 'listening'; i++) state = step(state, settle(state), world)
      expect(state.phase, `stuck after ${world.trail.slice(-12).join(' ')}`).toBe('listening')
    }
  })
})
