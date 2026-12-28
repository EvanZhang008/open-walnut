/**
 * Voice conversation: the state machine, pure.
 *
 *   listening ──(speech, then a pause)──▶ transcribing ──(words)──▶ waiting
 *       ▲  ▲                                   │ (no words)            │ (the turn's answer)
 *       │  └───────────────────────────────────┘                       ▼
 *       └──────(done speaking, or the person talks over it)──── speaking
 *   paused: the mic is off; a tap listens again. Only the person pauses it (2026-12-21: "only the
 *   user says so"): silence never does, and nothing that fails does. A take that was not heard and a
 *   message that did not go out are said over the composer, and it listens again. The one exception is a
 *   microphone that does not open again after a pause (`mic-failed`): there is nothing to listen with, and
 *   the tap that asked for it is asked for again. `pause` is the one way in.
 *   An answer that ends while paused is kept for Replay, never read on its own: paused stays paused.
 *
 * The person can talk at any time. Talking while the answer is read stops the voice
 * (`barge-in`); talking while the session still works (`waiting`) opens a take the same
 * way a tap does, and the message queues behind the running turn. A take opened that
 * way in which nothing is said (`take-quiet`: a cough set it off) gives way again, so
 * a noise never leaves the answer unread.
 *
 * A talk-over holds the answer, it does not drop it (`hold`): the voice stops at once,
 * the speaker keeps the piece it was reading and what was queued behind it, and the
 * take says which it was. Words: the answer is cut (the session learns what was heard,
 * the rest of the turn is muted) and the words are sent. No words (a cough, typing, a
 * take nobody spoke into): the answer goes on from the start of the sentence or clause
 * it was in, then whatever came meanwhile. Every other way out of that take is a cut, decided in
 * one place (`reduceVoice`), so no answer stays held with nobody to resume it.
 *
 * The answer is read as it streams: each `piece` (a few sentences of a turn still
 * running) starts the voice or joins what it says, and when the voice runs out
 * while the turn still works it goes back to `waiting` (the waiting cue plays), not
 * to listening. The turn's end (`reply` with `streamed`) adds the last line, if any,
 * and the voice then listens once it is done. Words said over it, "stop" or the bar's Stop
 * mute the rest of that turn (`mute-turn`). A tap with nothing said after it ends only the message
 * being read (`mute-begun`): the turn still works, and what it says next is read.
 *
 * Every word said is the session's own: its first sentence is the first `piece`. Until it comes the
 * waiting cue plays (2026-12-28: a small model's "working on it" was fast and often wrong, since only
 * the session knows what it will do; it is gone).
 *
 * A tap never drops words, and never sends words nobody meant to send. A tap
 * while listening sends what was heard; with no speech reported it pauses, but
 * a take that picked up sound (`tap.sound`: soft speech, a few short words the
 * voice activity did not call speech) is transcribed first, and its words are
 * kept in the composer (`keep-words`), not sent: the person reads them and
 * sends or drops them. A noise the engine mishears as words only shows there.
 *
 * No other step drops words either. Wherever the open take ends without becoming a message (an
 * answer begins, a sound over an answer turns out to be no speech, a take they asked for stays
 * quiet), the machine only says the conversation leaves it (`leave-take`); what holds nothing
 * over the room is dropped, anything else is kept and heard aside by useVoiceConversation.
 *
 * A dictation on the same page has the one microphone (`dictating`): what is said then is said to a
 * box, and the machine stands aside until it ends (conversation-dictation.ts).
 *
 * The reducer returns the next state and the effects to run (open a take, send,
 * speak, stop speaking); useVoiceConversation runs them. Keeping the decisions
 * here, with no timers or browser calls, is what lets tests walk every path.
 */

import { aside, dictation, holdOutlives, saidToBox, type Moves } from './conversation-dictation';

import type { Step, VoiceEffect, VoiceEvent, VoiceState } from './conversation-types';

export type { Step, VoiceEffect, VoiceEvent, VoicePhase, VoiceState } from './conversation-types';

