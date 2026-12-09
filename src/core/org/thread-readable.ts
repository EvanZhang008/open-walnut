/**
 * A readable version of a request of his (experiment threads_request_readable; design note 27,
 * 2026-12-08, the user: "for a given quesiton I think AI can also provide a alternative write up
 * version make ti more readable ... can it follow my lanaguage preference, ideally has some title and
 * summayr"). His words stay as typed and every agent reads them as typed; beside them a title (one
 * line) and a summary (one to three sentences) in his reply language, for display only.
 *
 * Made only when it helps: words long enough to need it, or in another script than his reply
 * language. Faithful or nothing: it keeps every negation, number, condition and strength of a wish
 * in his words and adds nothing (the design review, 2026-12-08: a draft turned "only if it is not too
 * hard" into "you can do it"). Two guards: every number of his words must be in it (mechanical), and
 * a second read of the model compares it with his words; either failing stores nothing.
 * Pure: the prompts, the gate, the parse and the checks. The calls are thread-readable-write.ts.
 */
import { expectedScript, ruleLanguage, readsOffScript } from '../../lib/reply-language.js';
import type { ThreadMessage, ThreadsFile } from './threads-model.js';
import { requestKey, type RequestFields } from './thread-requests.js';

/** Words this long are rewritten whatever their script; shorter ones only when in another script. */
export const READABLE_MIN_CHARS = 160;
/** Shorter words in another script get one only from this length: "ok" or "thanks" read as typed. */
export const READABLE_OFF_SCRIPT_MIN_CHARS = 20;
/** His words longer than this are cut before the model reads them (the summary says the gist). */
export const READABLE_INPUT_MAX = 6_000;
export const READABLE_TITLE_MAX = 90;
export const READABLE_SUMMARY_MAX = 600;

/** The readable version kept on a request's head (RequestFields.readable). */
export interface ReadableVersion {
  title: string;
  summary: string;
  /** The language it is written in, as the setting names it ("Chinese"), else "his own". */
  lang: string;
  at: string;
  /** A mark of the words it was made from (thread-requests.ts answerMark's hash): new words of the request make it again. */
  of: string;
}

/** A hash of his words, so the version is made again once the request's words change. */
export function wordsMark(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length}#${h.toString(36)}`;
}

/** Whether a readable version would help: long words, or words in another script than his reply language. */
export function wantsReadable(text: string, replyRule: string | null): boolean {
  const t = text.trim();
  if (!t) return false;
  const chars = Array.from(t).length;
  if (chars >= READABLE_MIN_CHARS) return true;
  if (chars < READABLE_OFF_SCRIPT_MIN_CHARS) return false;
  const script = replyRule ? expectedScript(replyRule) : null;
  return !!script && !!readsOffScript(t, script);
}

/** The language the version is written in: his reply language, else the one he wrote in. */
/** The prompt's words when no reply language names one: the version keeps his own language. */
export const WRITTEN_LANGUAGE = 'the language the words are written in';

export function readableLanguage(replyRule: string | null): string {
  const code = replyRule ? ruleLanguage(replyRule) : null;
  if (!code) return WRITTEN_LANGUAGE;
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code; } catch { return code; }
}

export function rewritePrompt(text: string, lang: string): { system: string; input: string } {
  const words = Array.from(text).slice(0, READABLE_INPUT_MAX).join('');
  return {
    system: [
      'You rewrite a message a person typed fast (typos, voice dictation, run-on lines) so it reads clearly.',
      `Write in ${lang}.`,
      'Write it in his own voice, as he would have written it clearly ("I", "you" for the one he writes to), never about him ("he asks", "the user wants").',
      'Keep EVERY negation, number, condition and the strength of every wish exactly: "only if", "ideally", "maybe", "no X", "under 200" stay as strong or as weak as he wrote them.',
      'Add nothing he did not say: no steps, no reasons, no conclusions, no answer to his question. Never turn a question into a statement, a wish into a demand, or a doubt into a decision.',
      `If the message is already short, clear and written in ${lang}, answer exactly SKIP.`,
      'Keep every number as digits, as he wrote it.',
      'Otherwise answer exactly two lines:',
      'TITLE: <one line naming what he asks or says, at most 12 words>',
      'SUMMARY: <one to three sentences with everything he asks or says>',
    ].join('\n'),
    input: `The message:\n<<<\n${words}\n>>>`,
  };
}

