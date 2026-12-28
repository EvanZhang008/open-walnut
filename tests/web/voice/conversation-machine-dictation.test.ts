/**
 * Voice conversation's machine while a dictation has the microphone (conversation-machine.ts `dictating`).
 *
 * 2026-12-28: with voice mode on, a sentence dictated into the composer went to the session as a message
 * of its own, a pause after it was said: the page has one microphone, and the conversation heard what the
 * dictation recorded as a take. The class: anything said while a dictation records becoming a take, a
 * talk-over or a stop word. These walk every phase a dictation can begin in.
 */
import { describe, expect, it } from 'vitest'
import { openVoice, reduceVoice, type VoiceEvent, type VoicePhase, type VoiceState } from '../../../web/src/voice/conversation-machine'

function run(events: VoiceEvent[], from: VoiceState = openVoice().state) {
  let state = from
  const effects: string[] = []
  for (const e of events) {
    const step = reduceVoice(state, e)
    state = step.state
    effects.push(...step.effects.map((x) => x.type))
  }
  return { state, effects }
}

const on: VoiceEvent = { type: 'dictation', on: true }
const off: VoiceEvent = { type: 'dictation', on: false }
/** Everything the microphone can tell the machine. */
const heard: VoiceEvent[] = [{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'barge-in' }, { type: 'barge-in', cut: true }, { type: 'stop-word' }, { type: 'take-quiet' }]
/** Sent and waiting on the turn's answer. */
const sent = () => run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'check the build' }]).state
/** The answer is being read. */
const speaking = () => run([{ type: 'piece', spoken: 'I will look at the log first.' }], sent()).state

