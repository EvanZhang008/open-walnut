/**
 * What voice mode reads aloud from a reply, and in which language.
 *
 * A session's reply is written to be READ: markdown, code, tables, file paths.
 * Read aloud as-is, that is a minute of "asterisk asterisk" and "slash Users
 * slash". A voice send asks the session for a spoken answer first, with any
 * detail below a line holding only `---` (src/core/sessions/voice-reply.ts), so
 * the first rule is to read only what comes before that line. A reply that
 * ignores the shape (a turn the session started on its own) still has to sound
 * right, so the rest turns any reply into plain sentences.
 *
 * All of them are read. How long an answer is for the ear is the session's to
 * judge from what was asked: no length limit here, and no line of Walnut's own
 * after it ("the rest is on screen"), which sent a person who could not look at
 * a screen to one, after a part of the words written for them.
 *
 * The server's copy of ios-native/Walnut/Core/SpokenText.swift, so every client
 * (the web, and the phone through POST /api/v1/voice/spoken) reads the same words.
 * Pure and synchronous.
 */

import { frontMatterEnd, withoutMarkup } from './spoken-markup.js';

export interface SpokenText {
  /** The sentences to speak. */
  text: string;
  /** BCP-47 tag for the voice ("zh-CN", "en-US", "ja-JP"). */
  language: string;
  /** Something stands below the `---` line, which is not said. */
  truncated: boolean;
  /** `text` split into speakable pieces, in order: a client synthesizes the first
   *  while the next ones are fetched, so the voice starts after one short piece. */
  chunks: string[];
}

/** The longest chunk, in estimated seconds of speech, before it is cut at a clause. */
const CHUNK_SECONDS = 8;
/** The most characters in a chunk, for words that show no place to cut (a script with no spaces): a voice engine takes 2,000. */
const CHUNK_CHARS = 1000;

/** null when nothing speakable is left (a reply that was only code or a table). */
/** `language` (BCP-47): the language it is said in, when the caller knows it better than the text shows. */
export function prepareSpokenText(raw: string, language?: string): SpokenText | null {
  const { head, cutAtRule } = spokenPart(raw);
  // Nothing but a widget or a page: the words in it are the answer, and saying them beats silence.
  const text = plain(head) || plain(head, false);
  if (!text) return null;
  return { text, language: language ?? languageOf(text), truncated: cutAtRule, chunks: chunksOf(text) };
}

/**
 * One part of an answer that is still streaming (web/src/voice/stream-reader.ts picks
 * the sentences): cleaned like a reply. Null when nothing in it can be said.
 */
export function prepareSpokenPiece(raw: string): SpokenText | null {
  const text = plain(spokenPart(raw).head);
  if (!text) return null;
  return { text, language: languageOf(text), truncated: false, chunks: chunksOf(text) };
}

/** Fenced code, closed or running to the end: what `plain` leaves out. */
const FENCED = /```[\s\S]*?(```|$)|~~~[\s\S]*?(~~~|$)/g;
/**
 * One name between angle brackets, not glued to a name before it; the second group is what
 * stands right after it when that would glue onto the name: a letter, a digit, or the `<` of
 * the next name ("<Ctrl><C>").
 */
const PLACEHOLDER = /(?<!\w)<([A-Za-z][\w-]*)>(?=([\p{L}\p{N}<])?)/gu;

/**
 * The text before the first line that holds only `---`, when there is any; front matter at the
 * very top is left out of it, unless nothing below it can be said.
 */