/** The state voice mode opens in: listening, a take already started. */
export function openVoice(): Step {
  const state: VoiceState = { phase: 'listening', heard: false, lastHeard: null, lastSpoken: null, error: null, take: 1 };
  return { state, effects: [{ type: 'start-take', take: 1 }] };
}

function speak(state: VoiceState, spoken: string): Step {
  const effects: VoiceEffect[] = state.phase === 'listening' ? [{ type: 'leave-take' }] : [];
  effects.push({ type: 'speak', text: spoken });
  return { state: { ...state, phase: 'speaking', heard: false, lastSpoken: spoken, error: null, pending: null, streamed: false }, effects };
}

function listen(state: VoiceState, extra: VoiceEffect[] = [], patch: Partial<VoiceState> = {}): Step {
  const take = state.take + 1;
  return {
    state: { ...state, listenFirst: false, talkedOver: undefined, ...patch, phase: 'listening', heard: false, pauseIfEmpty: false, take },
    effects: [...extra, { type: 'start-take', take }],
  };
}

/**
 * The mic goes off until a tap: the one way into `paused`, for what the person did (a tap, at once or once the
 * take it ended was heard) and for a microphone that is not there. Anything else that goes wrong listens again.
 */
function pause(state: VoiceState, effects: VoiceEffect[] = [], patch: Partial<VoiceState> = {}): Step {
  return { state: { ...state, ...patch, phase: 'paused', heard: false, pauseIfEmpty: false, talkedOver: undefined }, effects };
}

/** The tap that ended this take meant to pause: paused, as asked. An answer that came meanwhile is kept for Replay, as any that ends while paused. */
const pauseAsTapped = (state: VoiceState, effects: VoiceEffect[] = [], error = state.error): Step =>
  pause(state, effects, { error, pending: null, lastSpoken: state.pending ?? state.lastSpoken });

/**
 * An answer is under way: being read, held by a sound that stopped the voice, or waiting for its next
 * piece. The stop word's listener reads a sound only then.
 */
export const answerUnderWay = (state: VoiceState): boolean =>
  state.phase === 'speaking' || ((state.phase === 'listening' || state.phase === 'transcribing') && !!state.hold) || (state.phase === 'waiting' && !!state.turn && !!state.streamed);

/**
 * This step began to read another answer than the one before it, or put one in line behind it:
 * one is read where none was under way; an answer that waited for the reading to end is read right
 * behind it; a replay is read (between two pieces of an answer too); or a piece joins a reading
 * that is no streamed answer's (the first piece of the answer to a message sent meanwhile, behind
 * the end of the answer before or behind a replay). Words the speech engine still held were said
 * over the answer before (the hook counts answers by it); the pieces of one answer are one answer.
 */
export const beginsAnswer = (before: VoiceState, event: VoiceEvent, after: VoiceState): boolean =>
  (answerUnderWay(after) && !answerUnderWay(before))
  || (event.type === 'speech-done' && after.phase === 'speaking')
  || (event.type === 'replay' && before.phase !== 'speaking' && after.phase === 'speaking')
  || (event.type === 'piece' && before.phase === 'speaking' && !before.streamed);

const same = (state: VoiceState): Step => ({ state, effects: [] });

/** Two spoken parts as one: Chinese and Japanese run on with no space. */
export function joinSpoken(before: string, text: string): string {
  return /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]$/.test(before) ? before + text : `${before} ${text}`;
}

/** What was said this turn, with `text` added. */
function said(state: VoiceState, text: string): string {
  const before = state.streamed ? state.lastSpoken : null;
  return before ? joinSpoken(before, text) : text;
}

/** `text` kept for later, after what is already kept. */
const held = (state: VoiceState, text: string): string => (state.pending ? joinSpoken(state.pending, text) : text);

/** Read what was kept. A turn still running goes on after it, so its later pieces join what is said. */
function speakHeld(state: VoiceState): Step {
  const step = speak(state, state.pending!);
  return state.turn ? { ...step, state: { ...step.state, streamed: true } } : step;
}