describe('voice conversation while a dictation has the microphone', () => {
  it('what is said while it records is no take: no speech, no pause, nothing sent; when it ends it listens in a take of its own', () => {
    const began = run([on])
    expect(began.effects).toEqual(['leave-take', 'start-take'])
    expect(began.state).toMatchObject({ phase: 'listening', dictating: true, heard: false, take: 2 })
    // He says a sentence and stops: the machine is told nothing, and told anyway it does nothing.
    const said = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 2, text: 'a dictated sentence' }], began.state)
    expect(said.state).toBe(began.state)
    expect(said.effects).toEqual([])
    const ended = run([off], began.state)
    expect(ended.effects).toEqual(['leave-take', 'start-take'])
    expect(ended.state).toMatchObject({ phase: 'listening', dictating: false, heard: false, take: 3 })
    // What he says next is the voice's again.
    const next = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 3, text: 'and now for you' }], ended.state)
    expect(next.effects).toEqual(['finish-take', 'send'])
  })

  it('whatever the microphone tells it then changes nothing, in any phase', () => {
    const base = openVoice().state
    for (const phase of ['listening', 'transcribing', 'waiting', 'speaking', 'paused'] as VoicePhase[]) {
      for (const turn of [false, true]) {
        const state: VoiceState = { ...base, phase, turn, streamed: turn, dictating: true }
        for (const e of heard) {
          const step = reduceVoice(state, e)
          expect(step.state, `${e.type} while ${phase}`).toBe(state)
          expect(step.effects, `${e.type} while ${phase}`).toEqual([])
        }
      }
    }
  })

  it('words he was saying to the voice when it began are left unsent, never dropped by the machine: the take is left, and its late words go nowhere', () => {
    const talking = run([{ type: 'speech-start' }]).state
    const began = run([on], talking)
    expect(began.effects).toEqual(['leave-take', 'start-take'])
    expect(began.state).toMatchObject({ phase: 'listening', dictating: true, heard: false, take: 2 })
    expect(run([{ type: 'transcribed', take: 1, text: 'half a sentence' }], began.state).effects).toEqual([])
  })

  it('an answer being read stops, as for a tap; nothing is read over the dictation, and what came meanwhile is read when it ends', () => {
    const began = run([on], speaking())
    expect(began.effects).toEqual(['stop-speaking', 'mute-begun', 'start-take'])
    expect(began.state).toMatchObject({ phase: 'listening', dictating: true })
    // The turn says more, and ends: it waits.
    const waited = run([{ type: 'piece', spoken: 'The log is clean.' }, { type: 'reply', spoken: null, streamed: true }], began.state)
    expect(waited.effects).toEqual([])
    expect(waited.state).toMatchObject({ phase: 'listening', pending: 'The log is clean.' })
    const ended = run([off], waited.state)
    expect(ended.effects).toEqual(['leave-take', 'speak'])
    expect(ended.state).toMatchObject({ phase: 'speaking', dictating: false, lastSpoken: 'The log is clean.' })
  })

  it('begun while the session works: the answer waits, and is read when it ends; with none yet, the turn is waited for again', () => {
    const began = run([on], sent())
    expect(began.effects).toEqual(['start-take'])
    expect(began.state).toMatchObject({ phase: 'listening', dictating: true, turn: true })
    // No answer yet when it ends: back to the wait, the box's take dropped.
    const early = run([off], began.state)
    expect(early.effects).toEqual(['leave-take'])
    expect(early.state).toMatchObject({ phase: 'waiting', dictating: false })
    // The whole answer came while he dictated: read once he is done, not before.
    const answered = run([{ type: 'reply', spoken: 'Two meetings today.' }], began.state)
    expect(answered.effects).toEqual([])
    expect(answered.state).toMatchObject({ phase: 'listening', pending: 'Two meetings today.' })
    expect(run([off], answered.state).effects).toEqual(['leave-take', 'speak'])
  })

  it('a take being heard when it begins was said before it: it goes out, and its answer waits like any other', () => {
    const hearing = run([{ type: 'speech-start' }, { type: 'end-of-speech' }]).state
    const began = run([on], hearing)
    expect(began.effects).toEqual([])
    expect(began.state).toMatchObject({ phase: 'transcribing', dictating: true })
    const out = run([{ type: 'transcribed', take: 1, text: 'check the build' }], began.state)
    expect(out.effects).toEqual(['send', 'start-take'])
    expect(out.state).toMatchObject({ phase: 'listening', dictating: true, turn: true, lastHeard: 'check the build' })
    expect(run([{ type: 'piece', spoken: 'On it.' }], out.state).effects).toEqual([])
    // A take with no words in it reads nothing either, and an answer it held is cut, not read over him.
    const held = run([{ type: 'barge-in' }, { type: 'speech-start' }, { type: 'end-of-speech' }, on], speaking())
    expect(held.state).toMatchObject({ phase: 'transcribing', hold: true, dictating: true })
    const noise = run([{ type: 'transcribed', take: held.state.take, text: '' }], held.state)
    expect(noise.effects).toEqual(['stop-speaking', 'mute-begun', 'start-take'])
    expect(noise.state).toMatchObject({ phase: 'listening', hold: false, dictating: true })
  })

  it('an answer a sound held when it begins is cut, never resumed over him', () => {
    const held = run([{ type: 'barge-in' }], speaking()).state
    expect(held).toMatchObject({ phase: 'listening', hold: true })
    const began = run([on], held)
    expect(began.effects).toEqual(['stop-speaking', 'mute-begun', 'leave-take', 'start-take'])
    expect(began.state).toMatchObject({ phase: 'listening', hold: false, dictating: true })
    expect(run([off], began.state).effects).not.toContain('resume-speaking')
  })

  it('a tap pauses, and never hears a sound of the box as a take; paused stays paused through it', () => {
    const began = run([on]).state
    const paused = run([{ type: 'tap', sound: true }], began)
    expect(paused.effects).toEqual(['leave-take'])
    expect(paused.state).toMatchObject({ phase: 'paused', dictating: true })
    expect(run([off], paused.state)).toMatchObject({ state: { phase: 'paused', dictating: false }, effects: [] })
    // Paused before it began, and tapped while it records: it waits for the dictation's end to listen for real.
    const tapped = run([{ type: 'tap' }, on, { type: 'tap' }])
    expect(tapped.state).toMatchObject({ phase: 'listening', dictating: true })
    expect(run([{ type: 'speech-start' }, { type: 'end-of-speech' }], tapped.state).state).toBe(tapped.state)
    expect(run([off], tapped.state).effects).toEqual(['leave-take', 'start-take'])
  })

  it('told the same twice, it is told once', () => {
    const began = run([on]).state
    expect(reduceVoice(began, on)).toEqual({ state: began, effects: [] })
    const open = openVoice().state
    expect(reduceVoice(open, off)).toEqual({ state: open, effects: [] })
  })

  it('from every phase, a dictation that begins and ends leaves no dead end and no message of its own', () => {
    const base = openVoice().state
    for (const phase of ['listening', 'transcribing', 'waiting', 'speaking', 'paused'] as VoicePhase[]) {
      for (const [was, turn] of [[false, false], [true, false], [false, true], [true, true]] as const) {
        const { state, effects } = run([on, ...heard, off], { ...base, phase, heard: phase === 'listening' && was, turn })
        expect(effects, `${phase}`).not.toContain('send')
        expect(effects, `${phase}`).not.toContain('finish-take')
        expect(state.dictating, `${phase}`).toBe(false)
        const settled = state.phase === 'transcribing' ? run([{ type: 'transcribed', take: state.take, text: '' }], state).state
          : state.phase === 'waiting' ? run([{ type: 'reply', spoken: null }], state).state
            : state.phase === 'paused' ? run([{ type: 'tap' }], state).state
              : state.phase === 'speaking' ? run([{ type: 'speech-done' }, { type: 'reply', spoken: null }], state).state : state
        expect(settled.phase, `${phase}`).toBe('listening')
      }
    }
  })
})
