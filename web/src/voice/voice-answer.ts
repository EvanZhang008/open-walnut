/**
 * The session's answer in voice mode, read as it streams.
 *
 * Fed the session's stream (text increments, tool calls, the turn's end), it keeps
 * one StreamReader per turn (stream-reader.ts picks the sentences that can be said
 * now), has the server clean each part (POST /api/v1/voice/spoken, `piece: true`),
 * strictly in order, and hands it to the conversation as a `piece`. At the turn's
 * end it adds the rest-on-screen line when the reader cut something, and falls back
 * to reading the whole result when none of it streamed (events missed, an error).
 *
 * A reply that does not read in the user's language is not said while it streams
 * (src/lib/reply-language-live.ts): the turn-end check may send it back to be
 * written again, and words said cannot be taken back. It is said once a tool or
 * the turn's end shows it stays; a reply sent back is never said.
 *
 * Every turn has an id, stamped on every `SpokenReply` handed out for it (its
 * pieces, its rest line, a result read whole, the runs and the Replay joined from
 * them): the speaker reads all the words of one turn with one voice (voice-speaker.ts).
 *
 * No React here: useVoiceConversation makes one and forwards the events to it.
 */

import { spokenReply, type SpokenReply } from '../api/voice';
import { log } from '../utils/log';
import { joinSpoken, type VoiceEvent, type VoiceState } from './conversation-machine';
import { StreamReader, type Sent } from './stream-reader';
import { askUntilAnswered, mayPass, type Waits } from './broken-piece';
import { LiveReplyHold } from '../../../src/lib/reply-language-live';
import { replyHoldScript } from '../api/reply-language';

export interface VoiceAnswerHost {
  sessionId(): string;
  state(): VoiceState | null;
  /** Bumps on every open and close of the conversation. */
  gen(): number;
  dispatch(event: VoiceEvent): void;
  /** An answer nobody sent a voice message for begins (a typed message's, the session's own): what was said before is another answer's. */
  began?(): void;
  /** Words of this message are read aloud: the chat keeps them on screen (read-aloud-rows.ts). */
  readAloud?(msgId: string): void;
  /** The server stayed away: the rest of an answer is not read. */
  lost?(): void;
  /** How long the server is waited for (broken-piece.ts); a test makes it short. */
  waits?: Waits;
}

interface Turn {
  /** Stamped on everything said of it (`SpokenReply.turn`). */
  id: number;
  reader: StreamReader;
  /** What was said of it, in order (for Replay). */
  said: SpokenReply[];
  /** One voice for the whole turn, once its words show a clear language. */
  language: string | null;
  /** Its first words while they are too few to tell their language: said with the next ones. */
  lead: string | null;
  /** The messages the words not yet handed on are of (`lead`'s too). */
  from: Set<string>;
  /** The message fed last: what a tool call or the turn's end closes is its. */
  fed?: string;
  /** The only message it was to answer was refused: it never comes. */
  gone?: true;
}

interface StreamEvent {
  sessionId?: string;
  delta?: string;
  msgId?: string;
  msgIds?: unknown;
  parentToolUseId?: string;
  result?: string;
  isError?: boolean;
  interrupted?: boolean;
}

const ERROR_LINE = 'Something went wrong. The details are on screen.';
/** The words of the pieces said lately, by their text, for the speaker. */
const KEPT_WORDS = 64;
/** A result with the same words this soon after the last one, with no turn running: announced twice. */
const REPEAT_MS = 60_000;
/** The same, right after the next send and before any of its text: still the old one announced again. */
const ECHO_MS = 5_000;

// One count for every answer reader of the page: an id never names two turns to a speaker.
let turnIds = 0;
const nextTurnId = (): number => ++turnIds;
const newTurn = (): Turn => ({ id: nextTurnId(), reader: new StreamReader(), said: [], language: null, lead: null, from: new Set() });

