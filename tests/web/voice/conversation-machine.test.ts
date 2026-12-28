/**
 * Voice conversation's state machine (web/src/voice/conversation-machine.ts):
 * every path a conversation takes, and the effects each step asks for.
 */
import { describe, expect, it } from 'vitest'
import { openVoice, reduceVoice, type VoiceEvent, type VoiceState } from '../../../web/src/voice/conversation-machine'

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

describe('voice conversation', () => {
  it('opens listening with a take started', () => {
    const open = openVoice()
    expect(open.state.phase).toBe('listening')
    expect(open.effects).toEqual([{ type: 'start-take', take: 1 }])
  })

  it('a full round: talk, pause, send, answer read, listening again', () => {
    const { state, effects } = run([
      { type: 'speech-start' },
      { type: 'end-of-speech' },
      { type: 'transcribed', take: 1, text: ' What is on today? ' },
      { type: 'reply', spoken: 'Two meetings and a review.' },
      { type: 'speech-done' },
    ])
    expect(effects).toEqual(['finish-take', 'send', 'speak', 'start-take'])
    expect(state.phase).toBe('listening')
    expect(state.lastHeard).toBe('What is on today?')
    expect(state.lastSpoken).toBe('Two meetings and a review.')
    expect(state.take).toBe(2)
  })

  it('a pause before any speech does nothing; noise that transcribes to nothing keeps listening', () => {
    expect(run([{ type: 'end-of-speech' }]).state.phase).toBe('listening')
    const { state, effects } = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: '   ' }])
    expect(state.phase).toBe('listening')
    expect(effects).toEqual(['finish-take', 'start-take'])
  })

  it('talking over the answer stops it and listens, with the answer held', () => {
    const speaking = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'hi' }, { type: 'reply', spoken: 'Hello.' }]).state
    const { state, effects } = run([{ type: 'barge-in' }], speaking)
    expect(effects).toEqual(['hold-speaking', 'start-take'])
    expect(state).toMatchObject({ phase: 'listening', hold: true, listenFirst: true })
    // The interrupted voice's late end does not start another take.
    expect(run([{ type: 'speech-done' }], state).effects).toEqual([])
  })

  it('a late transcription of an older take is dropped', () => {
    const transcribing = run([{ type: 'speech-start' }, { type: 'end-of-speech' }]).state
    expect(run([{ type: 'transcribed', take: 0, text: 'old' }], transcribing).state.phase).toBe('transcribing')
  })

  it('an answer never cuts in while the person is talking', () => {
    const talking = run([{ type: 'speech-start' }]).state
    const { state, effects } = run([{ type: 'reply', spoken: 'Report.' }], talking)
    expect(state.phase).toBe('listening')
    expect(effects).toEqual([])
  })

  it('an answer of a turn the session started itself is read while the person is quiet', () => {
    const { state, effects } = run([{ type: 'reply', spoken: 'The build finished.' }])
    expect(state.phase).toBe('speaking')
    expect(effects).toEqual(['leave-take', 'speak'])
  })

  it('an answer with nothing speakable goes back to listening', () => {
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'hi' }]).state
    const { state, effects } = run([{ type: 'reply', spoken: null }], waiting)
    expect(state.phase).toBe('listening')
    expect(effects).toEqual(['start-take'])
  })

  it('the button: send now, stop listening, say more, interrupt, talk again', () => {
    expect(run([{ type: 'speech-start' }, { type: 'tap' }]).effects).toEqual(['finish-take'])
    const paused = run([{ type: 'tap' }])
    expect(paused.state.phase).toBe('paused')
    expect(paused.effects).toEqual(['leave-take'])
    expect(run([{ type: 'tap' }], paused.state).state.phase).toBe('listening')
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'hi' }]).state
    expect(run([{ type: 'tap' }], waiting).state.phase).toBe('listening')
    const speaking = run([{ type: 'reply', spoken: 'Hello.' }]).state
    expect(run([{ type: 'tap' }], speaking).effects).toEqual(['stop-speaking', 'start-take'])
    const transcribing = run([{ type: 'speech-start' }, { type: 'end-of-speech' }]).state
    expect(run([{ type: 'tap' }], transcribing).effects).toEqual([])
  })

  it('a failure listens again with its sentence, which goes when they next speak; one whose recording is kept has a line of its own', () => {
    const failed = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribe-failed', take: 1, error: 'Could not hear that' }]).state
    expect(failed.phase).toBe('listening')
    expect(failed.error).toBe('Could not hear that')
    expect(run([{ type: 'speech-start' }], failed).state.error).toBeNull()
    const sendFailed = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'hi' }, { type: 'send-failed', error: 'offline' }]).state
    expect(sendFailed).toMatchObject({ phase: 'listening', error: 'offline', turn: false })
    const speakFailed = run([{ type: 'reply', spoken: 'x' }, { type: 'speak-failed', error: 'no voice' }]).state
    expect(speakFailed.phase).toBe('listening')
    expect(speakFailed.error).toBe('no voice')
  })

  it('paused stays paused: an answer is kept for Replay, never read on its own', () => {
    const paused = run([{ type: 'tap' }]).state
    const { state, effects } = run([{ type: 'reply', spoken: 'Typed turn done.' }], paused)
    expect(state.phase).toBe('paused')
    expect(state.lastSpoken).toBe('Typed turn done.')
    expect(effects).toEqual([])
    // Replay is the person's own ask: it reads, then listens.
    const replayed = run([{ type: 'replay', spoken: 'Typed turn done.' }], state)
    expect(replayed.state.phase).toBe('speaking')
    expect(replayed.effects).toEqual(['speak'])
    expect(run([{ type: 'speech-done' }], replayed.state).state.phase).toBe('listening')
    // Never over the person's words.
    const talking = run([{ type: 'speech-start' }]).state
    expect(run([{ type: 'replay', spoken: 'x' }], talking).state.phase).toBe('listening')
  })

  it('a stopped turn (nothing to say) goes back to listening from waiting only', () => {
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'hi' }]).state
    expect(run([{ type: 'reply', spoken: null }], waiting).state.phase).toBe('listening')
    const listening = run([]).state
    expect(run([{ type: 'reply', spoken: null }], listening).effects).toEqual([])
  })

  it('an answer that comes while another is read is read next, never lost', () => {
    const speaking = run([{ type: 'reply', spoken: 'Old answer.' }]).state
    const held = run([{ type: 'reply', spoken: 'New answer.' }], speaking)
    expect(held.state.phase).toBe('speaking')
    expect(held.state.pending).toBe('New answer.')
    const next = run([{ type: 'speech-done' }], held.state)
    expect(next.state.phase).toBe('speaking')
    expect(next.state.lastSpoken).toBe('New answer.')
    expect(next.effects).toEqual(['speak'])
    expect(run([{ type: 'speech-done' }], next.state).state.phase).toBe('listening')
    // An answer that came while they talked: dropped once they send something new.
    const talking = run([{ type: 'speech-start' }, { type: 'reply', spoken: 'Stale.' }, { type: 'end-of-speech' }]).state
    expect(run([{ type: 'transcribed', take: talking.take, text: 'next question' }], talking).state.pending).toBeNull()
    // Only a cough: the answer is read.
    expect(run([{ type: 'transcribed', take: talking.take, text: '' }], talking).state.lastSpoken).toBe('Stale.')
  })

  it('a mic that does not open again pauses with its sentence', () => {
    const { state } = run([{ type: 'mic-failed', error: 'The microphone did not open: gone' }])
    expect(state.phase).toBe('paused')
    expect(state.error).toContain('did not open')
  })

  // 2026-12-21, the user: "why did it become paused after I said nothing for a while? Only the user says so."
  it('nothing but the person pauses it: no event of silence exists, and listening with nothing heard stays listening', () => {
    const paths: VoiceEvent[][] = [[{ type: 'take-quiet' }], [{ type: 'barge-in' }], [{ type: 'speech-done' }], [{ type: 'run-stopped' }], [{ type: 'reply', spoken: null }]]
    for (const events of paths) expect(run(events).state.phase, JSON.stringify(events)).toBe('listening')
  })

  it('words while the session works open a take, as a tap there does, and the turn goes on', () => {
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'do it' }]).state
    expect(waiting.phase).toBe('waiting')
    const talked = run([{ type: 'barge-in' }], waiting)
    expect(talked.state).toMatchObject({ phase: 'listening', heard: false, listenFirst: true, turn: true })
    expect(talked.effects).toEqual(['start-take'])
    expect(talked.state).toEqual(run([{ type: 'tap' }], waiting).state)
    // The answer does not start over what they say: a piece that comes now is not read.
    expect(run([{ type: 'piece', spoken: 'Working.' }], talked.state).effects).toEqual([])
  })

  // Review of 2026-12-21: a noise that opened a take while the session worked left its whole streamed answer unread.
  describe('pieces that come while a take the person asked for is open', () => {
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'do it' }]).state
    const taken = run([{ type: 'barge-in' }], waiting).state

    it('are read when nobody spoke after all, the last line with them: nothing of the answer is lost', () => {
      const ended = run([{ type: 'piece', spoken: 'First part.' }, { type: 'piece', spoken: 'Second part.' }, { type: 'reply', spoken: 'The rest is on screen.', streamed: true }], taken)
      expect(ended.effects).toEqual([])
      expect(ended.state).toMatchObject({ phase: 'listening', turn: false, pending: 'First part. Second part. The rest is on screen.' })
      const read = run([{ type: 'take-quiet' }], ended.state)
      expect(read.effects).toEqual(['leave-take', 'speak'])
      expect(read.state).toMatchObject({ phase: 'speaking', lastSpoken: 'First part. Second part. The rest is on screen.', pending: null })
      // Then it listens, as after any answer.
      expect(run([{ type: 'speech-done' }], read.state).state.phase).toBe('listening')
    })

    it('are read while the turn still works, and its later pieces join them', () => {
      const read = run([{ type: 'piece', spoken: 'First part.' }, { type: 'take-quiet' }], taken)
      expect(read.state).toMatchObject({ phase: 'speaking', lastSpoken: 'First part.', turn: true, streamed: true })
      const more = run([{ type: 'piece', spoken: 'Second part.' }], read.state)
      expect(more.effects).toEqual(['enqueue'])
      expect(more.state.lastSpoken).toBe('First part. Second part.')
      expect(run([{ type: 'speech-done' }], more.state).state.phase).toBe('waiting')
    })

    it('are read when the take held a noise and no words', () => {
      const noise = run([{ type: 'piece', spoken: 'First part.' }, { type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'piece', spoken: 'Second part.' }, { type: 'transcribed', take: taken.take, text: '' }], taken)
      expect(noise.state).toMatchObject({ phase: 'speaking', lastSpoken: 'First part. Second part.' })
    })

    it('are dropped when the person said something new, or stopped the turn', () => {
      const said = run([{ type: 'piece', spoken: 'First part.' }, { type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: taken.take, text: 'wait, something else' }], taken)
      expect(said.state).toMatchObject({ phase: 'waiting', pending: null })
      const stopped = run([{ type: 'piece', spoken: 'First part.' }, { type: 'run-stopped' }, { type: 'take-quiet' }], taken)
      expect(stopped.state).toMatchObject({ phase: 'listening', pending: null })
      expect(stopped.effects).not.toContain('speak')
    })

    it('a last line alone is not worth cutting in', () => {
      const line = run([{ type: 'reply', spoken: 'The rest is on screen.', streamed: true }, { type: 'take-quiet' }], taken)
      expect(line.state.phase).toBe('listening')
      expect(line.effects).toEqual([])
    })
  })

  it('a take they asked for and said nothing into gives way: the turn\'s answer is read again', () => {
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'do it' }]).state
    // A cough while it worked opened a take; nobody spoke.
    const quiet = run([{ type: 'barge-in' }, { type: 'take-quiet' }], waiting)
    expect(quiet.state).toMatchObject({ phase: 'waiting', listenFirst: false, turn: true })
    expect(quiet.effects).toEqual(['start-take', 'leave-take'])
    expect(run([{ type: 'piece', spoken: 'Here it is.' }], quiet.state).state.phase).toBe('speaking')
    // An answer that had ended meanwhile is read.
    const held = run([{ type: 'barge-in' }, { type: 'reply', spoken: 'All done.' }], waiting).state
    expect(held).toMatchObject({ phase: 'listening', pending: 'All done.' })
    expect(run([{ type: 'take-quiet' }], held).state).toMatchObject({ phase: 'speaking', lastSpoken: 'All done.' })
    // With no turn running it keeps listening, and an answer may start again.
    const idle = run([{ type: 'reply', spoken: 'Hi.' }, { type: 'tap' }, { type: 'take-quiet' }])
    expect(idle.state).toMatchObject({ phase: 'listening', listenFirst: false })
    // Words were heard: it is theirs, and nothing takes it back.
    const heard = run([{ type: 'barge-in' }, { type: 'speech-start' }], waiting).state
    expect(run([{ type: 'take-quiet' }], heard).state).toBe(heard)
  })

  it('every event in every phase gives a state (no phase is a dead end)', () => {
    const events: VoiceEvent[] = [
      { type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'x' },
      { type: 'transcribe-failed', take: 1, error: 'e' }, { type: 'send-failed', error: 'e' }, { type: 'reply', spoken: 'x' },
      { type: 'reply', spoken: null }, { type: 'barge-in' }, { type: 'speech-done' }, { type: 'speak-failed', error: 'e' },
      { type: 'tap' }, { type: 'take-quiet' }, { type: 'replay', spoken: 'x' }, { type: 'mic-failed', error: 'e' },
      { type: 'piece', spoken: 'x' }, { type: 'reply', spoken: 'x', streamed: true }, { type: 'reply', spoken: null, streamed: true },
      { type: 'run-stopped' }, { type: 'stop-word' },
    ]
    const base = openVoice().state
    for (const phase of ['listening', 'transcribing', 'waiting', 'speaking', 'paused'] as const) {
      for (const [heard, turn] of [[false, false], [true, false], [false, true], [true, true]] as const) {
        for (const e of events) {
          const step = reduceVoice({ ...base, phase, heard, turn }, e)
          expect(['listening', 'transcribing', 'waiting', 'speaking', 'paused']).toContain(step.state.phase)
        }
        // From any phase, a tap and at most one more event lead back to listening.
        const tapped = reduceVoice({ ...base, phase, heard, turn }, { type: 'tap' }).state
        const back = tapped.phase === 'listening' ? tapped : reduceVoice(tapped, { type: 'tap' }).state
        if (phase !== 'transcribing') expect(back.phase === 'listening' || back.phase === 'transcribing').toBe(true)
      }
    }
  })
})