export function checkPrompt(text: string, title: string, summary: string): { system: string; input: string } {
  return {
    system: [
      'You compare a rewrite with the original message it was made from.',
      'Answer FAITHFUL when the rewrite keeps every negation, number, condition and strength of a wish of the original and adds nothing the original does not say.',
      'Answer CHANGED when any of these was lost, weakened, strengthened or added, or the rewrite answers or decides something the original only asks. Unsure: CHANGED.',
      'Answer with the one word only.',
    ].join('\n'),
    input: `The original:\n<<<\n${Array.from(text).slice(0, READABLE_INPUT_MAX).join('')}\n>>>\n\nThe rewrite:\n<<<\nTITLE: ${title}\nSUMMARY: ${summary}\n>>>`,
  };
}

/** The model's rewrite read back, or null (SKIP, or not the two lines asked for). */
export function parseRewrite(answer: string): { title: string; summary: string } | null {
  const a = answer.trim();
  if (!a || /^skip\b/i.test(a)) return null;
  const title = /^\s*TITLE:\s*(.+)$/im.exec(a)?.[1]?.trim();
  const summary = /^\s*SUMMARY:\s*([\s\S]+)$/im.exec(a)?.[1]?.trim();
  if (!title || !summary) return null;
  const t = Array.from(title.replace(/\s+/g, ' '));
  const s = Array.from(summary.replace(/\s+/g, ' '));
  if (t.length > READABLE_TITLE_MAX * 2 || s.length > READABLE_SUMMARY_MAX * 2) return null;
  return { title: t.slice(0, READABLE_TITLE_MAX).join(''), summary: s.slice(0, READABLE_SUMMARY_MAX).join('') };
}

/**
 * The numbers of his words and of the rewrite are the same (digit groups, leading zeros folded, read
 * both ways: none lost, none added). "9:30" and "9点30" hold the same groups. A number written out
 * in words ("twelve", a CJK numeral) is the model check's. False refusals are safe: nothing is stored.
 */
export function numbersKept(text: string, rewrite: string): boolean {
  const nums = (s: string) => new Set((s.match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, '')));
  const a = nums(text);
  const b = nums(rewrite);
  return a.size === b.size && [...a].every((n) => b.has(n));
}

/** The check's word read back: true only for a plain FAITHFUL. */
export function checkPassed(answer: string): boolean {
  return /^\s*faithful\s*\.?\s*$/i.test(answer);
}

/**
 * The words of one request (every message carrying its number, in order), its head's id, its messages
 * and the thread holding it now: `threadId`, or the live thread it moved to since (a Branch out, a split
 * or a merge: numbers are unique per node and travel with the messages), so a version started before
 * the move is still made. Null when no live thread holds it.
 */
export function requestWords(file: ThreadsFile, threadId: string, req: number, reqNode?: string): { text: string; head: string; messages: ThreadMessage[]; threadId: string } | null {
  const key = requestKey(req, reqNode);
  const of = (t: ThreadsFile['threads'][number]) => t.messages.filter((m) => { const f = m as RequestFields; return f.req !== undefined && requestKey(f.req, f.reqNode) === key; });
  const named = file.threads.find((x) => x.id === threadId);
  let t = named && of(named).length ? named : undefined;
  // A closed record of a merge or a move to another node is no home: the words live where it points.
  t ??= file.threads.find((x) => x.id !== threadId && !(x.closed && (x.movedTo || x.mergedInto)) && of(x).length > 0);
  if (!t) return null;
  const msgs = of(t);
  const head = msgs.find((m) => (m as RequestFields).replies !== undefined || (m as RequestFields).round !== undefined) ?? msgs[0]!;
  return { text: msgs.map((m) => m.text).join('\n\n'), head: head.id, messages: msgs, threadId: t.id };
}

/** The vias that are always his own words; a post on a node's Threads (`import`) is his only when the write said so. */
const HIS_VIAS = new Set(['chat', 'follow-up', 'letter']);

/** A message of a request is his: by its via, or posted by him (`posted`, the ids the write heard as his). */
export function isHisMessage(m: ThreadMessage, posted: ReadonlySet<string>): boolean {
  if (m.delivery?.by && m.delivery.by !== 'human') return false;
  return HIS_VIAS.has(m.via) || posted.has(m.id);
}
