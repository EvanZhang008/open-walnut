/**
 * A question for the user written where the user never reads it (2026-11-11: a session buried a real
 * "You: decide" in a reply to another task, so neither its lead nor the user saw it).
 *
 * userQuestionIn finds the line of a task's message that asks someone to decide ("you decide", "your
 * call", "do you want me to", and the same in Chinese). The send is never refused: the sender gets a
 * line back telling it to make that its own ask (session-send-core.ts decisionAskedIn).
 *
 * Quoted lines ("> ...") and code fences are never read: they hold someone else's words or output.
 * Guard test: tests/core/decision-question.test.ts.
 */

/**
 * Words just before a phrase that make it negated or past. A negation may stand one word off ("no
 * longer waiting for your answer"); a past or finished word must be right before it ("after waiting").
 */
const NEGATED_BEFORE_RE = /(?:\b(?:no longer|nothing|no|not|none|never|0|zero|without|no more)\s+(?:\S+\s+)?|\b(?:was|were|had been|after|stopped|ended|finished|done)\s+)$/i;

/** Phrases that ask someone to decide or say yes (English, then Chinese as escapes). */
const QUESTION_RES: readonly RegExp[] = [
  /\byou decide\b/i,
  /\byou\s*[:,]\s*(?:decide|choose|pick|confirm|approve)\b/i,
  /\byou(?:'ll| will)? need to decide\b/i,
  // Not one already made: "per your call", "applied your decision".
  /(?<!\b(?:per|following|followed|applied|as|with|made|took|on|by|after|did)\s+)\byour (?:call|decision|pick|choice)\b/i,
  /\bup to you\b/i,
  /\b(?:do|would) you (?:want|like) me to\b/i,
  /^\s*shall i\b/i,
  /\bfor (?:the user|you) to (?:decide|choose|pick|confirm|approve)\b/i,
  /\b(?:needs?|waiting for|awaiting|wants?) (?:your|the user's) (?:decision|answer|approval|go-ahead|ok|okay|input|call|pick|choice|confirmation)\b/i,
  // "you (come) decide", "up to you to decide", "please (you) decide"
  /\u4f60\u6765?\u51b3\u5b9a|\u7531\u4f60(?:\u6765)?(?:\u51b3\u5b9a|\u5b9a)|\u8bf7\u4f60?\u51b3\u5b9a/u,
  // "want it or not" (yao bu yao)
  /\u8981\u4e0d\u8981/u,
  // "do you need me to", "do you want me to"
  /\u662f\u5426\u9700\u8981\u6211|\u4f60\u60f3\u8981?\u6211|\u4f60\u8981\u6211/u,
  // "needs you to decide / confirm / sign off", "waits for you to decide / confirm"
  /(?:\u9700\u8981|\u7b49)\u4f60(?:\u6765)?(?:\u51b3\u5b9a|\u786e\u8ba4|\u62cd\u677f)/u,
];

const LINE_MAX = 200;

/** Cut to `max` characters, never inside a surrogate pair. */
function cut(t: string, max = LINE_MAX): string {
  const chars = Array.from(t);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : t;
}

const clean = (t: string) => t.replace(/\s+/g, ' ').trim();

/** The lines of a text that are its own words: no code fence, no quoted line. */
function ownLines(text: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const raw of text.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    if (fenced || /^\s*>/.test(raw)) continue;
    out.push(raw);
  }
  return out;
}

/** Split prose into sentences (on ". ", "? ", "! ", "; " and their full-width forms). */
function sentences(line: string): string[] {
  return line.split(/(?<=[.?!;])\s+|(?<=[\u3002\uff1f\uff01\uff1b])/u).map(clean).filter(Boolean);
}

/** Text in quotes or backticks is someone else's words, a UI label or code, never the writer's own. */
const QUOTED_RE = /`[^`]*`|"[^"\n]*"|\u201c[^\u201d\n]*\u201d|\u300c[^\u300d\n]*\u300d/gu;

/** Whether a line asks someone to decide, somewhere not negated by the words just before it (pure). */
export function asksToDecide(raw: string): boolean {
  const text = raw.replace(QUOTED_RE, ' ');
  for (const re of QUESTION_RES) {
    const g = new RegExp(re.source, `${re.flags}g`);
    for (let m = g.exec(text); m; m = g.exec(text)) {
      if (!NEGATED_BEFORE_RE.test(text.slice(Math.max(0, m.index - 30), m.index))) return true;
      if (m[0].length === 0) g.lastIndex++;
    }
  }
  return false;
}

/**
 * The first line of a message that asks someone to decide, cut to one line; undefined when none
 * does. Reads the sender's own words only (quoted lines and code fences are skipped).
 */
export function userQuestionIn(...texts: Array<string | readonly string[] | null | undefined>): string | undefined {
  for (const t of texts) {
    const all = Array.isArray(t) ? t.join('\n') : typeof t === 'string' ? t : '';
    for (const line of ownLines(all)) {
      for (const s of sentences(line)) if (asksToDecide(s)) return cut(clean(s.replace(/^\s*(?:[-*+]|\d+[.)])\s*/, '')));
    }
  }
  return undefined;
}