export function spokenPart(raw: string): { head: string; cutAtRule: boolean } {
  // Front matter is not the answer, and the line that closes it is no cut. With nothing that
  // can be said below it (an answer written as `key: value` between two dividers, or a table
  // under a title), it is all there is to say: the reply is read as if it opened with a divider.
  const below = raw.slice(frontMatterEnd(raw, true));
  const text = below.length < raw.length && !plain(below) ? raw : below;
  const lines = text.split('\n');
  // A `---` inside fenced code is code (a YAML document), not the rule: the rule is looked
  // for with the code blanked, line for line.
  const shown = text.replace(FENCED, (code) => code.replace(/[^\n]/g, '`')).split('\n');
  // The first rule with something to say above it. A reply that OPENS with a rule (a divider),
  // or whose part above one holds nothing that can be said (only a table, a picture, a page,
  // a card line), has its words below: that rule is no cut, and the reply is never left
  // silent. The web's stream reader keeps the same rule as the text arrives.
  for (let rule = 0; rule < lines.length; rule++) {
    if (shown[rule]!.trim() !== '---') continue;
    const head = lines.slice(0, rule).join('\n');
    if (!plain(head)) continue;
    return { head, cutAtRule: lines.slice(rule + 1).join('\n').trim() !== '' };
  }
  return { head: text, cutAtRule: false };
}

/**
 * Plain sentences, one per source line, each ending in punctuation so the voice
 * pauses between list items instead of running them together.
 */
export function plain(text: string, widgets = true): string {
  let s = text;
  // Blocks that have no spoken form at all.
  s = s.replace(FENCED, '\n');
  // Tags, drawings, styles and widgets: the one rule the web's stream reader uses too.
  s = withoutMarkup(s, widgets);
  s = s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  // A word someone wrote between angle brackets is said as the word: "git push origin
  // <branch>" is heard as "git push origin branch", a tag named in backticks as its name.
  // What is glued to a name before it stays as written (a type: "Option<String>").
  s = s.replace(PLACEHOLDER, (_all, name: string, next?: string) => (next ? `${name} ` : name));
  // Links keep their words; images and bare URLs go.
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  s = s.replace(/https?:\/\/\S+/g, '');
  // Inline code keeps its text; the backticks are not words.
  s = s.replace(/`([^`\n]+)`/g, '$1').replace(/`/g, '');

  const out: string[] = [];
  for (const rawLine of s.split('\n')) {
    let line = rawLine.trim();
    if (!line) continue;
    // Table rows and their separators have no spoken form.
    if (line.startsWith('|')) continue;
    if (/^[-=*_\s]{3,}$/.test(line)) continue;
    line = line.replace(/^#{1,6}\s+/, '');
    line = line.replace(/^>\s?/, '');
    line = line.replace(/^([-*+]|\d+[.)])\s+/, '');
    line = line.replace(/^\[[ xX]\]\s+/, '');
    line = line.replace(/\*\*/g, '').replace(/__/g, '').replace(/~~/g, '');
    line = line.replace(/(?<![\w*])\*(\S[^*\n]*?)\*(?![\w*])/g, '$1');
    line = line.replace(/(?<![\w_])_(\S[^_\n]*?)_(?![\w_])/g, '$1');
    line = shortenPaths(line);
    line = line.replace(/\s{2,}/g, ' ').trim();
    if (!line) continue;
    out.push(endSentence(line));
  }
  return out.join(' ');
}

/**
 * `/Users/me/repo/src/Foo.swift` and `src/Foo.swift` are read as `Foo.swift`.
 * Only path-shaped tokens: one that starts at a root (`/`, `~`, `./`) or whose
 * last part has an extension. "and/or" stays as it is.
 */
export function shortenPaths(line: string): string {
  return line.replace(/(?<![\w/])((?:~|\.{1,2})?\/?(?:[\w.@+-]+\/)+[\w.@+-]+)/g, (token) => {
    const rooted = token.startsWith('/') || token.startsWith('~') || token.startsWith('./') || token.startsWith('../');
    const last = token.split('/').filter(Boolean).pop();
    if (!last) return token;
    return rooted || last.includes('.') ? last : token;
  });
}

