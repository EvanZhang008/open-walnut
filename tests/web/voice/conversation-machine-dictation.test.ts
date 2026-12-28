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

  it('half a sentence said over the answer just before it is not sent once it ends', () => {
    const over = reduceVoice(speaking(), { type: 'barge-in', cut: true }).state
    const began = run([on], over)
    expect(began.effects).toEqual(['leave-take', 'start-take'])
    const ended = run([off], began.state)
    expect(ended.effects).not.toContain('finish-take')
    expect(run([{ type: 'take-quiet' }], ended.state).effects).not.toContain('finish-take')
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

  it('an answer being read is held, never cut: nothing is read over the dictation, and when it ends the answer goes on from where it was, then what came meanwhile', () => {
    const began = run([on], speaking())
    expect(began.effects).toEqual(['hold-speaking', 'start-take'])
    expect(began.state).toMatchObject({ phase: 'listening', dictating: true, hold: true })
    // The turn says more, and ends: it waits behind the held answer.
    const waited = run([{ type: 'piece', spoken: 'The log is clean.' }, { type: 'reply', spoken: null, streamed: true }], began.state)
    expect(waited.effects).toEqual([])
    expect(waited.state).toMatchObject({ phase: 'listening', hold: true, pending: 'The log is clean.' })
    const ended = reduceVoice(waited.state, off)
    expect(ended.effects).toEqual([{ type: 'leave-take' }, { type: 'resume-speaking', more: 'The log is clean.' }])
    expect(ended.state).toMatchObject({ phase: 'speaking', dictating: false, hold: false, pending: null, lastSpoken: 'I will look at the log first. The log is clean.' })
    // With nothing new meanwhile it goes on all the same, and no step of it told the session the answer was cut.
    const alone = run([on, off], speaking())
    expect(alone.effects).toEqual(['hold-speaking', 'start-take', 'leave-take', 'resume-speaking'])
    expect(alone.state).toMatchObject({ phase: 'speaking', hold: false })
    // An answer that is not a running turn's (the whole reply, read at its end) is held and goes on the same way.
    const whole = run([{ type: 'reply', spoken: 'Two meetings today.' }, on, off], sent())
    expect(whole.effects.slice(-4)).toEqual(['hold-speaking', 'start-take', 'leave-take', 'resume-speaking'])
    expect(whole.state.phase).toBe('speaking')
  })

  it('a held answer is let go only by what the person does: the bar\'s Stop, a tap, or words of before that go out; never by the dictation', () => {
    const held = run([on], speaking()).state
    expect(run([{ type: 'run-stopped' }], held).effects).toEqual(['stop-speaking', 'mute-turn'])
    const tapped = run([{ type: 'tap' }], held)
    expect(tapped.effects).toContain('stop-speaking')
    expect(tapped.state).toMatchObject({ phase: 'paused', hold: false })
    // Replay is their own press: it is read, in place of the held answer, and nothing new behind it.
    const replayed = run([{ type: 'replay', spoken: 'I will look at the log first.' }], held)
    expect(replayed.effects).toEqual(['stop-speaking', 'mute-begun', 'leave-take', 'speak'])
    expect(replayed.state).toMatchObject({ phase: 'speaking', hold: false, dictating: true })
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
    // A take with no words in it reads nothing either; an answer it held stays held, and goes on when he is done.
    const held = run([{ type: 'barge-in' }, { type: 'speech-start' }, { type: 'end-of-speech' }, on], speaking())
    expect(held.state).toMatchObject({ phase: 'transcribing', hold: true, dictating: true })
    const noise = run([{ type: 'transcribed', take: held.state.take, text: '' }], held.state)
    expect(noise.effects).toEqual(['start-take'])
    expect(noise.state).toMatchObject({ phase: 'listening', hold: true, dictating: true })
    expect(run([off], noise.state).effects).toEqual(['leave-take', 'resume-speaking'])
    // Words in it were said to the voice before the dictation: they go out, and that is what cuts the answer.
    const words = run([{ type: 'transcribed', take: held.state.take, text: 'wait, check the tests' }], held.state)
    expect(words.effects).toEqual(['stop-speaking', 'mute-turn', 'send', 'start-take'])
    expect(words.state).toMatchObject({ phase: 'listening', hold: false, dictating: true })
  })

  it('an answer a sound held when it begins stays held, and goes on when it ends', () => {
    const held = run([{ type: 'barge-in' }], speaking()).state
    expect(held).toMatchObject({ phase: 'listening', hold: true })
    const began = run([on], held)
    expect(began.effects).toEqual(['leave-take', 'start-take'])
    expect(began.state).toMatchObject({ phase: 'listening', hold: true, dictating: true })
    const ended = run([off], began.state)
    expect(ended.effects).toEqual(['leave-take', 'resume-speaking'])
    expect(ended.state).toMatchObject({ phase: 'speaking', hold: false, dictating: false })
  })

  it('a replay is read while it records, and no new answer behind it: pieces and a last line wait, and are read when it ends', () => {
    const replaying = run([on, { type: 'replay', spoken: 'An earlier answer.' }]).state
    expect(replaying).toMatchObject({ phase: 'speaking', dictating: true })
    const more = run([{ type: 'piece', spoken: 'Something new.' }, { type: 'reply', spoken: 'Its last line.', streamed: true }], replaying)
    expect(more.effects).toEqual([])
    expect(more.state).toMatchObject({ phase: 'speaking', pending: 'Something new. Its last line.' })
    const done = run([{ type: 'speech-done' }], more.state)
    expect(done.effects).toEqual(['start-take'])
    expect(done.state).toMatchObject({ phase: 'listening', dictating: true, pending: 'Something new. Its last line.' })
    expect(run([off], done.state).effects).toEqual(['leave-take', 'speak'])
    // The whole reply of a turn that did not stream waits the same way.
    const whole = run([{ type: 'reply', spoken: 'The whole answer.' }, { type: 'speech-done' }], replaying)
    expect(whole.effects).toEqual(['start-take'])
    expect(whole.state).toMatchObject({ phase: 'listening', pending: 'The whole answer.' })
  })

  it('a send that fails while it listens already leaves no turn to wait for: said in the line, and after the dictation it listens', () => {
    // The take was being heard when the dictation began; its words go out, and the send fails.
    const hearing = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, on]).state
    const out = run([{ type: 'transcribed', take: 1, text: 'check the build' }], hearing).state
    expect(out).toMatchObject({ phase: 'listening', dictating: true, turn: true })
    const failed = run([{ type: 'send-failed', error: 'The message did not go out.' }], out)
    expect(failed.state).toMatchObject({ phase: 'listening', turn: false, error: 'The message did not go out.' })
    const after = run([off], failed.state)
    expect(after.state).toMatchObject({ phase: 'listening', dictating: false, error: 'The message did not go out.' })
    expect(after.effects).toEqual(['leave-take', 'start-take'])
    // The same hole without a dictation: a tap to say more while the message goes out, and it fails.
    const tapped = run([{ type: 'tap' }, { type: 'send-failed', error: 'The message did not go out.' }], sent())
    expect(tapped.state).toMatchObject({ phase: 'listening', turn: false, error: 'The message did not go out.' })
    expect(run([{ type: 'take-quiet' }], tapped.state).state.phase).toBe('listening')
    // Waiting: it listens again, with the line. Only the person pauses it.
    expect(run([{ type: 'send-failed', error: 'x' }], sent()).state).toMatchObject({ phase: 'listening', turn: false, error: 'x' })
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