/** Sent and waiting on the turn's answer. */
const sent = () => run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'check the build' }]).state

describe('voice conversation: the answer read as it streams', () => {
  it('a send starts a turn; the first piece speaks at once; the next joins the queue', () => {
    const waiting = sent()
    expect(waiting.turn).toBe(true)
    const first = reduceVoice(waiting, { type: 'piece', spoken: 'Got it, checking the build.' })
    expect(first.state.phase).toBe('speaking')
    expect(first.effects).toEqual([{ type: 'enqueue', text: 'Got it, checking the build.' }])
    const second = reduceVoice(first.state, { type: 'piece', spoken: 'It is running.' })
    expect(second.state.phase).toBe('speaking')
    expect(second.effects).toEqual([{ type: 'enqueue', text: 'It is running.' }])
    // What is shown is the turn so far.
    expect(second.state.lastSpoken).toBe('Got it, checking the build. It is running.')
  })

  it('done speaking while the turn still works: back to waiting, not listening; the turn end then listens', () => {
    const speaking = run([{ type: 'piece', spoken: 'On it.' }], sent()).state
    const done = run([{ type: 'speech-done' }], speaking)
    expect(done.state.phase).toBe('waiting')
    expect(done.effects).toEqual([])
    // The turn ends with nothing more to say: listen.
    const ended = run([{ type: 'reply', spoken: null, streamed: true }], done.state)
    expect(ended.state.phase).toBe('listening')
    expect(ended.state.turn).toBe(false)
    expect(ended.effects).toEqual(['start-take'])
  })

  it('more pieces after a wait speak again, and the shown text keeps the whole turn', () => {
    const waitingAgain = run([{ type: 'piece', spoken: 'On it.' }, { type: 'speech-done' }], sent()).state
    const again = run([{ type: 'piece', spoken: 'The build passed.' }], waitingAgain)
    expect(again.state.phase).toBe('speaking')
    expect(again.effects).toEqual(['enqueue'])
    expect(again.state.lastSpoken).toBe('On it. The build passed.')
  })

  it('the turn end while speaking adds its last line and the drain then listens', () => {
    const speaking = run([{ type: 'piece', spoken: 'All done.' }], sent()).state
    const ended = reduceVoice(speaking, { type: 'reply', spoken: 'The rest is on screen.', streamed: true })
    expect(ended.state.phase).toBe('speaking')
    expect(ended.effects).toEqual([{ type: 'enqueue', text: 'The rest is on screen.' }])
    expect(ended.state.turn).toBe(false)
    expect(ended.state.lastSpoken).toBe('All done. The rest is on screen.')
    expect(run([{ type: 'speech-done' }], ended.state).state.phase).toBe('listening')
    // Nothing to add: it keeps saying what it says, then listens.
    const quiet = run([{ type: 'reply', spoken: null, streamed: true }], speaking)
    expect(quiet.effects).toEqual([])
    expect(run([{ type: 'speech-done' }], quiet.state).state.phase).toBe('listening')
  })

  it('the last line after a wait is said alone, then it listens', () => {
    const waitingAgain = run([{ type: 'piece', spoken: 'Done.' }, { type: 'speech-done' }], sent()).state
    const line = reduceVoice(waitingAgain, { type: 'reply', spoken: 'The rest is on screen.', streamed: true })
    expect(line.state.phase).toBe('speaking')
    expect(line.effects).toEqual([{ type: 'enqueue', text: 'The rest is on screen.' }])
    expect(run([{ type: 'speech-done' }], line.state).state.phase).toBe('listening')
  })

  it('Chinese pieces join with no space', () => {
    const zh1 = '\u597d\u7684\u3002'
    const zh2 = '\u6d4b\u8bd5\u901a\u8fc7\u4e86\u3002'
    expect(run([{ type: 'piece', spoken: zh1 }, { type: 'piece', spoken: zh2 }], sent()).state.lastSpoken).toBe(zh1 + zh2)
  })

  it('a piece never cuts in while the person talks or a take is transcribing', () => {
    const talking = run([{ type: 'speech-start' }]).state
    const dropped = run([{ type: 'piece', spoken: 'Hello.' }], talking)
    expect(dropped.state.phase).toBe('listening')
    expect(dropped.effects).toEqual([])
    expect(dropped.state.lastSpoken).toBeNull()
    const transcribing = run([{ type: 'speech-start' }, { type: 'end-of-speech' }]).state
    const held = run([{ type: 'piece', spoken: 'Hello.' }], transcribing)
    expect(held.state.phase).toBe('transcribing')
    expect(held.effects).toEqual([])
  })

  it('a piece of a turn the session started itself is read while the person is quiet, and marks the turn running', () => {
    const { state, effects } = run([{ type: 'piece', spoken: 'The build finished.' }])
    expect(state.phase).toBe('speaking')
    expect(state.turn).toBe(true)
    expect(effects).toEqual(['leave-take', 'enqueue'])
    expect(run([{ type: 'speech-done' }], state).state.phase).toBe('waiting')
  })

  it('paused keeps pieces for Replay only', () => {
    const paused = run([{ type: 'tap' }]).state
    const { state, effects } = run([{ type: 'piece', spoken: 'One.' }, { type: 'piece', spoken: 'Two.' }, { type: 'reply', spoken: 'The rest is on screen.', streamed: true }], paused)
    expect(state.phase).toBe('paused')
    expect(effects).toEqual([])
    expect(state.lastSpoken).toBe('One. Two. The rest is on screen.')
    expect(state.turn).toBe(false)
  })

  it('a tap on a running turn stops the voice and ends the message being read; talking over it holds it, muting nothing yet', () => {
    const speaking = run([{ type: 'piece', spoken: 'Checking.' }], sent()).state
    const { state, effects } = run([{ type: 'barge-in' }], speaking)
    expect(effects).toEqual(['hold-speaking', 'start-take'])
    expect(state).toMatchObject({ phase: 'listening', hold: true, turn: true })
    // The tap is a cut at once; with no turn running nothing is muted.
    expect(run([{ type: 'tap' }], speaking).effects).toEqual(['stop-speaking', 'mute-begun', 'start-take'])
    expect(run([{ type: 'tap' }], speaking).state.hold).toBeFalsy()
    const replaying = run([{ type: 'reply', spoken: 'Old.' }]).state
    expect(run([{ type: 'tap' }], replaying).effects).toEqual(['stop-speaking', 'start-take'])
  })

  it('the bar Stop while the answer streams stops the voice and listens; while waiting it listens', () => {
    const speaking = run([{ type: 'piece', spoken: 'Checking.' }], sent()).state
    const stopped = run([{ type: 'run-stopped' }], speaking)
    expect(stopped.effects).toEqual(['stop-speaking', 'mute-turn', 'start-take'])
    expect(stopped.state.turn).toBe(false)
    const waiting = run([{ type: 'run-stopped' }], sent())
    expect(waiting.state.phase).toBe('listening')
    expect(waiting.effects).toEqual(['start-take'])
    // Its interrupted result that follows reads nothing.
    expect(run([{ type: 'reply', spoken: null }], waiting.state).effects).toEqual([])
  })

  it('a whole answer (nothing streamed) still works as before and ends the turn', () => {
    const { state, effects } = run([{ type: 'reply', spoken: 'Two meetings.' }, { type: 'speech-done' }], sent())
    expect(effects).toEqual(['speak', 'start-take'])
    expect(state.phase).toBe('listening')
    expect(state.turn).toBe(false)
  })

  it('a whole answer that comes while pieces play is read after them', () => {
    const speaking = run([{ type: 'piece', spoken: 'On it.' }], sent()).state
    const held = run([{ type: 'reply', spoken: 'The whole answer.' }], speaking)
    expect(held.state.pending).toBe('The whole answer.')
    const next = run([{ type: 'speech-done' }], held.state)
    expect(next.effects).toEqual(['speak'])
    expect(run([{ type: 'speech-done' }], next.state).state.phase).toBe('listening')
  })

  it('a new send starts a fresh turn text', () => {
    const afterFirst = run([{ type: 'piece', spoken: 'First turn.' }, { type: 'reply', spoken: null, streamed: true }, { type: 'speech-done' }], sent()).state
    expect(afterFirst.phase).toBe('listening')
    const second = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: afterFirst.take, text: 'and then?' }, { type: 'piece', spoken: 'Second turn.' }], afterFirst).state
    expect(second.lastSpoken).toBe('Second turn.')
  })

  it('after talking over the voice, nothing starts speaking into the take the person asked for', () => {
    const speaking = run([{ type: 'piece', spoken: 'Checking.' }], sent()).state
    const listening = run([{ type: 'barge-in' }], speaking).state
    expect(listening.listenFirst).toBe(true)
    // A late piece and a whole answer: neither cuts in; the answer waits as pending.
    const piece = run([{ type: 'piece', spoken: 'Late.' }], listening)
    expect(piece.effects).toEqual([])
    expect(piece.state.phase).toBe('listening')
    const reply = run([{ type: 'reply', spoken: 'Whole answer.' }], listening)
    expect(reply.effects).toEqual([])
    expect(reply.state.pending).toBe('Whole answer.')
    // Only a cough came: the answer it was reading goes on, and the one that came meanwhile is read after it.
    const cough = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: reply.state.take, text: '' }], reply.state)
    expect(cough.effects).toEqual(['finish-take', 'resume-speaking'])
    expect(cough.state.phase).toBe('speaking')
    expect(cough.state.lastSpoken).toBe('Checking. Whole answer.')
  })

  it('a tap while it works (to say more) holds pieces back the same way', () => {
    const listening = run([{ type: 'tap' }], sent()).state
    expect(listening.listenFirst).toBe(true)
    expect(run([{ type: 'piece', spoken: 'Hi.' }], listening).effects).toEqual([])
    // A take that ends with words sends them, and the next answer is read again.
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: listening.take, text: 'also this' }], listening).state
    expect(waiting.listenFirst).toBe(false)
    expect(run([{ type: 'piece', spoken: 'On it.' }], waiting).effects).toEqual(['enqueue'])
  })

  it('a result that ends only an older turn keeps waiting for the newer one', () => {
    const waiting = sent()
    const streamed = run([{ type: 'reply', spoken: null, streamed: true, continues: true }], waiting)
    expect(streamed.state.phase).toBe('waiting')
    expect(streamed.state.turn).toBe(true)
    expect(streamed.effects).toEqual([])
    const whole = run([{ type: 'reply', spoken: null, continues: true }], waiting)
    expect(whole.state.phase).toBe('waiting')
    // Said, then the voice runs out: back to waiting, since the newer turn still works.
    const said = run([{ type: 'reply', spoken: 'Old answer.', continues: true }, { type: 'speech-done' }], waiting)
    expect(said.state.phase).toBe('waiting')
  })
})