/** The pieces as one reply, of the turn its first piece is of. */
function joined(said: SpokenReply[]): SpokenReply | null {
  if (!said.length) return null;
  const text = said.map((r) => r.text).reduce(joinSpoken);
  // Words said before their turn showed its language name no turn: the run is of the first piece that does.
  const first = said.find((r) => r.turn !== undefined) ?? said[0]!;
  const turn = first.turn;
  return {
    text, language: first.language, truncated: said.some((r) => r.truncated), chunks: said.flatMap((r) => (r.chunks.length ? r.chunks : [r.text])),
    ...(turn !== undefined ? { turn } : {}),
  };
}

/**
 * The language words are said in, or null while too few to tell ("OK."). Unlike the
 * server's detection, one Chinese character is enough to rule out an English voice.
 */
export function clearLanguage(text: string): string | null {
  let cjk = 0, kana = 0, letters = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x3040 && c <= 0x30ff) kana++;
    else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) cjk++;
    else if (/\p{L}/u.test(ch)) letters++;
  }
  if (kana > 0 && kana * 5 >= cjk) return 'ja-JP';
  if (cjk > 0 && cjk / (cjk + letters) >= 0.15) return 'zh-CN';
  return letters >= 12 ? 'en-US' : null;
}

/** The session's messages as they stand now, in order; `over`: its turn has ended; `ours`: they are what came after this turn's message. */
export interface RunningTexts { texts: { msgId?: string; text: string }[]; over: boolean; ours?: boolean }
interface Late { kind: 'onDelta' | 'onToolUse' | 'onResult' | 'onSentBack'; data: unknown }

export class VoiceAnswer {
  private turn: Turn | null = null;
  /** A turn whose result is still being finished (its last pieces, its rest line): a barge-in mutes it too. */
  private ending: Turn | null = null;
  /** What the session said last beside a running step (`sayBeside`): a voice of its own, muted with the turn. */
  private beside: Turn | null = null;
  /** The message those words answer, until they begin to be read (`reads`). */
  private besideOf: string | null = null;
  private chain: Promise<void> = Promise.resolve();
  /** What came while the server is asked what was missed (`reconnected`), in order. */
  private late: Late[] | null = null;
  private asked = 0;
  /** The message whose words were held (`hold`) at a drop: they come again with its whole text. */
  private heldId: string | undefined;
  private readonly words = new Map<string, SpokenReply>();
  private lastReply: SpokenReply | null = null;
  /** The bar's Stop ended the turn: its interrupted result is never read. */
  private stopped = false;
  /** The last answer read, so a result announced twice is read once. */
  private lastResult: { text: string; at: number } | null = null;
  /** The words of a reply held while they do not read in the user's language. */
  private hold = new LiveReplyHold();

  constructor(private readonly host: VoiceAnswerHost) {}

  /** A message went out: its turn is read as it streams (a muted turn reads what comes next).
   *  `reopen`: true when the reading of a running turn had broken off (`VoiceSpeaker.reopen`): the rest of the message it broke off in stays unread.
   *  Returned: what to call when the message is refused after all. It takes back what this did, and says whether a turn still runs. */
  sent(reopen?: (turn: number) => boolean): () => boolean {
    this.stopped = false;
    let sent: Sent;
    if (this.turn) {
      if (reopen?.(this.turn.id)) { this.turn.lead = null; this.turn.reader.mute(); }
      sent = this.turn.reader.markSend();
      this.turn.reader.resume();
    } else {
      this.turn = newTurn();
      sent = this.turn.reader.markSend(true);
    }
    return () => {
      // (Words held back until their language is clear are words of a turn too.)
      if (this.turn?.reader.takeBack(sent) && !this.hold.currentId) { this.turn.gone = true; this.turn = null; }
      return this.turn !== null;
    };
  }

  /** Nothing more of the running turn is read, nor of one still finishing. `begun`: of the running turn, only what it has begun to say. */
  mute(begun = false): void {
    // Held first words go with the answer they began: never said in front of the next one.
    for (const t of [this.turn, this.ending, this.beside]) if (t) { t.lead = null; t.from.clear(); }
    if (begun) this.turn?.reader.muteBegun(); else this.turn?.reader.mute();
    this.ending?.reader.mute();
    this.beside?.reader.mute();
  }

