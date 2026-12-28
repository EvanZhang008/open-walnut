/**
 * Only the person pauses voice mode (2026-12-21, the user: "only the user says so"). On 2026-12-28 the speech
 * engine took 136 s over a sentence, the page gave up at 130 s, and voice mode sat in Paused with nobody having
 * asked. This holds the class: from every state, on every event, `paused` is entered by the person's own tap, at
 * once or when the take that tap ended was heard. The single exception is a microphone that does not open again
 * after a pause, where there is nothing to listen with.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openVoice, reduceVoice, type VoiceEvent, type VoicePhase, type VoiceState } from '../../../web/src/voice/conversation-machine'

/** Every event the machine knows, in each of its shapes. A type missing here fails the first case below. */
const EVENTS: VoiceEvent[] = [
  { type: 'speech-start' }, { type: 'end-of-speech' },
  { type: 'transcribed', take: 2, text: 'words' }, { type: 'transcribed', take: 2, text: '' }, { type: 'transcribed', take: 2, text: 'stop', stop: true }, { type: 'transcribed', take: 1, text: 'late' },
  { type: 'transcribe-failed', take: 2, error: 'e', kept: true }, { type: 'transcribe-failed', take: 2, error: 'e' }, { type: 'transcribe-failed', take: 1, error: 'late' },
  { type: 'send-failed', error: 'e' },
  { type: 'reply', spoken: 'x' }, { type: 'reply', spoken: null }, { type: 'reply', spoken: 'x', streamed: true }, { type: 'reply', spoken: null, streamed: true }, { type: 'reply', spoken: null, continues: true }, { type: 'reply', spoken: null, streamed: true, continues: true },
  { type: 'piece', spoken: 'x' }, { type: 'run-stopped' }, { type: 'replay', spoken: 'x' },
  { type: 'barge-in' }, { type: 'barge-in', cut: true }, { type: 'take-quiet' },
  { type: 'speech-done' }, { type: 'speak-failed', error: 'e' }, { type: 'stop-word' }, { type: 'mic-failed', error: 'e' },
  { type: 'dictation', on: true }, { type: 'dictation', on: false },
  { type: 'tap' }, { type: 'tap', sound: true },
]

/** Every phase with every mix of what a state can hold. */
function* states(): Generator<VoiceState> {
  const flags = ['heard', 'hold', 'turn', 'streamed', 'listenFirst', 'cut', 'dictating', 'talkedOver', 'pauseIfEmpty', 'pending'] as const
  for (const phase of ['listening', 'transcribing', 'waiting', 'speaking'] as VoicePhase[]) {
    for (let mix = 0; mix < 1 << flags.length; mix++) {
      const on = Object.fromEntries(flags.map((f, i) => [f, !!(mix & (1 << i))])) as Record<(typeof flags)[number], boolean>
      if (on.pauseIfEmpty && phase !== 'transcribing') continue
      if (on.hold && phase !== 'listening' && phase !== 'transcribing') continue
      yield { ...openVoice().state, take: 2, lastSpoken: 'An answer.', ...on, pending: on.pending ? 'More.' : null, phase }
    }
  }
}

/** Why this step may pause: the person's own act, or the one exception. Null: it may not. */
function mayPause(state: VoiceState, event: VoiceEvent): string | null {
  if (event.type === 'tap' && state.phase === 'listening') return 'the person tapped'
  if (state.pauseIfEmpty && (event.type === 'transcribed' || event.type === 'transcribe-failed') && event.take === state.take) return 'the person tapped, and the take that tap ended is over'
  if (event.type === 'mic-failed') return 'EXCEPTION: no microphone to listen with'
  return null
}

const read = (path: string) => readFileSync(path, 'utf8')