const FULL_STOP = '\u3002';
// The ideographic full stop, then the full-width exclamation, question and semicolon.
const CJK_SENTENCE_ENDS = new Set(['\u3002', '\uFF01', '\uFF1F', '\uFF1B']);
// Plus the full-width colon and comma.
const SENTENCE_ENDS = new Set([...CJK_SENTENCE_ENDS, '.', '!', '?', ';', '\uFF1A', ':', '\uFF0C', ',']);
// The full-width comma, the ideographic comma and the full-width colon.
const CLAUSE_ENDS = new Set(['\uFF0C', ',', '\u3001', '\uFF1A', ':']);

function endSentence(line: string): string {
  const last = line[line.length - 1];
  if (last && SENTENCE_ENDS.has(last)) return line;
  return line + (containsCJK(line) ? FULL_STOP : '.');
}

/**
 * The voice's language. Chinese wins whenever the reply is substantially
 * Chinese, even with English words mixed in (a Chinese voice reads "PR" and
 * "Swift" fine; an English voice cannot read Chinese at all).
 */
export function languageOf(text: string): string {
  let cjk = 0, kana = 0, letters = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x3040 && c <= 0x30ff) kana++;
    else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) cjk++;
    else if (/\p{L}/u.test(ch)) letters++;
  }
  if (kana > 0 && kana * 5 >= cjk) return 'ja-JP';
  const total = cjk + letters;
  if (cjk >= 2 && total > 0 && cjk / total >= 0.15) return 'zh-CN';
  return 'en-US';
}

/** Seconds a voice takes, roughly: about 4 Chinese characters or 2.5 English words a second. */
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

/** Split after each sentence end, keeping the terminator with its sentence. */
export function sentences(text: string): string[] {
  const ends = new Set([...CJK_SENTENCE_ENDS, '.', '!', '?', ';']);
  const out: string[] = [];
  let current = '';
  for (const ch of text) {
    current += ch;
    if (ends.has(ch)) {
      out.push(current);
      current = '';
    }
  }
  if (current) out.push(current);
  return mergeDecimals(out);
}

/** Put back together a split made inside a number or a dotted name ("v2." + "5 is out"). */
function mergeDecimals(parts: string[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.endsWith('.') && /\w$/.test(prev.slice(0, -1)) && /^\w/.test(p)) {
      out[out.length - 1] = prev + p;
    } else {
      out.push(p);
    }
  }
  return out;
}

/**
 * Speakable pieces: one sentence each, a very long sentence cut at a clause
 * (comma) so the first piece is short and the voice starts soon. Short sentences
 * after the first are joined, so a reply is a few requests, not one per clause.
 */
export function chunksOf(text: string): string[] {
  const pieces: string[] = [];
  for (const raw of sentences(text)) {
    const s = raw.trim();
    if (!s) continue;
    if (s.length <= CHUNK_CHARS && estimatedSeconds(s) <= CHUNK_SECONDS) { pieces.push(s); continue; }
    let current = '';
    for (const ch of s) {
      current += ch;
      // At a comma; one that never comes is not waited for, or the piece grows past what a voice engine takes.
      if ((CLAUSE_ENDS.has(ch) && estimatedSeconds(current) >= CHUNK_SECONDS / 2)
        || ((ch === ' ' || containsCJK(ch)) && estimatedSeconds(current) >= CHUNK_SECONDS * 2)
        || current.length >= CHUNK_CHARS) {
        pieces.push(current.trim());
        current = '';
      }
    }
    if (current.trim()) pieces.push(current.trim());
  }
  // The first piece stays alone (it decides when the voice starts); later ones join up to the limit.
  const out: string[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (out.length >= 2 && last !== undefined && last.length + p.length < CHUNK_CHARS && estimatedSeconds(last + p) <= CHUNK_SECONDS * 2) {
      out[out.length - 1] = joinPieces(last, p);
    } else {
      out.push(p);
    }
  }
  return out;
}

function joinPieces(a: string, b: string): string {
  return containsCJK(a) ? a + b : `${a} ${b}`;
}

function containsCJK(s: string): boolean {
  return /[\u4e00-\u9fff]/.test(s);
}