describe('a tap never drops words, and never sends words nobody meant to send', () => {
  const states = (): VoiceState[] => {
    const listening = openVoice().state
    const heard = run([{ type: 'speech-start' }]).state
    const transcribing = run([{ type: 'speech-start' }, { type: 'end-of-speech' }]).state
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'hi' }]).state
    const speaking = run([{ type: 'reply', spoken: 'Hello.' }], waiting).state
    const overTheVoice = run([{ type: 'barge-in' }], speaking).state
    const sayMore = run([{ type: 'tap' }], waiting).state
    const paused = run([{ type: 'tap' }], listening).state
    return [listening, heard, transcribing, waiting, speaking, overTheVoice, sayMore, paused]
  }

  // The class: in no state does a tap drop a take that picked up sound. A new state or a new
  // tap branch that discards such a take fails here.
  it.each(states().map((s, i) => [i, s.phase, s] as const))('state %i (%s): a tap on a take with sound discards nothing', (_i, _phase, state) => {
    const step = reduceVoice(state, { type: 'tap', sound: true })
    expect(step.effects.map((e) => e.type)).not.toContain('leave-take')
  })

  it('no speech reported but sound in the take: it is transcribed, and its words are kept in the composer, not sent', () => {
    const steps = [{ type: 'tap', sound: true }, { type: 'transcribed', take: 1, text: ' stop there ' }] as const
    const { state, effects } = run([...steps])
    expect(effects).toEqual(['finish-take', 'keep-words'])
    expect(reduceVoice(run([steps[0]]).state, steps[1]).effects).toEqual([{ type: 'keep-words', text: 'stop there' }])
    expect(state.phase).toBe('paused')
    expect(state.pauseIfEmpty).toBe(false)
    expect(state.turn).toBeFalsy()
  })

  // The class: whatever the engine makes of a take no speech was reported for (a noise misheard as
  // "Thank you."), it never goes out as a message on its own.
  it.each(['Thank you.', 'ok', 'a whole sentence of real words'])('a tap-to-pause take that transcribes to %j sends nothing', (text) => {
    const { effects } = run([{ type: 'tap', sound: true }, { type: 'transcribed', take: 1, text }])
    expect(effects).not.toContain('send')
  })

  it('that take failing to transcribe pauses, as the tap asked, and an answer that came meanwhile is kept for Replay', () => {
    const { state, effects } = run([{ type: 'tap', sound: true }, { type: 'reply', spoken: 'Done.' }, { type: 'transcribe-failed', take: 1, error: 'Not transcribed: timeout' }])
    expect(state).toMatchObject({ phase: 'paused', error: 'Not transcribed: timeout', lastSpoken: 'Done.', pending: null })
    expect(effects).toEqual(['finish-take'])
  })

  it('the same take with no words in it pauses, as the tap asked', () => {
    const { state, effects } = run([{ type: 'tap', sound: true }, { type: 'transcribed', take: 1, text: '  ' }])
    expect(effects).toEqual(['finish-take'])
    expect(state.phase).toBe('paused')
    // The next tap listens again, and noise in that take keeps listening as before.
    const next = run([{ type: 'tap' }, { type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 2, text: '' }], state)
    expect(next.state.phase).toBe('listening')
  })

  it('an answer that came while that take was transcribed is kept for Replay when it pauses', () => {
    const { state } = run([{ type: 'tap', sound: true }, { type: 'reply', spoken: 'Done.' }, { type: 'transcribed', take: 1, text: '' }])
    expect(state.phase).toBe('paused')
    expect(state.lastSpoken).toBe('Done.')
    expect(state.pending).toBeNull()
  })

  it('after talking over the voice, a tap on words the voice activity missed keeps them', () => {
    const waiting = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'hi' }]).state
    const { state, effects } = run([{ type: 'reply', spoken: 'A long answer.' }, { type: 'barge-in' }, { type: 'tap', sound: true }, { type: 'transcribed', take: 2, text: 'wait, go back' }], waiting)
    expect(effects).toEqual(['speak', 'hold-speaking', 'start-take', 'finish-take', 'stop-speaking', 'keep-words'])
    expect(state.phase).toBe('paused')
  })

  it('a silent take still pauses at once', () => {
    const { state, effects } = run([{ type: 'tap', sound: false }])
    expect(effects).toEqual(['leave-take'])
    expect(state.phase).toBe('paused')
  })
})

