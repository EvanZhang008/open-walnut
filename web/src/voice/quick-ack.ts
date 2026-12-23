/**
 * Voice mode's quick acknowledgement, the client's part: one short sentence about what the person
 * just said, heard while the session is already at work on it (the server writes it,
 * src/core/sessions/voice-ack.ts).
 *
 * It is asked for beside the send, never before it, so the work starts as soon as it would without
 * it. It is said only when all of this holds:
 *   - the session has the message (`delivered`, by the send's own message id): what it says about
 *     the work is true, also when the send waits for a host or fails;
 *   - nothing of the answer was read yet (the machine takes the `ack` event only then);
 *   - a question that needs no work, asked of a session with nothing else to do, waits ANSWER_GRACE_MS first
 *     (ANSWER_BY_MS after their pause at the latest) and gives way as soon as the answer's text begins: an
 *     answer that comes at once has nothing said in front of it;
 *   - it is not later than ACK_LATE_MS after the person's words went out, nor than LONGEST_SILENCE_MS after
 *     their last word: the first leaves out how long their words took to be transcribed.
 *
 * The live words (voice/live-words.ts) usually hold the whole sentence before the take's own
 * transcription is back, so the sentence is asked for from them (`prepare`) and used when the words
 * sent turn out to be the same (`sameWords`); otherwise it is asked for again with those.
 *
 * Two misses in a row and the session is asked to say its own first sentence again (`on`).
 */

import { voiceAck, type SpokenReply, type VoiceAckAnswer } from '../api/voice';
import { log } from '../utils/log';
import { LISTEN_OPTIONS } from './voice-activity';

/** How long an answer that needs no work gets to come by itself. */
export const ANSWER_GRACE_MS = 1_500;
/** The same, counted from when the pause that ended their words was told: a slow transcription is not waited out twice. */
export const ANSWER_BY_MS = 2_500;
/** Later than this after the words went out, an acknowledgement is no use any more. */
export const ACK_LATE_MS = 8_000;
/** Nor this long after their last word: "let me look" after a long silence is odd (the phone's `longestSilence`). */
export const LONGEST_SILENCE_MS = 10_000;
/** How long the waiting cue holds back for one: most are said sooner, and a wait with no sign of life for longer is worse than a cue broken into. */
export const CUE_HOLD_MS = 4_000;
const MISSES_MAX = 2;
const KEPT = 5;

/** Letters and digits only: punctuation and spacing differ between two hearings of the same words. */
const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The words drafted say what the words sent do: the same, or all but a last bit of them. */
export function sameWords(draft: string, sent: string): boolean {
  const a = bare(draft);
  const b = bare(sent);
  return a.length > 0 && b.startsWith(a) && a.length >= b.length * 0.85;
}

export interface QuickAckHost {
  sessionId(): string;
  /** Say it now, and none of it after `until` (performance.now); false when the conversation has moved on (the answer sounds, the person talks). */
  say(reply: SpokenReply, until: number): boolean;
  /** A step of the round, for its log line. */
  mark(name: 'ackTextMs' | 'deliveredMs'): void;
  /** `pending` is false from now on: it was said, given up, or takes too long to hold the cue for. */
  settled(): void;
}

/** The send this round's acknowledgement goes with. */
export interface AckedSend {
  /** The server took it and gave it this id. */
  accepted(messageId: string): void;
  failed(): void;
}

interface Round {
  /** The session was in the middle of a turn: its text now is that turn's, no answer to these words. */
  busy: boolean;
  answer: VoiceAckAnswer | null;
  /** The send's message id, once the server named it. */
  messageId: string | null;
  deliveredIds: Set<string>;
  deliveredAt: number | null;
  /** When the pause that ended their words was told (a little over a second after the last one). */
  stoppedAt: number;
  /** Later than this it is not said (performance.now): a timer can come late on a page that hung. */
  until: number;
  /** Some of the answer's text came. */
  text: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  late: ReturnType<typeof setTimeout>;
  /** Runs while the waiting cue holds back for it. */
  hold: ReturnType<typeof setTimeout> | null;
}

export class QuickAck {
  private round: Round | null = null;
  private misses = 0;
  private said: string[] = [];
  /** Asked for from the live words, before the words were sent. */
  private early: { words: string; busy: boolean; asked: Promise<VoiceAckAnswer> } | null = null;

  /** `able`: the server says a model there can write it (voice status `ack`). */
  constructor(private readonly host: QuickAckHost, private readonly able: boolean) {}

  /** This round has one: the send asks for the hint that tells the session not to write its own. */
  get on(): boolean {
    return this.able && this.misses < MISSES_MAX;
  }

  /** One is likely said soon: the waiting cue holds back, so the acknowledgement does not break into it. */
  get pending(): boolean {
    return !!this.round?.hold;
  }