/** Start saying `text` after what is queued, or now. */
function enqueue(state: VoiceState, text: string, patch: Partial<VoiceState> = {}): Step {
  const effects: VoiceEffect[] = state.phase === 'listening' ? [{ type: 'leave-take' }] : [];
  effects.push({ type: 'enqueue', text });
  return { state: { ...state, phase: 'speaking', heard: false, lastSpoken: said(state, text), streamed: true, error: null, ...patch }, effects };
}

/**
 * The answer is cut: the voice stops for good, and what a running turn has begun to say is not read afterwards.
 * `all`: nor is anything it says later (they said stop, or something new). Without it a message that begins later
 * is read: a tap on a first sentence ("I will look at the log first") with nothing said after it left the whole
 * answer, a minute later, unread (2026-12-28).
 */
const cut = (state: VoiceState, all: boolean): VoiceEffect[] => {
  if (!state.turn) return [{ type: 'stop-speaking' }];
  return all ? [{ type: 'stop-speaking' }, { type: 'mute-turn' }] : [{ type: 'stop-speaking', goesOn: true }, { type: 'mute-begun' }];
};

/** The voice stops and listens. */
function interrupt(state: VoiceState, all = false): Step {
  return listen(state, cut(state, all), { listenFirst: true, cut: !!state.turn });
}

const talkedOver = (step: Step): Step => ({ ...step, state: { ...step.state, talkedOver: true } });

/** The person was heard over the answer: the voice stops and listens, and the answer is held until the take says what it was. */
function hold(state: VoiceState): Step {
  return listen(state, [{ type: 'hold-speaking' }], { listenFirst: true, hold: true });
}

/** The held take had no words in it: the answer goes on, then what came meanwhile; a turn still running joins it. */
function resume(state: VoiceState): Step {
  const more = state.pending ?? null;
  const effects: VoiceEffect[] = state.phase === 'listening' ? [{ type: 'leave-take' }] : [];
  effects.push({ type: 'resume-speaking', more });
  const lastSpoken = more ? (state.lastSpoken ? joinSpoken(state.lastSpoken, more) : more) : state.lastSpoken;
  return {
    state: { ...state, phase: 'speaking', heard: false, hold: false, listenFirst: false, pauseIfEmpty: false, pending: null, lastSpoken, streamed: !!state.streamed || (!!more && !!state.turn) },
    effects,
  };
}

/** The held answer is not resumed, nor is what came of it meanwhile read (it stays in what Replay reads). `reduceVoice` cuts it. */
const letGo = (state: VoiceState): VoiceState => ({ ...state, hold: false, pending: null, lastSpoken: state.pending ? (state.lastSpoken ? joinSpoken(state.lastSpoken, state.pending) : state.pending) : state.lastSpoken });

/** Listening with nothing heard, and not because the person asked to talk or talks to a box: an answer may start. */
const quietListening = (state: VoiceState) => state.phase === 'listening' && !state.heard && !state.listenFirst && !state.dictating;

/**
 * Nobody spoke into the open take. An answer the talk-over held goes on; one that waited is read; a turn still
 * working is waited for again, so the rest of its answer is read; otherwise it keeps listening, and an answer may
 * start. `anew`: what the take recorded was said to a box (a dictation), so it listens in a take of its own.
 */
function nobodySpoke(state: VoiceState, anew = false): Step {
  state = state.cut ? { ...state, cut: false } : state;
  if (state.hold) return resume(state);
  if (state.pending) return speakHeld(state);
  if (state.turn) return { state: { ...state, phase: 'waiting', listenFirst: false }, effects: [{ type: 'leave-take' }] };
  return anew ? listen(state, [{ type: 'leave-take' }]) : same({ ...state, listenFirst: false });
}

/** What a dictation's steps are made of (conversation-dictation.ts). */
const MOVES: Moves = { listen, hold, nobodySpoke };