// 2026-12-28: the first sentence is the session's own now, so a tap on "I will look at the log first" fell on the
// answer itself, and with nothing said after it the whole answer, a minute later, went unread.
describe('the first sentence is cut while the session still works', () => {
  const first = run([{ type: 'piece', spoken: 'I will look at the log first.' }], sent()).state
  it('by a tap with nothing said after it: what the session says next is read', () => {
    const cutNow = run([{ type: 'tap' }], first)
    expect(cutNow.effects).toEqual(['stop-speaking', 'mute-begun', 'start-take'])
    // Quiet, then the answer.
    const quiet = run([{ type: 'take-quiet' }], cutNow.state)
    expect(quiet.state).toMatchObject({ phase: 'waiting', turn: true })
    expect(run([{ type: 'piece', spoken: 'It is the lock.' }], quiet.state).effects).toEqual(['enqueue'])
    // The answer while the take is still open: kept, then read.
    const kept = run([{ type: 'piece', spoken: 'It is the lock.' }, { type: 'take-quiet' }], cutNow.state)
    expect(kept.effects).toEqual(['leave-take', 'speak'])
    // A sound in the take that held no words.
    const noise = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'piece', spoken: 'It is the lock.' }, { type: 'transcribed', take: cutNow.state.take, text: '' }], cutNow.state)
    expect(noise.effects).toEqual(['finish-take', 'speak'])
  })

  it('with words after it: the rest of what was cut is dropped, then the send opens the turn for the answer to them', () => {
    const cutNow = run([{ type: 'tap' }], first).state
    const said = run([{ type: 'piece', spoken: 'It is the lock.' }, { type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: cutNow.take, text: 'the other log' }], cutNow)
    expect(said.effects).toEqual(['finish-take', 'mute-turn', 'send'])
    expect(run([{ type: 'piece', spoken: 'Then that one.' }], said.state).effects).toEqual(['enqueue'])
  })

  it('with words that took a second take to be heard: the rest of what was cut is dropped all the same', () => {
    const cutNow = run([{ type: 'tap' }], first).state
    const failed = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribe-failed', take: cutNow.take, error: 'no engine' }, { type: 'piece', spoken: 'It is the lock.' }], cutNow).state
    const said = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: failed.take, text: 'the other log' }], failed)
    expect(said.effects).toEqual(['finish-take', 'mute-turn', 'send'])
  })

  it('and the turn ends, or nothing was said: later words mute nothing more', () => {
    const cutNow = run([{ type: 'tap' }], first).state
    for (const over of [{ type: 'take-quiet' }, { type: 'reply', spoken: null, streamed: true }] as VoiceEvent[]) expect(run([over], cutNow).state.cut, over.type).toBeFalsy()
  })

  it('with only "stop" after it: nothing more of the turn is read', () => {
    const cutNow = run([{ type: 'tap' }], first).state
    const said = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: cutNow.take, text: 'stop', stop: true }], cutNow)
    expect(said.effects).toEqual(['finish-take', 'mute-turn', 'start-take'])
  })
})

