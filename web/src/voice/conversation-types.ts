/**
 * What the voice conversation's machine is made of: its state, what it is told (events) and what it
 * asks for (effects). The rules are conversation-machine.ts, which hands these on to everyone else.
 */

export type VoicePhase = 'listening' | 'transcribing' | 'waiting' | 'speaking' | 'paused';

export interface VoiceState {
  phase: VoicePhase;
  /** In `listening`: speech was heard in this take. */
  heard: boolean;
  /** What the person said last (shown under the orb). */
  lastHeard: string | null;
  /** What is being or was last said aloud. */
  lastSpoken: string | null;
  /** One sentence when something went wrong; cleared by the next take. */
  error: string | null;
  /** Bumps on every new take, so a late transcription of an old take is dropped. */
  take: number;
  /** An answer, or the pieces of one still streaming, that came while another was read or the
   *  person talked: read once it is quiet again, dropped when they say something new. */
  pending?: string | null;
  /** A turn of the session is running (set by a send or a piece, cleared by its reply). */
  turn?: boolean;
  /** A piece of the running turn was said: `lastSpoken` holds that turn so far. */
  streamed?: boolean;
  /** The person asked to talk (talked over the voice, or tapped while it worked): nothing
   *  starts speaking into this take; an answer waits as `pending`. */
  listenFirst?: boolean;
  /**
   * The take was opened by a loud sound over the speaker's own (`barge-in` with `cut`): someone talking, or a
   * slammed door. A short sentence is over by then, too little left for a `speech-start`: once it is quiet, or
   * tapped, the take is finished all the same. The host asks the sound itself whether a voice is in it
   * (someone-spoke.ts), whatever `heard` says, for a noise that lasts is a speech start too: with none the take
   * has no words and the answer goes on. While `heard` stays false the words may be the answer's own (answer-echo.ts).
   */
  talkedOver?: boolean;
  /** In `transcribing`: the take was ended by a tap that meant to pause (no speech was
   *  reported, but it held sound). The mic pauses whatever it holds; its words, if any, are kept in the composer. */
  pauseIfEmpty?: boolean;
  /** The take whose recording is kept and was not heard: it can be heard again while it is still the last one. */
  unheard?: number;
  /** That take was ended by a tap that meant to pause: its words go in the composer, not out. */
  unheardToBox?: boolean;
  /** The person talked over the answer and the speaker holds it: this take (`listening`, then
   *  `transcribing`) says whether it is cut (words) or goes on (none). Never set outside that take,
   *  but for a dictation: it holds the answer being read through its own takes, until it ends. */
  hold?: boolean;
  /** The running turn's answer was cut and they have said nothing since: their next words mute the rest of it.
   *  Over once they do, once a take stays quiet, and with the turn. */
  cut?: boolean;
  /** A dictation's microphone is open on this page: what is said is a box's (conversation-dictation.ts). */
  dictating?: boolean;
}

export type VoiceEffect =
  | { type: 'start-take'; take: number }
  | { type: 'finish-take'; take: number }
  /** Hear the kept recording of this take once more. */
  | { type: 'hear-again'; take: number }
  /** The open take ends without becoming a message: dropped when nothing in it was over the room, else kept and heard aside. */
  | { type: 'leave-take' }
  | { type: 'send'; text: string }
  | { type: 'speak'; text: string }
  /** Say a piece after what is being said (or now, when nothing is). */
  | { type: 'enqueue'; text: string }
  /** `goesOn`: the turn may still say more that is read (`mute-begun`), so it is no cut of its answer yet. */
  | { type: 'stop-speaking'; goesOn?: true }
  /** The voice stops at once and the speaker keeps the answer: the piece being read and what is queued behind it. */
  | { type: 'hold-speaking' }
  /** The held answer goes on, from the start of the sentence or clause it was in; `more` (what came meanwhile) is said after it. */
  | { type: 'resume-speaking'; more: string | null }
  /** Nothing more of the running turn is read (the person talked over it or stopped it). */
  | { type: 'mute-turn' }
  /** Only the messages of the running turn begun so far: one that begins later is read. */
  | { type: 'mute-begun' }
  /** Words of a take the tap meant to pause on: put in the composer, not sent. */
  | { type: 'keep-words'; text: string };

export type VoiceEvent =
  /** Voice activity began in the current take. */
  | { type: 'speech-start' }
  /** A pause long enough after speech: the take is done. */
  | { type: 'end-of-speech' }
  /**
   * Speech-to-text returned for a take. `stop`: the take was said over the answer and its words only asked
   * to stop (the page's judge, with the experiment `voice_stop_word`): they are no message.
   */
  | { type: 'transcribed'; take: number; text: string; stop?: boolean }
  /** `kept`: its recording is, so it can be heard again. */
  | { type: 'transcribe-failed'; take: number; error: string; kept?: boolean }
  /** The person asked for the take that was not heard to be heard again. */
  | { type: 'hear-again' }
  | { type: 'send-failed'; error: string }
  /**
   * The session's turn ended; `spoken` is what to say (null: nothing speakable).
   * `streamed`: the answer was already said as it streamed, and `spoken` is only a
   * last line to add after it (the rest-on-screen line). `continues`: this ended an
   * older turn, and the turn of a message sent meanwhile still runs.
   */
  | { type: 'reply'; spoken: string | null; streamed?: boolean; continues?: boolean }
  /** Part of the answer of a turn still running, as it streams. */
  | { type: 'piece'; spoken: string }
  /** The person stopped the session's turn from the bar: nothing more of it is read. */
  | { type: 'run-stopped' }
  /** Read the last answer again (the Replay button). */
  | { type: 'replay'; spoken: string }
  /**
   * The person talked while the answer was being read, or while the session worked on it.
   * `cut`: the mic hears the speaker (no browser cancels it), so it took a long, loud stretch
   * to get here (`talkedOver`). The answer is held for the take to decide, with it and without.
   */
  | { type: 'barge-in'; cut?: boolean }
  /** A take the person asked for (talked over, tapped while it worked) heard nothing for a while. */
  | { type: 'take-quiet' }
  | { type: 'speech-done' }
  | { type: 'speak-failed'; error: string }
  /**
   * The person said a word that asks the voice to stop ("stop", alone, too short for a talk-over;
   * stop-word.ts). The answer is cut wherever it stands: being read, held by a sound, or waiting
   * for its next piece.
   */
  | { type: 'stop-word' }
  /** The mic did not open again (after a pause). */
  | { type: 'mic-failed'; error: string }
  /** A dictation's microphone opened (`on`: from the press on its key) or closed on this page (utils/dictation-live.ts). */
  | { type: 'dictation'; on: boolean }
  /** The big button. `sound`: the take running now picked up something louder than the room. */
  | { type: 'tap'; sound?: boolean };

export interface Step {
  state: VoiceState;
  effects: VoiceEffect[];
}