  /** The person stopped talking and these are their words so far as drafted: ask now, for a send that follows. */
  prepare(words: string, before: string | null, busy: boolean): void {
    if (!this.on || (this.early && this.early.busy === busy && sameWords(this.early.words, words))) return;
    const early = { words, busy, asked: this.ask(words, before, busy) };
    this.early = early;
    // One that failed is asked for again with the send.
    void early.asked.then((answer) => { if (answer.failed && this.early === early) this.early = null; });
  }

  private ask(words: string, before: string | null, busy: boolean): Promise<VoiceAckAnswer> {
    return voiceAck({ text: words, busy, said: this.said, ...(before ? { before } : {}) }).catch((err) => {
      log.warn('voice', 'the quick acknowledgement was not written', { sessionId: this.host.sessionId(), error: err instanceof Error ? err.message : String(err) });
      return { kind: 'none', say: null, failed: true } as VoiceAckAnswer;
    });
  }

  /** The person's words go out now. `busy`: the session is in the middle of a turn. `stoppedAt`: when the pause that ended them was told. */
  begin(words: string, before: string | null, busy: boolean, stoppedAt = performance.now()): AckedSend | null {
    this.drop('a newer message');
    const early = this.early;
    this.early = null;
    if (!this.on) return null;
    // The pause is told once it has lasted endSilenceMs.
    const left = Math.min(ACK_LATE_MS, stoppedAt - LISTEN_OPTIONS.endSilenceMs + LONGEST_SILENCE_MS - performance.now());
    if (left <= 0) {
      log.info('voice', 'no quick acknowledgement', { sessionId: this.host.sessionId(), why: 'their last word is too long ago', delivered: false });
      return null;
    }
    const round: Round = {
      busy, answer: null, messageId: null, deliveredIds: new Set(), deliveredAt: null, stoppedAt, until: performance.now() + left, text: false, timer: null,
      late: setTimeout(() => { if (this.round === round) this.drop('late'); }, left),
      hold: setTimeout(() => { round.hold = null; if (this.round === round) this.host.settled(); }, CUE_HOLD_MS),
    };
    this.round = round;
    const asked = early && early.busy === busy && sameWords(early.words, words) ? early.asked : this.ask(words, before, busy);
    void asked.then((answer) => {
      // Counted once a round, whatever was asked for before it.
      this.misses = answer.failed ? this.misses + 1 : 0;
      if (this.round !== round) return;
      if (!answer.say) { this.drop(answer.failed ? 'failed' : answer.kind); return; }
      round.answer = answer;
      this.host.mark('ackTextMs');
      this.trySay();
    });
    // An older send can be answered after a newer one began: it speaks for its own round only.
    return {
      accepted: (messageId) => {
        if (this.round !== round) return;
        round.messageId = messageId;
        if (round.deliveredIds.has(messageId)) this.reached(round);
      },
      failed: () => { if (this.round === round) this.drop('the send failed'); },
    };
  }

  /** `session:messages-delivered`: the session has these messages. It can come before `accepted`. */
  onDelivered(data: unknown): void {
    const ev = data as { sessionId?: string; messageIds?: string[] };
    const round = this.round;
    if (!round || ev.sessionId !== this.host.sessionId()) return;
    for (const id of ev.messageIds ?? []) round.deliveredIds.add(id);
    if (round.messageId && round.deliveredIds.has(round.messageId)) this.reached(round);
  }

  /** Something of the session's answer comes (its text, or the whole result). */
  textBegan(): void {
    const round = this.round;
    if (!round || round.busy) return;
    round.text = true;
    if (round.answer?.kind === 'answer') this.drop('the answer came first');
  }

  drop(why: string): void {
    const round = this.round;
    if (!round) return;
    this.end(round);
    log.info('voice', 'no quick acknowledgement', { sessionId: this.host.sessionId(), why, delivered: round.deliveredAt !== null });
    this.host.settled();
  }

  private reached(round: Round): void {
    if (round.deliveredAt !== null) return;
    round.deliveredAt = performance.now();
    this.host.mark('deliveredMs');
    this.trySay();
  }

  private trySay(): void {
    const round = this.round;
    const reply = round?.answer?.say;
    if (!round || !reply || round.deliveredAt === null) return;
    if (performance.now() >= round.until) { this.drop('late'); return; }
    if (round.answer!.kind === 'answer' && !round.busy) {
      if (round.text) { this.drop('the answer came first'); return; }
      const left = Math.min(round.deliveredAt + ANSWER_GRACE_MS, round.stoppedAt + ANSWER_BY_MS) - performance.now();
      if (left > 0) {
        round.timer ??= setTimeout(() => { round.timer = null; if (this.round === round) this.trySay(); }, left);
        return;
      }
    }
    if (!this.host.say(reply, round.until)) { this.drop('the conversation moved on'); return; }
    this.said = [...this.said, reply.text].slice(-KEPT);
    this.end(round);
    this.host.settled();
  }

  private end(round: Round): void {
    this.round = null;
    for (const timer of [round.late, round.timer, round.hold]) if (timer) clearTimeout(timer);
  }
}