describe('a stop word said alone over the answer cuts it wherever it stands', () => {
  const speaking = run([{ type: 'piece', spoken: 'First part.' }], sent()).state
  const whole = run([{ type: 'reply', spoken: 'Hello there.' }]).state

  it('while it is read: the voice stops for good, the rest of the turn is muted, and it listens', () => {
    const step = reduceVoice(speaking, { type: 'stop-word' })
    expect(step.effects).toEqual([{ type: 'stop-speaking' }, { type: 'mute-turn' }, { type: 'start-take', take: speaking.take + 1 }])
    expect(step.state).toMatchObject({ phase: 'listening', listenFirst: true, heard: false })
    expect(step.state.hold).toBeFalsy()
    // An answer whose turn is over has nothing left to mute.
    expect(reduceVoice(whole, { type: 'stop-word' }).effects.map((e) => e.type)).toEqual(['stop-speaking', 'start-take'])
  })

  it('while a sound holds it (the take is still deciding): it is cut, the take goes on, and a quiet take does not bring it back', () => {
    const held = run([{ type: 'barge-in' }], speaking).state
    expect(held).toMatchObject({ phase: 'listening', hold: true })
    const step = reduceVoice(held, { type: 'stop-word' })
    expect(step.effects).toEqual([{ type: 'stop-speaking' }, { type: 'mute-turn' }])
    expect(step.state).toMatchObject({ phase: 'listening', take: held.take })
    expect(step.state.hold).toBeFalsy()
    // "Stop, stop": the second one finds nothing held and changes nothing.
    expect(reduceVoice(step.state, { type: 'stop-word' })).toEqual({ state: step.state, effects: [] })
    expect(reduceVoice(step.state, { type: 'take-quiet' }).effects.map((e) => e.type)).not.toContain('resume-speaking')
    expect(reduceVoice(step.state, { type: 'transcribed', take: step.state.take, text: '' }).effects.map((e) => e.type)).not.toContain('resume-speaking')
  })

  // Review of 2026-12-22: the held answer was let go but a piece that came during the hold stayed waiting, and six
  // quiet seconds later it was read: the answer started again by itself after "stop".
  it('a piece that came while the answer was held is not read after the stop, by a quiet take or an empty one; Replay still has it', () => {
    const held = run([{ type: 'barge-in' }, { type: 'piece', spoken: 'Second part.' }], speaking).state
    expect(held).toMatchObject({ phase: 'listening', hold: true, pending: 'Second part.' })
    const stopped = reduceVoice(held, { type: 'stop-word' }).state
    expect(stopped.pending ?? null).toBeNull()
    expect(stopped.lastSpoken).toBe('First part. Second part.')
    const voices = ['speak', 'enqueue', 'resume-speaking']
    const heardSpeech = reduceVoice(stopped, { type: 'speech-start' }).state
    const after = [
      reduceVoice(stopped, { type: 'take-quiet' }),
      reduceVoice(reduceVoice(heardSpeech, { type: 'end-of-speech' }).state, { type: 'transcribed', take: stopped.take, text: '' }),
    ]
    for (const step of after) expect(step.effects.map((e) => e.type).filter((t) => voices.includes(t))).toEqual([])
  })

  // 2026-12-27: a lone "Stop." that a take over the answer had heard as speech went to the session as a message, half
  // a second after the answer stopped. The page tells the machine when the words of such a take only ask to stop
  // (useVoiceConversation.ts `onlyAsksToStop`): `transcribed` with `stop`.
  describe('a take over the answer whose words only asked to stop is no message', () => {
    const said = (from: VoiceState) => run([{ type: 'speech-start' }, { type: 'end-of-speech' }], from).state
    const stop = (from: VoiceState) => reduceVoice(from, { type: 'transcribed', take: from.take, text: 'Stop.', stop: true })

    it('a take that holds the answer: the answer is cut once, the rest of the turn muted, nothing sent, and it listens', () => {
      const held = said(run([{ type: 'barge-in' }], speaking).state)
      expect(held).toMatchObject({ phase: 'transcribing', hold: true })
      const step = stop(held)
      expect(step.effects).toEqual([{ type: 'stop-speaking' }, { type: 'mute-turn' }, { type: 'start-take', take: held.take + 1 }])
      expect(step.state).toMatchObject({ phase: 'listening', heard: false, pending: null })
      expect(step.state.hold).toBeFalsy()
      // The listener beside the mic read the same word first: it cut the answer, and the take adds nothing to that.
      const cutFirst = reduceVoice(held, { type: 'stop-word' })
      expect(cutFirst.effects).toEqual([{ type: 'stop-speaking' }, { type: 'mute-turn' }])
      // (The turn is muted a second time, which changes nothing; never a second stop of the voice, and nothing sent.)
      expect(stop(cutFirst.state).effects).toEqual([{ type: 'mute-turn' }, { type: 'start-take', take: held.take + 1 }])
    })

    it('a take over the answer (a mic that hears the speaker, or the take the stop word opened): nothing sent, and it listens', () => {
      for (const cut of [{ type: 'barge-in', cut: true }, { type: 'stop-word' }] as VoiceEvent[]) {
        const taken = said(reduceVoice(speaking, cut).state)
        const step = stop(taken)
        // (A loud sound held the answer, so the stop is what cuts it; the stop word cut it already.)
        const cuts = cut.type === 'barge-in' ? [{ type: 'stop-speaking' }] : []
        expect(step.effects).toEqual([...cuts, { type: 'mute-turn' }, { type: 'start-take', take: taken.take + 1 }])
        expect(step.state).toMatchObject({ phase: 'listening', heard: false })
        // Its words as plain words would have gone to the session, the rest of the cut turn unread.
        expect(reduceVoice(taken, { type: 'transcribed', take: taken.take, text: 'Stop.' }).effects).toEqual([...cuts, { type: 'mute-turn' }, { type: 'send', text: 'Stop.' }])
      }
    })

    it('what came of the answer while the take was heard is not read, and stays in what Replay reads', () => {
      // Its first sentence was cut by the word, and the next piece came meanwhile.
      const first = reduceVoice(sent(), { type: 'piece', spoken: 'Looking at the build.' }).state
      const taken = run([{ type: 'barge-in', cut: true }, { type: 'speech-start' }, { type: 'piece', spoken: 'It passed.' }, { type: 'end-of-speech' }], first).state
      expect(taken).toMatchObject({ phase: 'transcribing', pending: 'It passed.' })
      const step = stop(taken)
      expect(step.effects).toEqual([{ type: 'stop-speaking' }, { type: 'mute-turn' }, { type: 'start-take', take: taken.take + 1 }])
      expect(step.state).toMatchObject({ phase: 'listening', pending: null, lastSpoken: 'Looking at the build. It passed.' })
      // The same through a mic the browser cancels: what is said and what came behind it are cut as one.
      const held = run([{ type: 'barge-in' }, { type: 'speech-start' }, { type: 'piece', spoken: 'It passed.' }, { type: 'end-of-speech' }], first).state
      expect(stop(held).effects).toEqual([{ type: 'stop-speaking' }, { type: 'mute-turn' }, { type: 'start-take', take: held.take + 1 }])
    })

    it('said between two pieces of the answer: the rest of it is not read', () => {
      const between = run([{ type: 'speech-done' }], speaking).state
      expect(between).toMatchObject({ phase: 'waiting', turn: true, streamed: true })
      const taken = said(reduceVoice(between, { type: 'barge-in' }).state)
      const step = stop(taken)
      expect(step.effects).toEqual([{ type: 'mute-turn' }, { type: 'start-take', take: taken.take + 1 }])
      expect(step.state.phase).toBe('listening')
    })

    it('another take, or one that is not being heard, is left alone; a tap that meant to pause still pauses', () => {
      const held = said(run([{ type: 'barge-in' }], speaking).state)
      expect(reduceVoice(held, { type: 'transcribed', take: held.take - 1, text: 'Stop.', stop: true })).toEqual({ state: held, effects: [] })
      const listening = run([{ type: 'barge-in' }], speaking).state
      expect(reduceVoice(listening, { type: 'transcribed', take: listening.take, text: 'Stop.', stop: true })).toEqual({ state: listening, effects: [] })
      // A tap never drops words: they wait in the composer.
      const pausing: VoiceState = { ...openVoice().state, phase: 'transcribing', pauseIfEmpty: true }
      expect(stop(pausing).state.phase).toBe('paused')
      expect(stop(pausing).effects).toEqual([{ type: 'keep-words', text: 'Stop.' }])
    })
  })

  it('while the take that holds it is being transcribed: it is cut there too, and an empty take does not bring it back', () => {
    const held = run([{ type: 'barge-in' }, { type: 'speech-start' }, { type: 'end-of-speech' }], speaking).state
    expect(held).toMatchObject({ phase: 'transcribing', hold: true })
    const step = reduceVoice(held, { type: 'stop-word' })
    expect(step.effects).toEqual([{ type: 'stop-speaking' }, { type: 'mute-turn' }])
    expect(step.state).toMatchObject({ phase: 'transcribing', take: held.take })
    expect(step.state.hold).toBeFalsy()
    const empty = reduceVoice(step.state, { type: 'transcribed', take: held.take, text: '' })
    expect(empty.effects.map((e) => e.type)).not.toContain('resume-speaking')
    expect(empty.state.phase).toBe('listening')
  })

  it('between two pieces of an answer already partly read: the rest is not read; with nothing read yet, nothing happens', () => {
    const between = run([{ type: 'speech-done' }], speaking).state
    expect(between).toMatchObject({ phase: 'waiting', turn: true, streamed: true })
    expect(reduceVoice(between, { type: 'stop-word' })).toEqual({ state: between, effects: [{ type: 'mute-turn' }] })
    const working = sent()
    expect(working.phase).toBe('waiting')
    expect(reduceVoice(working, { type: 'stop-word' })).toEqual({ state: working, effects: [] })
  })

  it('with no answer under way it does nothing: listening, transcribing, paused', () => {
    const listening = openVoice().state
    const transcribing = run([{ type: 'speech-start' }, { type: 'end-of-speech' }]).state
    const paused = run([{ type: 'tap' }]).state
    expect([listening.phase, transcribing.phase, paused.phase]).toEqual(['listening', 'transcribing', 'paused'])
    for (const state of [listening, transcribing, paused]) expect(reduceVoice(state, { type: 'stop-word' })).toEqual({ state, effects: [] })
  })
})