describe('only the person pauses voice mode', () => {
  it('every event of the machine is tried here', () => {
    const types = read('web/src/voice/conversation-types.ts')
    const union = types.slice(types.indexOf('export type VoiceEvent'), types.indexOf('export interface Step'))
    const named = new Set([...union.matchAll(/\| \{ type: '([^']+)'/g)].map((m) => m[1]!))
    expect(named.size).toBeGreaterThan(10)
    expect([...named].filter((t) => !EVENTS.some((e) => e.type === t))).toEqual([])
  })

  it('from every state, on every event, paused is entered only by the person (or with no microphone)', () => {
    const why = new Set<string>()
    for (const state of states()) {
      for (const event of EVENTS) {
        const { state: next } = reduceVoice(state, event)
        if (next.phase !== 'paused') continue
        const reason = mayPause(state, event)
        expect(reason, `${JSON.stringify(event)} paused voice mode by itself, from ${JSON.stringify(state)}`).not.toBeNull()
        why.add(reason!)
      }
    }
    // Each of the ways is really walked.
    expect(why.size).toBe(3)
  })

  it('the engine is later than the page waits: it listens in a new take, nothing is sent, and the next sentence is', () => {
    const talked = [{ type: 'speech-start' }, { type: 'end-of-speech' }] as VoiceEvent[]
    const hearing = talked.reduce((s, e) => reduceVoice(s, e).state, openVoice().state)
    const failed = reduceVoice(hearing, { type: 'transcribe-failed', take: 1, error: 'Transcription timed out', kept: true })
    expect(failed.effects).toEqual([{ type: 'start-take', take: 2 }])
    // (The kept recording has its own line, with Try again: nothing is said twice.)
    expect(failed.state).toMatchObject({ phase: 'listening', take: 2, heard: false, error: null })
    // The engine's answer comes after all: it is an old take's.
    expect(reduceVoice(failed.state, { type: 'transcribed', take: 1, text: 'late words' })).toEqual({ state: failed.state, effects: [] })
    const next = talked.reduce((s, e) => reduceVoice(s, e).state, failed.state)
    expect(reduceVoice(next, { type: 'transcribed', take: 2, text: 'And this?' }).effects).toEqual([{ type: 'send', text: 'And this?' }])
  })

  it('a take not heard while a turn works or an answer waits: they may say it again first, then the answer has its turn', () => {
    const base: VoiceState = { ...openVoice().state, phase: 'transcribing', take: 2, heard: true, turn: true, streamed: true }
    const failed = reduceVoice({ ...base, pending: 'The rest.' }, { type: 'transcribe-failed', take: 2, error: 'e', kept: true }).state
    expect(failed).toMatchObject({ phase: 'listening', listenFirst: true, pending: 'The rest.' })
    expect(reduceVoice(failed, { type: 'piece', spoken: 'And more.' }).effects).toEqual([])
    expect(reduceVoice(failed, { type: 'take-quiet' }).effects).toEqual([{ type: 'leave-take' }, { type: 'speak', text: 'The rest.' }])
    const working = reduceVoice(base, { type: 'transcribe-failed', take: 2, error: 'e', kept: true }).state
    expect(reduceVoice(working, { type: 'take-quiet' }).state.phase).toBe('waiting')
  })

  it('while a dictation has the microphone a failure neither pauses nor lets go of what it holds', () => {
    const state: VoiceState = { ...openVoice().state, phase: 'transcribing', take: 2, heard: true, dictating: true, hold: true }
    const failed = reduceVoice(state, { type: 'transcribe-failed', take: 2, error: 'e', kept: true })
    expect(failed.state).toMatchObject({ phase: 'listening', dictating: true, hold: true })
    expect(reduceVoice(failed.state, { type: 'dictation', on: false }).effects.map((e) => e.type)).toContain('resume-speaking')
  })

  it('no code beside the machine makes it paused, and the machine has one way in', () => {
    const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const machine = code('web/src/voice/conversation-machine.ts')
    expect(machine.match(/phase: 'paused'/g)?.length, 'a second way into paused beside `pause`').toBe(1)
    for (const file of readdirSync('web/src/voice').filter((f) => f.endsWith('.ts') && f !== 'conversation-machine.ts')) {
      expect(code(`web/src/voice/${file}`), `${file} makes the conversation paused`).not.toMatch(/phase: 'paused'/)
    }
    const hook = code('web/src/hooks/useVoiceConversation.ts')
    expect(hook).not.toMatch(/phase: 'paused'/)
    // The state is only ever what the machine returned, or none (closed).
    expect([...hook.matchAll(/stateRef\.current = ([^;]+);/g)].map((m) => m[1])).toEqual(['step.state', 'null', 'step.state'])
    // A tap is the person's: one place says it, and only a key's press calls that.
    expect(hook.match(/type: 'tap'/g)?.length).toBe(1)
    expect(hook).toContain("const tap = useLeanCallback(() => dispatch({ type: 'tap', sound: takeHoldsSound() }), [dispatch]);")
    expect(hook).not.toMatch(/(?<!const )\btap\(/)
    // The one exception is said where a microphone is opened again, and nowhere else.
    expect(hook.match(/type: 'mic-failed'/g)?.length).toBe(1)
    expect(hook.slice(hook.indexOf('const reopenMic ='), hook.indexOf('const whereReadingStopped ='))).toContain("type: 'mic-failed'")
  })

  it('the press on the round key is the only thing that taps', () => {
    const uses: string[] = []
    for (const file of readdirSync('web/src', { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file)) continue
      for (const line of read(`web/src/${file}`).split('\n')) if (/\bvoice\w*(\.current)?\??\.tap\b/.test(line)) uses.push(`${file}: ${line.trim()}`)
    }
    expect(uses).toEqual(['components/sessions/VoiceConversationBar.tsx: onClick={voice.tap}'])
  })
})