/** The turn ended with its answer already said as it streamed; `line` is added after it. */
function streamedReply(state: VoiceState, line: string | null, continues: boolean): Step {
  const ended: VoiceState = { ...state, turn: continues, cut: false };
  switch (state.phase) {
    case 'paused':
      return same(line ? { ...ended, lastSpoken: said(state, line), streamed: false } : { ...ended, streamed: false });
    case 'speaking':
      // (Read behind a replay while a dictation records, it would be a new answer over the box: it waits like the default below.)
      if (!state.dictating) return line ? { state: { ...ended, lastSpoken: said(state, line), streamed: false }, effects: [{ type: 'enqueue', text: line }] } : same({ ...ended, streamed: false });
      break;
    case 'waiting':
      if (line) return enqueue(ended, line, { streamed: false });
      return continues ? same({ ...ended, streamed: false }) : listen({ ...ended, streamed: false });
  }
  // The person is talking, or a take they asked for is open: the last line alone is not worth
  // cutting in, but it ends an answer whose pieces were kept for when the take turns out quiet,
  // and an answer held by a talk-over that goes on when the take holds no words.
  return same({ ...ended, streamed: false, pending: line && (state.pending || state.hold) ? held(state, line) : state.pending });
}

/**
 * The next state and its effects. The one place a held answer is let go: a step that leaves the
 * take holding it (another phase, another take, or `hold` taken off) without resuming it is a cut,
 * whatever the event was (a tap, the bar's Stop, a failure, an event added later). So the speaker
 * never keeps an answer nobody will resume, and a held answer is never read twice. (A take that
 * changes under a dictation is the box's: the answer stays held, conversation-dictation.ts. A take that
 * was not heard decided nothing: the take after it holds the answer on, and says what becomes of it.)
 */
export function reduceVoice(state: VoiceState, event: VoiceEvent): Step {
  if (saidToBox(state, event)) return same(state);
  const step = aside(reduce(state, event), MOVES);
  if (!state.hold) return step;
  const inTake = (step.state.phase === 'listening' || step.state.phase === 'transcribing') && (step.state.take === state.take || event.type === 'transcribe-failed' || holdOutlives(step));
  if (step.state.hold && inTake) return step;
  const released: VoiceState = { ...step.state, hold: false };
  if (step.effects.some((e) => e.type === 'resume-speaking')) return { state: released, effects: step.effects };
  // Let go by what they said (a message, "stop") or the bar's Stop: the rest of that turn is not read. By anything else (a tap, a failure): what it says next is.
  const all = event.type === 'stop-word' || event.type === 'run-stopped' || (event.type === 'transcribed' && !!event.stop) || step.effects.some((e) => e.type === 'send');
  return { state: all ? released : { ...released, cut: !!released.turn }, effects: [...cut(state, all), ...step.effects] };
}