  /** The person stopped the turn from the bar. */
  runStopped(): void {
    this.stopped = true;
    this.mute();
  }

  /** The conversation closed: whatever is still on its way is dropped (the generation changed too). */
  reset(): void {
    this.turn = null;
    this.ending = null;
    this.beside = null;
    this.besideOf = null;
    this.hold = new LiveReplyHold();
    this.late = null;
    this.heldId = undefined;
    this.chain = Promise.resolve();
  }

  /** The words to say for a `speak` or `enqueue` effect. */
  wordsFor(text: string): SpokenReply | null {
    return this.words.get(text) ?? this.runFor(text) ?? this.last();
  }

  /** Pieces kept while the person had the floor are said as one: the run of kept pieces these words are. */
  private runFor(text: string): SpokenReply | null {
    const kept = [...this.words.values()];
    for (let end = kept.length - 1; end >= 0; end--) {
      if (!text.endsWith(kept[end]!.text)) continue;
      for (let start = end - 1; start >= 0; start--) {
        const run = joined(kept.slice(start, end + 1))!;
        if (run.text === text) return run;
        if (run.text.length >= text.length) break;
      }
    }
    return null;
  }

  /** Everything said in the last turn, for Replay. */
  last(): SpokenReply | null {
    return (this.turn && joined(this.turn.said)) ?? this.lastReply;
  }

  onDelta(data: unknown): void {
    const ev = data as StreamEvent;
    if (!this.mine(ev) || ev.parentToolUseId || !ev.delta || this.waits('onDelta', data)) return;
    if (!this.turn) {
      // The session started a turn itself: read it only while the person is quiet. Otherwise
      // its result is read whole when it ends, as before (held while they talk).
      const s = this.host.state()!;
      if (!(s.phase === 'waiting' || s.phase === 'speaking' || (s.phase === 'listening' && !s.heard && !s.listenFirst))) return;
      this.turn = newTurn();
      this.host.began?.();
    }
    if (!this.turn.reader.takes(ev.msgId, ev.delta)) return;
    if (this.heldId && ev.msgId === this.heldId) this.hold.next();
    this.heldId = undefined;
    // Another message: the words held of the one before are said, or dropped when they were the
    // turn's held last words (LiveReplyHold.switchTo).
    const prevId = this.hold.currentId;
    const prev = this.hold.switchTo(ev.msgId);
    if (prev) this.feed(this.turn, prevId, prev);
    const words = this.hold.text(ev.msgId, ev.delta, replyHoldScript());
    if (words) this.feed(this.turn, ev.msgId, words);
  }

  /**
   * The socket is back after a drop: what of the running turn was sent meanwhile never came
   * (StreamReader.missed). `now`: the session's messages as the server or the transcript hold them.
   * A message still being written when the server restarted is in neither: the rest of it comes with
   * its end or the turn's result.
   */
  async reconnected(now: () => Promise<RunningTexts>): Promise<void> {
    if (!this.turn) return;
    this.turn.reader.missed();
    this.heldId = this.hold.currentId;
    await this.fill(now);
  }

  /** The session went idle: a turn still open after a drop has ended, and its result was missed. */
  async idle(now: () => Promise<RunningTexts>): Promise<void> {
    if (this.turn?.reader.missedSome) await this.fill(async () => ({ ...await now(), over: true }));
  }

