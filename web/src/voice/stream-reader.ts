/**
 * Voice mode reads an answer as it is written: this picks, from one turn's streaming
 * text, the parts that can be said now. Pure (no timers, no browser calls).
 *
 * Text arrives as increments per assistant message (`msgId`). A message's text is
 * released a complete sentence at a time: one ending in a Chinese full stop,
 * exclamation or question mark, in '.', '!' or '?' followed by whitespace, or at a
 * newline. What it releases is raw text; the server cleans it into plain speech
 * (POST /api/v1/voice/spoken with `piece: true`).
 *
 *   - a line holding only `---` ends what is read of that message (the detail below
 *     it stays on screen), and the reader records that it cut, so the rest-on-screen
 *     line is said once at the end; a rule with nothing said before it is not a cut (the
 *     server's spokenPart rule): a message that opens with a table, a picture or a page
 *     and puts its words below the rule is read from there, never left silent;
 *   - front matter at the very top (`---`, `key: value` lines, `---`) is not read: a message
 *     that opens that way is held until the block closes, a line shows it is none (a
 *     sentence under a divider, told at its first words), the message ends, or it has run
 *     too long to be one; a message that ends with nothing said below its front matter (an
 *     answer written as `key: value` between two dividers) is read again from its top, so
 *     it is never left silent;
 *   - fenced code (``` or ~~~) is skipped; an unclosed fence holds everything after it;
 *     a table row (a line starting with `|`) is skipped too;
 *   - raw HTML is not read, by the rule the server cleans a whole reply with
 *     (src/core/tts/spoken-markup.ts): a tag is taken whole, its quoted attributes
 *     included, so a full stop inside one never ends a sentence there; `<style>`,
 *     `<script>` and `<svg>` are skipped to their closing tag, a widget (`<div>`,
 *     `<table>`, a list) to its own closing tag or the next blank line; any other tag is
 *     only taken out. A page of markup spends none of the budget;
 *   - a list number ("1. Open the file") and an abbreviation ("Dr.", "e.g.") are not
 *     sentence ends, and a closing quote or bracket goes with the sentence it closes;
 *   - a message's unfinished last sentence is released when the message closes: a
 *     tool call starts, another message begins, or the turn ends;
 *   - a running estimate of spoken seconds stops it at the budget (a cut too);
 *   - `missed()` (the connection dropped while the turn ran, usually a restart): a message begun
 *     before it goes on only from its whole text, sent again or in the turn's result, and only what
 *     that has beyond the words already read is read: nothing twice, nothing left out, in order;
 *   - `mute()` (the person talked over it) says nothing more of what is open or
 *     comes next, until `resume()` (they sent something): messages after that are read.
 */

import { blockEnd, codeSpanEnd, frontMatterEnd, opens, rawEnd, scanFrom, tagAt, type ElementScan } from '@open-walnut/spoken-markup';

export const STREAM_BUDGET_SECONDS = 40;

/** Seconds a voice takes, roughly: about 4 Chinese characters or 2.5 English words a second
 *  (the server's src/core/tts/spoken-text.ts estimatedSeconds). */
export function estimatedSeconds(text: string): number {
  let cjk = 0, words = 0, inWord = false;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3040 && c <= 0x30ff)) { cjk++; inWord = false; }
    else if (/[\p{L}\p{N}]/u.test(ch)) { if (!inWord) words++; inWord = true; }
    else inWord = false;
  }
  return cjk * 0.25 + words * 0.4;
}

// The ideographic full stop, then the full-width exclamation and question marks.
const CJK_ENDS = new Set(['\u3002', '\uFF01', '\uFF1F']);
const ASCII_ENDS = new Set(['.', '!', '?']);
// Quotes and brackets that close a sentence: '"', "'", ')', ']', and their full-width forms.
const CLOSERS = new Set(['"', "'", ')', ']', '\u201D', '\u2019', '\u300D', '\u300F', '\uFF09']);
/** Words whose dot is not a sentence end. */
const ABBREVIATIONS = new Set(['dr', 'mr', 'mrs', 'ms', 'prof', 'sr', 'jr', 'st', 'vs', 'e.g', 'i.e', 'cf', 'approx', 'fig']);