describe('a talk-over holds the answer: words cut it, a take with no words lets it go on', () => {
  /** A streamed answer being read (its turn still running), then a sound over it. */
  const speaking = run([{ type: 'piece', spoken: 'First part.' }], sent()).state
  const heldTake = run([{ type: 'barge-in' }], speaking).state
  /** The same with the answer of a turn that already ended. */
  const heldWhole = run([{ type: 'reply', spoken: 'Hello there.' }, { type: 'barge-in' }]).state

  it('the voice stops at once and the answer is held: nothing is cut, nothing muted, a take opens', () => {
    const step = reduceVoice(speaking, { type: 'barge-in' })
    expect(step.effects).toEqual([{ type: 'hold-speaking' }, { type: 'start-take', take: speaking.take + 1 }])
    expect(step.state).toMatchObject({ phase: 'listening', hold: true, listenFirst: true, heard: false, turn: true, lastSpoken: 'First part.' })
  })

  // 2026-12-28: a slammed door, a dropped pan or a cough stopped the answer for good through a mic that hears the speaker,
  // with nobody having said a word. The recording begins with the sound since 2026-12-26, so there too the take can say what it was.
  it('through a mic that hears the speaker a noise holds the answer too, and it goes on from there, a speech start in it or none', () => {
    const over = reduceVoice(speaking, { type: 'barge-in', cut: true })
    expect(over.effects).toEqual([{ type: 'hold-speaking' }, { type: 'start-take', take: speaking.take + 1 }])
    expect(over.state).toMatchObject({ phase: 'listening', listenFirst: true, heard: false, hold: true, talkedOver: true })
    for (const ends of [[{ type: 'take-quiet' }], [{ type: 'speech-start' }, { type: 'end-of-speech' }]] as VoiceEvent[][]) {
      const taken = run([{ type: 'piece', spoken: 'Second part.' }, ...ends], over.state)
      expect(taken.effects).toEqual(['finish-take'])
      const noise = reduceVoice(taken.state, { type: 'transcribed', take: over.state.take, text: '' })
      expect(noise.effects).toEqual([{ type: 'resume-speaking', more: 'Second part.' }])
      expect(noise.state).toMatchObject({ phase: 'speaking', hold: false, turn: true })
      // Stopped by nobody again and again, the host ends it there as a stop does: it listens, and nothing goes on.
      expect(reduceVoice(taken.state, { type: 'transcribed', take: over.state.take, text: '', stop: true }).effects.map((e) => e.type)).toEqual(['stop-speaking', 'mute-turn', 'start-take'])
      // What was read aside says a moment later that it was a "stop" after all: the answer that goes on stops.
      expect(reduceVoice(noise.state, { type: 'stop-word' }).effects.map((e) => e.type)).toEqual(['stop-speaking', 'mute-turn', 'start-take'])
    }
  })

  it('a tap while such a mic holds the answer stops it: with no voice in the take nothing goes on against the tap', () => {
    const over = reduceVoice(speaking, { type: 'barge-in', cut: true }).state
    const tapped = reduceVoice(over, { type: 'tap' })
    expect(tapped.effects.map((e) => e.type)).toEqual(['stop-speaking', 'mute-begun', 'finish-take'])
    const noise = reduceVoice(tapped.state, { type: 'transcribed', take: over.take, text: '' })
    expect([noise.state.phase, noise.effects]).toEqual(['waiting', []])
    expect(reduceVoice(tapped.state, { type: 'transcribed', take: over.take, text: 'Wait.' }).effects).toEqual([{ type: 'mute-turn' }, { type: 'send', text: 'Wait.' }])
    // Nor is a piece that came while it was held.
    const more = run([{ type: 'piece', spoken: 'Second part.' }, { type: 'tap' }, { type: 'transcribed', take: over.take, text: '' }], over)
    expect(more.effects).toEqual(['stop-speaking', 'mute-begun', 'finish-take'])
    expect(more.state).toMatchObject({ phase: 'waiting', pending: null, lastSpoken: 'First part. Second part.' })
  })

  // 2026-12-28: a sentence of about a second was nearly over when such a mic had heard enough to cut the answer, and
  // too little was left of it for a speech start: it lay in the open take for up to a minute, unanswered.
  it('the take a talk-over cut the answer for is heard once it is quiet, a speech start or none: its words are sent', () => {
    const between = run([{ type: 'speech-done' }], speaking).state
    for (const from of [speaking, between]) {
      const over = reduceVoice(from, { type: 'barge-in', cut: true }).state
      const quiet = reduceVoice(over, { type: 'take-quiet' })
      expect(quiet.effects, from.phase).toEqual([{ type: 'finish-take', take: over.take }])
      expect(quiet.state.phase, from.phase).toBe('transcribing')
      expect(reduceVoice(quiet.state, { type: 'transcribed', take: over.take, text: 'Wait, listen.' }).effects.at(-1), from.phase).toEqual({ type: 'send', text: 'Wait, listen.' })
      // The host asks the sound whether a person spoke, for no speech start said so (someone-spoke.ts).
      expect(quiet.state, from.phase).toMatchObject({ talkedOver: true, heard: false })
      // A tap does not wait for the quiet, and does not pause what they just said.
      expect(reduceVoice(over, { type: 'tap' }).effects.at(-1), from.phase).toEqual({ type: 'finish-take', take: over.take })
      // It was a noise after all: nothing is sent, the answer goes on, or the turn that still works is waited for; with neither, it listens.
      const noise = reduceVoice(quiet.state, { type: 'transcribed', take: over.take, text: '' })
      expect([noise.state.phase, noise.effects.map((e) => e.type)], from.phase).toEqual(from === speaking ? ['speaking', ['resume-speaking']] : ['waiting', []])
      // The engine failed: it listens again in a take of its own, which is no talk-over's; when nobody speaks into it the answer goes on, or the turn is waited for.
      const failed = reduceVoice(quiet.state, { type: 'transcribe-failed', take: over.take, error: 'no', kept: true })
      expect(failed.effects, from.phase).toEqual([{ type: 'start-take', take: over.take + 1 }])
      expect([failed.state.phase, failed.state.talkedOver, reduceVoice(failed.state, { type: 'take-quiet' }).state.phase], from.phase).toEqual(['listening', undefined, from === speaking ? 'speaking' : 'waiting'])
      const over2 = reduceVoice({ ...quiet.state, turn: false, hold: false }, { type: 'transcribed', take: over.take, text: '' })
      expect([over2.state.phase, over2.state.talkedOver, over2.effects.map((e) => e.type)], from.phase).toEqual(['listening', undefined, ['start-take']])
    }
    // Through a mic the browser cancels the output from, a cough gets here too: the answer goes on.
    expect(reduceVoice(reduceVoice(speaking, { type: 'barge-in' }).state, { type: 'take-quiet' }).effects.map((e) => e.type)).toEqual(['leave-take', 'resume-speaking'])
  })

  it('words in the take cut it, as before: the voice stops for good, the turn is muted, what waited is dropped, the words are sent', () => {
    const said = run([{ type: 'piece', spoken: 'Second part.' }, { type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: heldTake.take, text: 'no, the other one' }], heldTake)
    expect(said.effects).toEqual(['finish-take', 'stop-speaking', 'mute-turn', 'send'])
    expect(said.state).toMatchObject({ phase: 'waiting', hold: false, pending: null, lastHeard: 'no, the other one', turn: true })
    // With no turn running there is nothing to mute.
    const whole = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: heldWhole.take, text: 'thanks' }], heldWhole)
    expect(whole.effects).toEqual(['finish-take', 'stop-speaking', 'send'])
  })

  it('a take with no words lets it go on: resumed, nothing cut, speaking again', () => {
    const step = reduceVoice(run([{ type: 'speech-start' }, { type: 'end-of-speech' }], heldTake).state, { type: 'transcribed', take: heldTake.take, text: '  ' })
    expect(step.effects).toEqual([{ type: 'resume-speaking', more: null }])
    expect(step.state).toMatchObject({ phase: 'speaking', hold: false, listenFirst: false, lastSpoken: 'First part.', turn: true, streamed: true })
    // The turn's later pieces join it, and its end is the answer's end.
    const more = run([{ type: 'piece', spoken: 'Second part.' }], step.state)
    expect(more.effects).toEqual(['enqueue'])
    expect(more.state.lastSpoken).toBe('First part. Second part.')
    expect(run([{ type: 'reply', spoken: null, streamed: true }, { type: 'speech-done' }], more.state).state.phase).toBe('listening')
  })

  it('a take nobody spoke into lets it go on too (take-quiet), dropping the take', () => {
    const step = reduceVoice(heldTake, { type: 'take-quiet' })
    expect(step.effects).toEqual([{ type: 'leave-take' }, { type: 'resume-speaking', more: null }])
    expect(step.state).toMatchObject({ phase: 'speaking', hold: false, listenFirst: false })
    // Speech was heard in it: the quiet clock does not take it back.
    const heard = run([{ type: 'speech-start' }], heldTake).state
    expect(reduceVoice(heard, { type: 'take-quiet' }).state).toBe(heard)
  })

  it('pieces that came meanwhile wait, and are said after the held answer, in order; the last line too', () => {
    const waited = run([{ type: 'piece', spoken: 'Second part.' }, { type: 'piece', spoken: 'Third part.' }], heldTake)
    expect(waited.effects).toEqual([])
    expect(waited.state).toMatchObject({ phase: 'listening', hold: true, pending: 'Second part. Third part.' })
    const step = reduceVoice(waited.state, { type: 'take-quiet' })
    expect(step.effects).toEqual([{ type: 'leave-take' }, { type: 'resume-speaking', more: 'Second part. Third part.' }])
    expect(step.state).toMatchObject({ phase: 'speaking', pending: null, lastSpoken: 'First part. Second part. Third part.', streamed: true })
    // The turn ended while the answer was held: its last line alone is kept too, since the answer goes on.
    const ended = run([{ type: 'reply', spoken: 'The rest is on screen.', streamed: true }], heldTake)
    expect(ended.state).toMatchObject({ hold: true, turn: false, pending: 'The rest is on screen.' })
    const read = reduceVoice(ended.state, { type: 'take-quiet' })
    expect(read.effects).toEqual([{ type: 'leave-take' }, { type: 'resume-speaking', more: 'The rest is on screen.' }])
    expect(run([{ type: 'speech-done' }], read.state).state.phase).toBe('listening')
  })

  it('a whole answer that came meanwhile is read after the held one', () => {
    const step = run([{ type: 'reply', spoken: 'Another answer.' }, { type: 'take-quiet' }], heldWhole)
    expect(step.effects).toEqual(['leave-take', 'resume-speaking'])
    expect(step.state).toMatchObject({ phase: 'speaking', lastSpoken: 'Hello there. Another answer.', pending: null })
  })

  it('a second sound over the answer that went on holds it again', () => {
    const again = run([{ type: 'take-quiet' }, { type: 'barge-in' }], heldTake)
    expect(again.effects).toEqual(['leave-take', 'resume-speaking', 'hold-speaking', 'start-take'])
    expect(again.state).toMatchObject({ phase: 'listening', hold: true })
  })

  it('the bar Stop on its turn cuts it; the take stays open', () => {
    const stopped = reduceVoice(heldTake, { type: 'run-stopped' })
    expect(stopped.effects).toEqual([{ type: 'stop-speaking' }, { type: 'mute-turn' }])
    expect(stopped.state).toMatchObject({ phase: 'listening', hold: false, turn: false, take: heldTake.take })
    // The quiet take then reads nothing of it.
    expect(run([{ type: 'take-quiet' }], stopped.state).effects).toEqual([])
  })

  it('a tap that pauses and a mic that went away cut it; a take that was not heard decides nothing, so the next one holds it on', () => {
    expect(run([{ type: 'tap', sound: false }], heldTake)).toMatchObject({ effects: ['stop-speaking', 'mute-begun', 'leave-take'], state: { phase: 'paused', hold: false } })
    const failed = run([{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribe-failed', take: heldTake.take, error: 'no engine' }], heldTake)
    expect(failed).toMatchObject({ effects: ['finish-take', 'start-take'], state: { phase: 'listening', hold: true, listenFirst: true } })
    expect(run([{ type: 'mic-failed', error: 'gone' }], heldTake)).toMatchObject({ effects: ['stop-speaking', 'mute-begun'], state: { phase: 'paused', hold: false } })
    // Replay is the person's own ask: the held answer is cut, then the last one is read from its start.
    expect(run([{ type: 'replay', spoken: 'First part.' }], heldTake)).toMatchObject({ effects: ['stop-speaking', 'mute-begun', 'leave-take', 'speak'], state: { phase: 'speaking', hold: false } })
  })

  // The class: whatever the event, a held answer ends in exactly one of three ways. A new event type
  // must be added to this record (the type check fails until it is), and is then held to the same rule.
  const EVERY_EVENT: { [K in VoiceEvent['type']]: Array<Extract<VoiceEvent, { type: K }>> } = {
    'speech-start': [{ type: 'speech-start' }],
    'end-of-speech': [{ type: 'end-of-speech' }],
    transcribed: [{ type: 'transcribed', take: 2, text: 'words' }, { type: 'transcribed', take: 2, text: '' }, { type: 'transcribed', take: 1, text: 'late' }],
    'transcribe-failed': [{ type: 'transcribe-failed', take: 2, error: 'e' }, { type: 'transcribe-failed', take: 1, error: 'e' }],
    'send-failed': [{ type: 'send-failed', error: 'e' }],
    reply: [{ type: 'reply', spoken: 'x' }, { type: 'reply', spoken: null }, { type: 'reply', spoken: 'x', streamed: true }, { type: 'reply', spoken: null, streamed: true }, { type: 'reply', spoken: null, streamed: true, continues: true }],
    piece: [{ type: 'piece', spoken: 'x' }],
    'run-stopped': [{ type: 'run-stopped' }],
    replay: [{ type: 'replay', spoken: 'x' }],
    'barge-in': [{ type: 'barge-in' }],
    'stop-word': [{ type: 'stop-word' }],
    'take-quiet': [{ type: 'take-quiet' }],
    'speech-done': [{ type: 'speech-done' }],
    'speak-failed': [{ type: 'speak-failed', error: 'e' }],
    'mic-failed': [{ type: 'mic-failed', error: 'e' }],
    tap: [{ type: 'tap' }, { type: 'tap', sound: true }],
  }
  const base: VoiceState = { ...openVoice().state, take: 2, lastSpoken: 'An answer.', listenFirst: true, hold: true }
  const heldStates: Array<[string, VoiceState]> = []
  for (const turn of [false, true]) {
    for (const pending of [null, 'More.']) {
      const about = `${turn ? 'turn running' : 'turn over'}, ${pending ? 'pieces waiting' : 'nothing waiting'}`
      heldStates.push([`listening, nothing heard, ${about}`, { ...base, phase: 'listening', turn, streamed: turn, pending }])
      heldStates.push([`listening, speech heard, ${about}`, { ...base, phase: 'listening', heard: true, turn, streamed: turn, pending }])
      heldStates.push([`transcribing, ${about}`, { ...base, phase: 'transcribing', heard: true, turn, streamed: turn, pending }])
      heldStates.push([`transcribing a take the tap meant to pause on, ${about}`, { ...base, phase: 'transcribing', pauseIfEmpty: true, turn, streamed: turn, pending }])
    }
  }

  it.each(heldStates)('from the held take (%s), every event keeps it held, lets it go on, or cuts it: never neither, never both', (_name, state) => {
    for (const event of Object.values(EVERY_EVENT).flat()) {
      const step = reduceVoice(state, event)
      const has = (type: string) => step.effects.some((e) => e.type === type)
      const where = `${event.type} ${JSON.stringify(event)}`
      const stillHeld = !!step.state.hold
      const resumed = has('resume-speaking')
      const cutIt = has('stop-speaking')
      expect([stillHeld, resumed, cutIt].filter(Boolean).length, `exactly one outcome after ${where}`).toBe(1)
      // A second hold of an answer already held, or a new voice over it, would lose it.
      expect(has('hold-speaking'), `held twice after ${where}`).toBe(false)
      if (stillHeld) {
        expect(['listening', 'transcribing'], `held outside its take after ${where}`).toContain(step.state.phase)
        expect(step.state.take, `held into another take after ${where}`).toBe(event.type === 'transcribe-failed' && step.state !== state ? state.take + 1 : state.take)
        expect(has('speak') || has('enqueue') || has('mute-turn') || has('mute-begun'), `the speaker was touched while it holds, after ${where}`).toBe(false)
      }
      if (resumed) {
        expect(step.state.phase, `resumed without speaking after ${where}`).toBe('speaking')
        expect(step.state.pending ?? null, `what waited was not handed on after ${where}`).toBeNull()
        expect(step.effects.find((e) => e.type === 'resume-speaking'), `what waited is said after it, ${where}`).toEqual({ type: 'resume-speaking', more: state.pending ?? null })
        expect(has('mute-turn') || has('mute-begun') || has('send'), `resumed and cut after ${where}`).toBe(false)
      }
      if (cutIt) {
        // The cut comes first, so nothing said in the same step is stopped by it; a running turn is muted with it.
        expect(step.effects[0], `the cut is not first after ${where}`).toMatchObject({ type: 'stop-speaking' })
        expect(has('mute-turn') || has('mute-begun'), `a running turn was not muted after ${where}`).toBe(!!state.turn)
        // The whole rest of the turn only when they said something (a message, stop) or pressed Stop.
        if (state.turn) expect(has('mute-turn'), `how much is muted after ${where}`).toBe(has('send') || event.type === 'stop-word' || event.type === 'run-stopped')
      }
    }
  })

  it('no state outside the held take carries a held answer', () => {
    for (const phase of ['waiting', 'speaking', 'paused'] as const) {
      for (const event of Object.values(EVERY_EVENT).flat()) {
        // Reached only through the reducer: start from the held take and take two steps.
        for (const [, state] of heldStates) {
          const one = reduceVoice(state, event)
          for (const next of Object.values(EVERY_EVENT).flat()) {
            const two = reduceVoice(one.state, next)
            if (two.state.phase === phase) expect(two.state.hold, `${phase} after ${event.type}, ${next.type}`).toBeFalsy()
          }
        }
      }
    }
  })
})