  /** Reads what the running turn missed; what arrives before the answer waits for it. */
  private async fill(now: () => Promise<RunningTexts>): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    const late: Late[] = this.late ?? [];
    this.late = late;
    const asked = ++this.asked;
    let held: RunningTexts = { texts: [], over: false };
    try { held = await now(); } catch (err) { this.warn('the running answer could not be read again', err); }
    // Closed, or asked again: that one's answer has these words too.
    if (this.late !== late || asked !== this.asked) return;
    this.late = null;
    const sessionId = this.host.sessionId();
    // Only from the newest message this turn has read. With none, all of it when it is known to answer
    // this turn's message; else it may be another turn's, and the result alone is read.
    const known = held.texts.map((t) => turn.reader.knows(t.msgId, t.text)).lastIndexOf(true);
    const taken = known >= 0 ? held.texts.slice(known) : held.ours ? held.texts : [];
    if (!taken.length) for (const t of held.texts) turn.reader.leave(t.msgId);
    for (const { msgId, text } of taken) this.onDelta({ sessionId, delta: text, msgId });
    // The server sent these words before it answered, so its answer has them, and stands after the tool calls before them.
    const inIt = late.map((s) => s.kind === 'onDelta' && taken.some((t) => t.msgId === (s.data as StreamEvent).msgId));
    const last = inIt.lastIndexOf(true);
    late.forEach((s, i) => { if (!inIt[i] && !(s.kind === 'onToolUse' && i < last)) this[s.kind](s.data); });
    // Its end was missed too.
    if (held.over && taken.length && this.turn === turn) this.onResult({ sessionId, result: taken.at(-1)!.text });
  }

  /** True while the server is asked what was missed: `data` waits for the answer. */
  private waits(kind: Late['kind'], data: unknown): boolean {
    this.late?.push({ kind, data });
    return !!this.late;
  }

  onToolUse(data: unknown): void {
    const ev = data as StreamEvent;
    if (!this.mine(ev) || ev.parentToolUseId || !this.turn || this.waits('onToolUse', data)) return;
    // A progress line in another language is never said (stepMissesScript).
    this.releaseHeld(this.turn, true);
    this.release(this.turn, this.turn.reader.closeOpen(), true);
  }

  /**
   * What the session said beside its running step to what the person just said (api/voice.ts voiceAside).
   * The turn itself goes on: its words are read after these, and its result is matched against its own words
   * only. False: they are not read (the turn is over or stopped, or the conversation is paused). Words that
   * come while a sound has the floor wait for what it was, as a piece of any answer does: a noise, and they are
   * read then (until 2026-12-29 they were dropped, and after the noise nobody answered); more words of the
   * person's, and they are let go (`unsaidBeside`). `of`: the message they answer.
   */
  sayBeside(words: string, of: string): boolean {
    const phase = this.host.state()?.phase;
    if (!this.turn || this.stopped || !phase || phase === 'paused') return false;
    this.beside = newTurn();
    this.besideOf = of;
    this.release(this.beside, [words], true);
    return true;
  }

  /** The speaker begins to read these words. */
  reads(text: string): void {
    // (A reply is read in pieces, and pieces kept while the person had the floor are read as one.)
    if (this.beside?.said.some((r) => r.text.includes(text) || text.includes(r.text))) this.besideOf = null;
  }

  /**
   * The person said more, or left: the message whose words beside the step were never begun, if there is one
   * (held for after a take, behind other words, or still loading). They are not said any more.
   */
  unsaidBeside(): string | null {
    const of = this.besideOf;
    this.besideOf = null;
    if (of) this.beside?.reader.mute();
    return of;
  }

  /** `session:reply-sent-back`: the held reply is never said. */
  onSentBack(data: unknown): void {
    const ev = data as StreamEvent;
    if (!this.mine(ev) || this.waits('onSentBack', data)) return;
    this.hold.sentBack(Array.isArray(ev.msgIds) ? ev.msgIds : []);
  }

  /** The words held so far are said: their reply stays. */
  private releaseHeld(turn: Turn, step = false): void {
    const id = this.hold.currentId;
    const words = step ? this.hold.toolStarts(replyHoldScript()) : this.hold.flush();
    if (words) this.feed(turn, id, words);
  }

  onResult(data: unknown): void {
    const ev = data as StreamEvent;
    if (!this.mine(ev) || this.waits('onResult', data)) return;
    const text = ev.isError ? ERROR_LINE : (ev.result ?? '');
    const now = Date.now();
    // Announced twice: only a repeat of a turn already over, decided before anything changes.
    // With a turn running, the same words are that turn's answer and are read, unless they come
    // seconds after the last ones with none of the new turn's text yet (the old one announced again).
    const ago = this.lastResult?.text === text ? now - this.lastResult.at : Infinity;
    const over = !this.turn && !this.host.state()?.turn;
    if ((over && ago < REPEAT_MS) || (this.turn?.reader.empty && ago < ECHO_MS)) return;
    const turn = this.turn;
    // A turn the person stopped from the bar is not read, nor a stopped turn with no words.
    // Any other answer is, even marked interrupted: a message sent into a busy or restarting
    // session, or sent again after a stop, comes back so (2026-11-22, the Mac app: the answer
    // to a voice message was skipped that way and nothing was said).
    if (ev.interrupted && (this.stopped || !(ev.result ?? '').trim())) {
      this.stopped = false;
      this.turn = null;
      this.hold.next();
      turn?.reader.mute();
      this.host.dispatch({ type: 'reply', spoken: null });
      return;
    }
    this.lastResult = { text, at: now };
    // The turn ended without sending the held words back: they are its answer.
    if (turn) this.releaseHeld(turn);
    this.hold.next();
    if (turn && !ev.isError) this.release(turn, turn.reader.catchUp(text));
    if (turn) this.release(turn, turn.reader.finish(), true);
    const { outcome, index } = turn && !ev.isError ? turn.reader.match(text) : { outcome: 'unseen' as const, index: -1 };
    // A message sent while this turn ran gets a turn of its own when this result answers
    // something that began before it: this ends only the older turn.
    const continues = !!turn && outcome !== 'unseen' && turn.reader.sendMark >= 0 && index < turn.reader.sendMark;
    const next = continues && turn ? newTurn() : null;
    if (next && turn) next.reader.takeOver(turn.reader);
    this.turn = next;
    this.ending = turn;
    const muteCount = turn?.reader.muteCount ?? 0;
    const muted = () => !!turn && turn.reader.muteCount !== muteCount;
    const gen = this.host.gen();
    // (Asked when it is told: the message may have been refused meanwhile.)
    const more = () => (next && !next.gone ? { continues: true } : {});
    this.then(async () => {
      try {
        if (gen !== this.host.gen()) return;
        if (turn && (outcome !== 'unseen' || turn.said.length)) {
          // Said as it streamed (or talked over): at most the rest-on-screen line is left. A result
          // that matches no streamed message (a missed increment, a turn picked up part way through) is never
          // read whole again after its pieces: only its rest line, when it has a cut.
          let line: SpokenReply | null = null;
          const source = outcome === 'read' ? (turn.reader.cut ? turn.reader.allText() : null) : outcome === 'unseen' ? text : null;
          const language = turn.language ?? clearLanguage(turn.said.map((r) => r.text).join(' ')) ?? turn.said[0]?.language;
          if (source !== null && !muted()) {
            try {
              const rest = (await spokenReply(source, language ? { language } : {}))?.rest;
              if (rest) line = { text: rest, language: language ?? 'en-US', truncated: false, chunks: [rest], turn: turn.id };
            } catch (err) { this.warn('rest line failed', err); }
            if (gen !== this.host.gen()) return;
          }
          if (muted()) line = null;
          if (line) { turn.said.push(line); this.keep(line); }
          this.lastReply = joined(turn.said) ?? this.lastReply;
          this.host.dispatch({ type: 'reply', spoken: line?.text ?? null, streamed: true, ...more() });
          return;
        }
        // Nothing of it streamed: the whole answer, as before.
        let reply: SpokenReply | null = null;
        try { reply = await this.clean(text, {}, () => gen === this.host.gen()); } catch (err) {
          this.warn('spoken text failed', err);
          if (gen === this.host.gen()) this.host.lost?.();
        }
        if (gen !== this.host.gen()) return;
        // A result with no turn of its own (nothing of it streamed, no send seen) is a turn all the same.
        if (reply) reply = { ...reply, turn: turn?.id ?? nextTurnId() };
        if (reply) { this.lastReply = reply; this.keep(reply); }
        this.host.dispatch({ type: 'reply', spoken: reply?.text ?? null, ...more() });
      } finally {
        if (this.ending === turn) this.ending = null;
      }
    });
  }

  private mine(ev: StreamEvent): boolean {
    return this.host.state() !== null && ev.sessionId === this.host.sessionId();
  }

  /** Words of message `id` arrived: what of it can be said now is. */
  private feed(turn: Turn, id: string | undefined, words: string): void {
    turn.fed = id;
    this.release(turn, turn.reader.feed(id, words));
  }

  /** Cleans `segments` on the server and hands them on as one piece, after everything before. */
  private release(turn: Turn, segments: string[], last = false): void {
    if (!segments.length && !last) return;
    const gen = this.host.gen();
    const muteCount = turn.reader.muteCount;
    const id = turn.fed;
    const current = () => gen === this.host.gen() && turn.reader.muteCount === muteCount;
    this.then(async () => {
      const text = [...(turn.lead ? [turn.lead] : []), ...segments].join('\n');
      turn.lead = null;
      if (id && segments.length) turn.from.add(id);
      if (!text || !current()) { turn.from.clear(); return; }
      let piece: SpokenReply | null = null;
      try { piece = await this.clean(text, { piece: true }, current); } catch (err) {
        this.warn('spoken piece failed', err);
        // The server stayed away: the reading ends here. What comes after would be read with this part missing.
        if (mayPass(err) && current()) { turn.reader.mute(); this.host.lost?.(); }
      }
      if (!piece || !current()) { turn.from.clear(); return; }
      // The turn's voice is decided by the first words that show a language clearly. Words too
      // few to tell ("OK.") wait for the next ones and are said with them, so the first piece a
      // turn asks a voice for is already in the turn's language: asked alone, "OK." got the
      // English voice and pinned the whole Chinese answer after it to that voice. They wait no
      // longer than the message they are in (`last`: a tool call, the turn's end). Said alone
      // then, they name no turn (the speaker reads them as a turn of their own), so the voice
      // they got pins nothing: "OK.", a tool call, then the answer in Chinese is read by the
      // Chinese voice.
      turn.language ??= clearLanguage([...turn.said.map((r) => r.text), piece.text].join(' '));
      if (!turn.language && !turn.said.length && !last) { turn.lead = text; return; }
      piece = { ...piece, language: turn.language ?? piece.language, ...(turn.language ? { turn: turn.id } : {}) };
      turn.said.push(piece);
      this.keep(piece);
      this.host.dispatch({ type: 'piece', spoken: piece.text });
      for (const of of turn.from) this.host.readAloud?.(of);
      turn.from.clear();
    });
  }

  /** What to say for `text`, asked until the server answers (it may be restarting) or nobody wants it any more. */
  private clean(text: string, opts: { piece?: boolean }, wanted: () => boolean): Promise<SpokenReply | null> {
    const over = new AbortController();
    return askUntilAnswered(() => spokenReply(text, opts), over.signal, { waits: this.host.waits, onMiss: () => { if (!wanted()) over.abort(); } });
  }

  /** Runs `step` after every step before it (pieces are cleaned and said strictly in order). */
  private then(step: () => Promise<void>): void {
    this.chain = this.chain.then(step).catch((err) => this.warn('voice answer step failed', err));
  }

  private keep(reply: SpokenReply): void {
    this.words.delete(reply.text);
    this.words.set(reply.text, reply);
    while (this.words.size > KEPT_WORDS) this.words.delete(this.words.keys().next().value!);
  }

  private warn(message: string, err: unknown): void {
    log.warn('voice', message, { sessionId: this.host.sessionId(), error: err instanceof Error ? err.message : String(err) });
  }
}