/** The dot at the end of `seg` belongs to an abbreviation. */
function abbreviation(seg: string): boolean {
  const word = seg.slice(seg.search(/\S+$/)).replace(/^[("'\[]+/, '').toLowerCase();
  return ABBREVIATIONS.has(word);
}
const FENCES = ['```', '~~~'];
/** What of a sentence can be words: its pictures taken out (its tags went as it was read). */
const words = (s: string) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/ {2,}/g, ' ');

interface Message {
  id: string;
  /** Begun before increments were missed (`missed()`): `again` once its whole text is on its way. */
  stale?: 'missed' | 'again';
  text: string;
  /** Next index of `text` to look at. */
  pos: number;
  /** The sentence being built (fenced text left out). */
  seg: string;
  lineStart: number;
  /**
   * Only white space stands before `pos` on its line, counted the way the server counts it
   * (withoutMarkup): a tag that is only taken out leaves it as it was, and what follows an
   * element skipped whole begins a line. So two widgets side by side are both skipped, and a
   * style block after an empty `<span></span>` is still one.
   */
  bol: boolean;
  fence: string | null;
  /** Index just after the `---` line that ended its spoken part, or -1. */
  ruleEnd: number;
  muted: boolean;
  /** Something of this message could be said (released, or held back only by a mute or the budget). */
  spoke: boolean;
  /** Inside an element that is skipped whole (a widget, a style block): where the search for its end is. */
  skip: (ElementScan & { raw: boolean }) | null;
  /** An element of it was skipped whole. */
  skipped: boolean;
  /** Its top was looked at for front matter (`pos` is past any). */
  topSeen: boolean;
  /** Index just after the front matter that was left out, or 0. */
  front: number;
  /** Index just after the last tag that was only taken out, or -1. */
  tagEnd: number;
}

export type ResultOutcome = 'read' | 'muted' | 'unseen';

export interface ResultMatch {
  outcome: ResultOutcome;
  /** The message the result is (its order in the turn), or -1. */
  index: number;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const speakable = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** This many characters the same are no chance. */
const SURE_OVERLAP = 8;

/**
 * Where in `text` the words after `read` begin, when `text` is the same words from the top, or from
 * the top of a later part of them (a message of two text blocks comes again a block at a time), or
 * from before `read` began (it was picked up part way through);
 * -1 when it is neither.
 */
function unreadFrom(read: string, text: string): number {
  if (text.startsWith(read)) return read.length;
  const at = read.length >= SURE_OVERLAP ? text.indexOf(read) : -1;
  if (at >= 0) return at + read.length;
  for (let n = Math.min(read.length, text.length) - 1; n >= SURE_OVERLAP; n--) {
    if (read.endsWith(text.slice(0, n))) return n;
  }
  return -1;
}

/** A message sent: how many messages of the turn had begun by then, whether later ones were muted until it, and whether the turn is its own. */
export interface Sent { at: number; muted: boolean; began: boolean }

export class StreamReader {
  private readonly messages: Message[] = [];
  private readonly open = new Map<string, Message>();
  private seconds = 0;
  private overBudget = false;
  private muteNew = false;
  /** Increments of this turn were missed. */
  private gap = false;
  /** Messages left to the turn's result (`leave`). */
  private readonly left = new Set<string>();
  /** Bumps on every mute: a piece released before it is dropped wherever it still waits. */
  muteCount = 0;
  /** Segments released this turn. */
  released = 0;
  /** The messages sent that this turn answers or ran under, but for those refused (`takeBack`). */
  private sends: Sent[] = [];

  constructor(private readonly budgetSeconds = STREAM_BUDGET_SECONDS) {}

  /** `delta` of message `msgId` arrived; returns the segments that can be said now. */
  feed(msgId: string | undefined, delta: string): string[] {
    const key = msgId ?? '';
    const out: string[] = [];
    const old = this.staleOne(key);
    if (old?.stale === 'again') return this.goOn(old, delta);
    let m = this.open.get(key);
    if (!m) {
      // Another message begins: the ones still open are finished.
      out.push(...this.closeOpen());
      m = { id: key, text: '', pos: 0, seg: '', lineStart: 0, bol: true, fence: null, ruleEnd: -1, muted: this.muteNew, spoke: false, skip: null, skipped: false, topSeen: false, front: 0, tagEnd: -1 };
      this.messages.push(m);
      this.open.set(key, m);
    }
    m.text += delta;
    out.push(...this.scan(m, false));
    return out;
  }

  /** The connection dropped while this turn ran: what was sent meanwhile never came. */
  missed(): void {
    this.gap = true;
    for (const m of this.messages) m.stale = 'missed';
  }

  /**
   * Whether an increment can be read where it stands. After a gap, not one that names no message
   * (a restarted server does not know which it is of), nor the next words of a message begun before
   * the gap: both come again, with what was missed before them, as that message's whole text.
   */
  takes(msgId: string | undefined, delta: string): boolean {
    if (!this.gap) return true;
    const key = msgId ?? '';
    if (this.left.has(key)) return false;
    const old = this.staleOne(key);
    // Its whole text comes once more, and was read from elsewhere meanwhile.
    if (!old && key && delta.length >= SURE_OVERLAP * 2 && this.messages.some((m) => m.id === key && m.text.endsWith(delta))) return false;
    if (old?.stale === 'missed' && unreadFrom(old.text, delta) >= 0) old.stale = 'again';
    return old ? old.stale === 'again' : !!key || this.open.has(key);
  }

  /** Increments of this turn were missed. */
  get missedSome(): boolean {
    return this.gap;
  }

  /** `text` is of a message this turn has read some of. */
  knows(msgId: string | undefined, text: string): boolean {
    const key = msgId ?? '';
    return this.messages.some((m) => m.id === key && (!!key || unreadFrom(m.text, text) >= 0));
  }

  /** Nothing more of message `msgId` is read as it streams: some of it was missed, and it may be another turn's. */
  leave(msgId: string | undefined): void {
    if (msgId) this.left.add(msgId);
  }

  /** The turn's final text (`result`) after a gap: what of it was never read. */
  catchUp(result: string): string[] {
    // (A message of two text blocks ends in its result.)
    if (!this.gap || !this.messages.length || this.messages.some((m) => norm(m.text).endsWith(norm(result)))) return [];
    const old = [...this.messages].reverse().find((m) => m.text && unreadFrom(m.text, result) >= 0);
    return old ? this.goOn(old, result) : this.feed('result', result);
  }

  private staleOne(key: string): Message | undefined {
    return this.gap ? [...this.messages].reverse().find((m) => m.id === key && m.stale) : undefined;
  }

  /** `text` is the whole text of `m`, or of the part it stopped in: it goes on from where it was read to. */
  private goOn(m: Message, text: string): string[] {
    const from = unreadFrom(m.text, text);
    if (from < 0) return [];
    m.stale = undefined;
    m.text += text.slice(from);
    this.open.set(m.id, m);
    return this.scan(m, false);
  }

  /** The open messages are finished (a tool call starts): their last sentences go too. */
  closeOpen(): string[] {
    const out: string[] = [];
    for (const m of this.open.values()) out.push(...this.scan(m, true));
    this.open.clear();
    return out;
  }

  /** The turn ended. */
  finish(): string[] {
    return this.closeOpen();
  }

  mute(): void {
    this.muteBegun();
    this.muteNew = true;
  }

  /** What has begun is not read on; a message that begins later is. */
  muteBegun(): void {
    this.muteCount++;
    for (const m of this.messages) m.muted = true;
  }

  /** Messages that begin from now on are read again (what is open stays muted). */
  resume(): void {
    this.muteNew = false;
  }

  /** How many messages had begun when a message was first sent during this turn, or -1. */
  get sendMark(): number {
    return this.sends.find((s) => !s.began)?.at ?? -1;
  }

  /** The person sent a message while this turn runs: what began before it answers the older one. `began`: this turn is that message's own. */
  markSend(began = false): Sent {
    const sent: Sent = { at: this.messages.length, muted: this.muteNew, began };
    this.sends.push(sent);
    return sent;
  }

  /** The turn of the messages sent during `older` begins: they are this one's own. */
  takeOver(older: StreamReader): void {
    this.sends = older.sends.filter((s) => !s.began).map((s) => Object.assign(s, { at: 0, muted: false, began: true }));
  }

  /** That message was refused: nothing answers it, and what was cut to say it stays cut. True when nothing is left of this turn: no text, and no message it could answer. */
  takeBack(sent: Sent): boolean {
    const i = this.sends.indexOf(sent);
    if (i < 0) return false;
    this.sends.splice(i, 1);
    if (sent.muted) {
      const later = this.sends[i];
      if (later) later.muted = true;
      else this.muteNew = true;
    }
    return this.empty && !this.sends.length;
  }

  /** No text of this turn has arrived yet. */
  get empty(): boolean {
    return this.messages.length === 0;
  }

  /**
   * Something was left out: a `---` rule with detail after it, the budget ran out, or the turn
   * was nothing but a widget or a page (nothing of it could be said, so the line that says the
   * rest is on screen is all there is to say).
   */
  get cut(): boolean {
    return this.overBudget
      || this.messages.some((m) => !m.muted && m.ruleEnd >= 0 && m.text.slice(m.ruleEnd).trim() !== '')
      || (this.released === 0 && this.messages.some((m) => !m.muted && m.skipped));
  }

  /** Every message's text, for the server to find the rest-on-screen line in. */
  allText(): string {
    return this.messages.map((m) => m.text).join('\n\n');
  }

  /** Whether the turn's final text (`result`) was read as it streamed, muted, or never seen. */
  outcome(result: string): ResultOutcome {
    return this.match(result).outcome;
  }

  /** The same, with the message it matched. */
  match(result: string): ResultMatch {
    const want = norm(result);
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]!;
      if (norm(m.text) === want) return { outcome: m.muted ? 'muted' : 'read', index: i };
    }
    return { outcome: 'unseen', index: -1 };
  }

  private scan(m: Message, final: boolean): string[] {
    const out: string[] = [];
    const t = m.text;
    let i = m.pos;
    let seg = m.seg;
    const push = () => {
      const s = words(seg).trim();
      seg = '';
      // A table row has no spoken form.
      if (!speakable(s) || t.slice(m.lineStart, m.lineStart + 64).trimStart().startsWith('|')) return;
      m.spoke = true;
      if (m.muted || this.overBudget) return;
      const secs = estimatedSeconds(s);
      if (this.seconds > 0 && this.seconds + secs > this.budgetSeconds) { this.overBudget = true; return; }
      this.seconds += secs;
      this.released++;
      out.push(s);
    };
    if (!m.topSeen) {
      // Front matter at the very top is not the answer. While the top may still turn out to be
      // one (it opens with `---` and a `key: value` line), nothing of it is handed on.
      const top = frontMatterEnd(t, final);
      if (top < 0) return out;
      m.topSeen = true;
      m.front = top;
      i = top;
      m.lineStart = top;
    }
    while (i < t.length && m.ruleEnd < 0) {
      if (m.skip) {
        // Its end may still be on its way; one that never comes holds the rest of the message.
        const end = m.skip.raw ? rawEnd(t, m.skip) : blockEnd(t, m.skip);
        if (end < 0) { if (final) i = t.length; break; }
        i = end;
        m.skip = null;
        m.bol = true;
        if (t[i - 1] === '\n') m.lineStart = i;
        continue;
      }
      if (m.fence) {
        const close = t.indexOf(m.fence, i);
        if (close < 0) {
          // A closing fence may be split across increments: look again from its possible start.
          i = final ? t.length : Math.max(i, t.length - (m.fence.length - 1));
          break;
        }
        i = close + m.fence.length;
        m.fence = null;
        m.lineStart = i;
        m.bol = true;
        continue;
      }
      const c = t[i]!;
      if (c === '<') {
        const lineStart = m.bol;
        const tag = tagAt(t, i, lineStart, i === m.tagEnd);
        // A tag still being written: wait for its end, so nothing inside it is taken for a sentence.
        if (tag === 'partial' && !final) break;
        if (tag && tag !== 'partial') {
          const kind = opens(tag, lineStart);
          if (kind) { push(); m.skip = { ...scanFrom(tag.name, tag.end), raw: kind === 'raw' }; m.skipped = true; }
          else { seg += ' '; m.tagEnd = tag.end; }
          i = tag.end;
          continue;
        }
      }
      if (c === '`' || c === '~') {
        const mark = FENCES.find((f) => f[0] === c)!;
        if (t.startsWith(mark, i)) { push(); m.fence = mark; i += mark.length; continue; }
        // One or two marks at the end: a fence may be starting.
        if (!final && mark.startsWith(t.slice(i))) break;
        if (c === '`') {
          // An inline code span is words, never markup: `<div>` in backticks names a tag.
          const close = codeSpanEnd(t, i);
          if (close > 0) { seg += t.slice(i, close); i = close; m.bol = false; continue; }
          // Still open on a line that has not ended: where it closes decides what a `<` after it is.
          if (!final && t.indexOf('\n', i) < 0) break;
        }
      }
      if (c === '\n') {
        m.bol = true;
        if (t.slice(m.lineStart, i).trim() === '---') {
          seg = '';
          // With nothing sayable above it, the words are below: read on.
          if (m.spoke) { m.ruleEnd = i + 1; break; }
          i++;
          m.lineStart = i;
          continue;
        }
        push();
        i++;
        m.lineStart = i;
        continue;
      }
      if (c !== ' ' && c !== '\t') m.bol = false;
      if (CJK_ENDS.has(c)) { seg += c; i++; push(); continue; }
      if (ASCII_ENDS.has(c)) {
        let j = i + 1;
        while (j < t.length && CLOSERS.has(t[j]!)) j++;
        // "2.5", "app.ts": the end shows only with the next character after any closers.
        if (j >= t.length && !final) break;
        const ends = (j >= t.length || /\s/.test(t[j]!))
          && !(c === '.' && (abbreviation(seg) || /^\s*\d+$/.test(t.slice(m.lineStart, i))));
        seg += t.slice(i, j);
        i = j;
        if (ends) push();
        continue;
      }
      seg += c;
      i++;
    }
    m.pos = i;
    m.seg = seg;
    if (final && m.ruleEnd < 0) {
      // The last line may be the rule itself (nothing after it: not a cut).
      if (!m.fence && t.slice(m.lineStart).trim() === '---') { if (m.spoke) m.ruleEnd = t.length; }
      else push();
      m.seg = '';
      m.pos = t.length;
      if (!m.spoke && m.front > 0) {
        // Nothing below the front matter could be said: it is all there is to say, so the
        // message is read again from its top, as one that opens with a divider (the server's
        // spokenPart rule). Nothing of it was handed on, so nothing is said twice.
        Object.assign(m, { pos: 0, lineStart: 0, bol: true, fence: null, skip: null, front: 0, tagEnd: -1 });
        return this.scan(m, true);
      }
    }
    return out;
  }
}