function reduce(state: VoiceState, event: VoiceEvent): Step {
  switch (event.type) {
    case 'speech-start':
      if (state.phase === 'listening' && !state.heard) return { state: { ...state, heard: true, error: null }, effects: [] };
      return same(state);

    case 'end-of-speech':
      if (state.phase === 'listening' && state.heard) {
        return { state: { ...state, phase: 'transcribing' }, effects: [{ type: 'finish-take', take: state.take }] };
      }
      return same(state);

    case 'transcribed': {
      if (state.phase !== 'transcribing' || event.take !== state.take) return same(state);
      const text = event.text.trim();
      // The take was said over the answer and its words only asked to stop: no message. The answer is over: one
      // the take held is cut (reduceVoice), what came of it meanwhile is not read (it stays in what Replay reads),
      // nor is the rest of a turn whose answer had begun (muted again where a cut already did: that changes nothing);
      // and it listens again. (After a tap that meant to pause, below, the words wait in the composer as any do.)
      if (event.stop && !state.pauseIfEmpty) {
        const lastSpoken = state.pending ? (state.lastSpoken ? joinSpoken(state.lastSpoken, state.pending) : state.pending) : state.lastSpoken;
        const begun = !!state.turn && (!!state.streamed || !!state.pending || !!state.cut);
        return listen({ ...state, pending: null, lastSpoken }, begun && !state.hold ? [{ type: 'mute-turn' }] : []);
      }
      // The tap meant to pause. No speech was reported for this take, so its words, if any, are not sent on
      // their own: they wait in the composer.
      if (state.pauseIfEmpty) return pauseAsTapped(state, text ? [{ type: 'keep-words', text }] : []);
      // A noise while the session works, and nobody spoke: the turn is waited for again.
      if (!text && state.talkedOver && !state.hold && state.turn && !state.pending && !state.dictating) return { state: { ...state, phase: 'waiting', listenFirst: false, cut: false }, effects: [] };
      // Noise, a cough: nothing to send; an answer the talk-over held goes on, one that came meanwhile is read, else keep listening.
      // (While a dictation records nothing is read: the answer waits on, and one the take held stays held.)
      if (!text) return state.dictating ? listen(state) : state.hold ? resume(state) : state.pending ? speakHeld(state) : listen(state);
      // They said something new: an answer that came while they talked is stale now, and so is the rest of a turn
      // they cut to say it (what the session writes after it got these words is read: the send opens the turn again).
      const stale: VoiceEffect[] = state.turn && state.cut ? [{ type: 'mute-turn' }] : [];
      return { state: { ...state, phase: 'waiting', lastHeard: text, error: null, pending: null, turn: true, cut: false, streamed: false, listenFirst: false, pauseIfEmpty: false }, effects: [...stale, { type: 'send', text }] };
    }

    case 'transcribe-failed': {
      if (state.phase !== 'transcribing' || event.take !== state.take) return same(state);
      // (A kept recording has a line of its own over the composer, with the way to hear it again.)
      const error = event.kept ? null : event.error;
      if (state.pauseIfEmpty) return pauseAsTapped(state, [], error);
      // It listens again, first of all for them to say it once more: an answer they talked over (still held) or
      // that waited, or a turn that still works, has its turn when they say nothing (`take-quiet`).
      return listen(state, [], { error, listenFirst: !!state.hold || !!state.pending || !!state.turn });
    }

    case 'send-failed': {
      // The line says the words did not go out, whatever is going on by now. No turn began with them, so none is
      // waited for: only one that ran before them and still does (`event.turn`), once they say nothing more.
      const turn = !!event.turn;
      return state.phase === 'waiting' ? listen(state, [], { turn, error: event.error, listenFirst: turn }) : same({ ...state, turn, error: event.error });
    }

    case 'reply': {
      const continues = !!event.continues;
      if (event.streamed) return streamedReply(state, event.spoken, continues);
      state = { ...state, turn: continues, streamed: false, cut: false };
      // Paused means the mic and the voice are off until a tap: keep it for Replay only.
      if (state.phase === 'paused') return event.spoken ? same({ ...state, lastSpoken: event.spoken }) : same(state);
      // An answer arrives for a turn we were waiting on, or one the session started
      // itself while the person was quiet; never over what they are saying.
      const quiet = state.phase === 'waiting' || quietListening(state);
      if (!quiet) return event.spoken ? same({ ...state, pending: event.spoken }) : same(state);
      if (!event.spoken) return state.phase === 'waiting' && !continues ? listen(state) : same(state);
      return speak(state, event.spoken);
    }

    case 'piece': {
      const running: VoiceState = { ...state, turn: true };
      switch (state.phase) {
        // Kept for Replay, never read on its own.
        case 'paused':
          return same({ ...running, lastSpoken: said(state, event.spoken), streamed: true });
        case 'speaking':
          // (Only a replay is read while a dictation records: a new answer waits behind it.)
          if (state.dictating) return same({ ...running, pending: held(state, event.spoken) });
          return { state: { ...running, lastSpoken: said(state, event.spoken), streamed: true }, effects: [{ type: 'enqueue', text: event.spoken }] };
        case 'waiting':
          return enqueue(running, event.spoken);
        case 'listening':
          // A turn the session runs while the person is quiet is read; never over their words,
          // nor into a take they asked for: there it is kept, and read if the take holds no words.
          return quietListening(state) ? enqueue(running, event.spoken, { pending: null }) : same({ ...running, pending: held(state, event.spoken) });
        case 'transcribing':
          return same({ ...running, pending: held(state, event.spoken) });
      }
      return same(running);
    }

    case 'run-stopped':
      if (state.phase === 'speaking' && state.turn) {
        const step = interrupt(state, true);
        return { ...step, state: { ...step.state, turn: false, streamed: false } };
      }
      if (state.phase === 'waiting') return listen({ ...state, turn: false, streamed: false });
      // Pieces of it kept for later are not read either, nor what a talk-over held of it (a cut, see reduceVoice).
      return same({ ...state, turn: false, streamed: false, pending: state.turn ? null : state.pending, hold: state.turn ? false : state.hold });

    case 'replay': {
      const idle = state.phase === 'waiting' || state.phase === 'paused' || (state.phase === 'listening' && !state.heard);
      return idle ? speak(state, event.spoken) : same(state);
    }

    case 'barge-in':
      // The voice stops at once; whether the answer is cut is for the take to say (words) or not (a noise).
      // (A mic that hears the speaker gets here only by a long loud stretch. A slammed door is one too, so the answer
      // is held there as well, 2026-12-28; what the take holds is judged by its sound first, see `talkedOver`.)
      if (state.phase === 'speaking') return event.cut ? talkedOver(hold(state)) : hold(state);
      // Words while it works are a tap while it works: the turn goes on, and what they say queues behind it.
      if (state.phase === 'waiting') return listen(state, [], { error: null, listenFirst: true, talkedOver: event.cut });
      return same(state);

    case 'stop-word':
      if (state.phase === 'speaking') return interrupt(state, true);
      // The answer is held (a sound stopped the voice, and the take is still deciding, open or being
      // transcribed): letting go of it is the cut (reduceVoice); the take goes on as it was.
      if ((state.phase === 'listening' || state.phase === 'transcribing') && state.hold) {
        return same(letGo(state));
      }
      // Between two pieces of an answer already partly read: the rest is not read.
      if (state.phase === 'waiting' && state.turn && state.streamed) return { state, effects: [{ type: 'mute-turn' }] };
      return same(state);

    case 'take-quiet':
      if (state.phase !== 'listening' || state.heard || !state.listenFirst) return same(state);
      if (state.talkedOver) return { state: { ...state, phase: 'transcribing' }, effects: [{ type: 'finish-take', take: state.take }] };
      return nobodySpoke(state);

    case 'dictation':
      return dictation(state, event.on, MOVES);

    case 'speech-done':
      if (state.phase !== 'speaking') return same(state);
      // (A replay ended while a dictation records: what came meanwhile waits on.)
      if (state.dictating) return listen(state);
      // An answer that came meanwhile is read next.
      if (state.pending) return speak(state, state.pending);
      // The turn still works: wait for the rest of its answer.
      return state.turn ? { state: { ...state, phase: 'waiting' }, effects: [] } : listen(state);

    case 'speak-failed':
      if (state.phase !== 'speaking') return same(state);
      return listen(state, [], { error: event.error });

    case 'mic-failed':
      // (An answer may have begun while the microphone opened: it is not read on under Paused.)
      return pause(state, state.phase === 'speaking' ? cut(state, false) : [], { error: event.error });

    case 'tap':
      switch (state.phase) {
        // Done talking before the pause came: send now. Nothing said: stop listening. A take
        // with sound in it but no speech reported may still hold words: it is transcribed, and
        // its words are kept in the composer (never dropped by a tap, never sent unasked).
        case 'listening':
          // (A noise held the answer and they tap: that stops it, whatever the take holds. Its words, if any, still go out.)
          if (state.talkedOver) return { state: { ...(state.hold ? letGo(state) : state), phase: 'transcribing' }, effects: [{ type: 'finish-take', take: state.take }] };
          if (state.heard) return { state: { ...state, phase: 'transcribing' }, effects: [{ type: 'finish-take', take: state.take }] };
          // (A sound in a take that is a dictation's is the box's, not this take's.)
          if (event.sound && !state.dictating) return { state: { ...state, phase: 'transcribing', pauseIfEmpty: true }, effects: [{ type: 'finish-take', take: state.take }] };
          return pause(state, [{ type: 'leave-take' }]);
        case 'transcribing':
          return same(state);
        // Say more while it works (the message queues behind the running turn).
        case 'waiting':
          return listen(state, [], { error: null, listenFirst: true });
        // Stop the voice and talk.
        case 'speaking':
          return interrupt(state);
        case 'paused':
          return listen(state, [], { error: null });
      }
  }
}
