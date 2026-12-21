/**
 * The calls that make a request's readable version (experiment threads_request_readable; the rules:
 * thread-readable.ts). Started after a write filed new words of his on a request (threads-store.ts
 * mutateThreads, beside the leaders' notice), never in the write: it waits READABLE_SETTLE_MS for his
 * next line (lines he sends in a row are one request), then reads the request's words, asks the small
 * model for a title and summary, checks it (numbers kept, a second read says FAITHFUL), and stores it
 * only if the request's words are still the ones it read. Any failure stores nothing: his words show
 * as typed. At most READABLE_DAILY_MAX a day; nothing on a test run or with background AI off
 * (callFastModel throws). A restart drops what waited: his next line on it starts it again.
 */
import { log } from '../../logging/index.js';
import { checkPassed, checkPrompt, isHisMessage, numbersKept, parseRewrite, readableLanguage, requestWords, rewritePrompt, wantsReadable, wordsMark, WRITTEN_LANGUAGE, type ReadableVersion } from './thread-readable.js';
import { requestKey } from './thread-requests.js';
import { threadsReadableNow } from './thread-readable-switch.js';
import { inFlightSettled, trackInFlight } from '../../utils/in-flight.js';


/** His next line on the same request within this time joins it before the version is made. */
export const READABLE_SETTLE_MS = 20_000;
export const READABLE_DAILY_MAX = 200;
const CALL_MS = 25_000;
// Room for the small model's own thinking, which stays on (fast-model-call.ts): a check given 400
// tokens answered nothing on half of a trial's samples (2026-12-09), its thinking took them all.
const REWRITE_TOKENS = 2_000;
const CHECK_TOKENS = 1_200;

let settleMs = READABLE_SETTLE_MS;
// By node and request only (a request keeps its number when a Branch out moves it), never by thread:
// his next line in the sub-thread resets the same wait, and one version is made, not two.
const waiting = new Map<string, { timer: ReturnType<typeof setTimeout>; fire: () => void }>();
/** Makes started by a timer and not finished yet (the test seam waits for them). */
const running = new Set<Promise<void>>();
let day = '';
let made = 0;

/** His words older than this when filed (a recovery pass, a late filing) start nothing: no news to read again. */
export const READABLE_LATE_MS = 60 * 60_000;
/** The ids of his posts on a node's own Threads (via `import`), which only the write knew were his. */
const posted = new Set<string>();
const POSTED_MAX = 2_000;

/** A request with new words of his: its version is made once he stops typing on it. */
export function noteNewWords(node: string, threadId: string, req: number, reqNode: string | undefined, words: { messageId: string; at: string }): void {
  if (!threadsReadableNow()) return;
  if (Date.now() - Date.parse(words.at) > READABLE_LATE_MS) return;
  posted.add(words.messageId);
  if (posted.size > POSTED_MAX) posted.delete(posted.values().next().value!);
  const key = `${node}\u0001${requestKey(req, reqNode)}`;
  const was = waiting.get(key);
  if (was) clearTimeout(was.timer);
  const fire = (): void => {
    waiting.delete(key);
    // The thread of his newest line on it: a hint (requestWords follows the request wherever it is now).
    const run: Promise<void> = makeReadable(node, threadId, req, reqNode)
      .then((r) => {
        if (typeof r !== 'string') return;
        // His every short line reads as typed: that is no news for the log.
        if (r === 'reads as typed' || r === 'already made') log.task.debug('readable version not made', { node, threadId, req, why: r });
        else log.task.info('readable version not made', { node, threadId, req, why: r });
      })
      .catch((err) => log.task.warn('readable version not made', { node, threadId, req, error: err instanceof Error ? err.message : String(err) }));
    trackInFlight(running, run);
  };
  const timer = setTimeout(fire, settleMs);
  timer.unref?.();
  waiting.set(key, { timer, fire });
}

/**
 * Make and store one request's readable version. Returns what was stored, or why not. A code or a
 * password in his words never reaches the model nor the version (credential-text.ts): the model reads
 * them masked, and what it writes is masked again. Anything that stops a new version takes off one
 * made from his earlier words, so no version stands for words it never read.
 */
export async function makeReadable(node: string, threadId: string, req: number, reqNode?: string): Promise<ReadableVersion | string> {
  if (!threadsReadableNow()) return 'switched off';
  const store = await import('./threads-store.js');
  const file = await store.readThreads(node);
  const words = requestWords(file, threadId, req, reqNode);
  if (!words) return 'no request';
  const mark = wordsMark(words.text);
  const head = words.messages.find((m) => m.id === words.head) as { readable?: ReadableVersion } | undefined;
  if (head?.readable?.of === mark) return 'already made';
  let why: ReadableVersion | string;
  try {
    why = await reasonNone(words, node);
  } catch (err) {
    // A failed call (a timeout, background AI off) makes none either: the old version goes too.
    if (head?.readable) await store.setRequestReadable(node, threadId, req, reqNode, null);
    throw err;
  }
  if (typeof why === 'string') {
    if (head?.readable) await store.setRequestReadable(node, threadId, req, reqNode, null);
    return why;
  }
  const kept = await store.setRequestReadable(node, threadId, req, reqNode, why);
  log.task.info('readable version of a request', { node, threadId, req, stored: kept });
  return kept ? why : 'his words changed meanwhile';
}

/** The version of `words`, or why there is none. */
async function reasonNone(words: { text: string; messages: import('./threads-model.js').ThreadMessage[] }, node: string): Promise<ReadableVersion | string> {
  // An agent's post joined to his request is never rewritten in his voice (review of 1c, finding 2).
  if (!words.messages.every((m) => isHisMessage(m, posted))) return 'holds words not his';
  const { withoutCredentials, onlyCredentials } = await import('../credential-text.js');
  const text = withoutCredentials(words.text);
  if (onlyCredentials(words.text)) return 'only a credential';
  const { getConfig } = await import('../config-manager.js');
  const { replyLanguageText } = await import('../sessions/output-mode.js');
  const rule = replyLanguageText(await getConfig());
  if (!wantsReadable(text, rule)) return 'reads as typed';
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; made = 0; }
  // Counted when asked, whatever comes back (a refusal or a SKIP spends its calls too).
  if (made >= READABLE_DAILY_MAX) return 'daily cap';
  made++;
  const { callFastModel } = await import('../fast-model-call.js');
  const ask = rewritePrompt(text, readableLanguage(rule));
  const draft = parseRewrite((await callFastModel({ ...ask, source: 'thread-readable', taskId: node, directMs: CALL_MS, maxTokens: REWRITE_TOKENS })).text);
  if (!draft) return 'skipped by the model';
  const title = withoutCredentials(draft.title);
  const summary = withoutCredentials(draft.summary);
  if (!numbersKept(text, `${title} ${summary}`)) return 'a number was lost or added';
  const check = checkPrompt(text, title, summary);
  if (!checkPassed((await callFastModel({ ...check, source: 'thread-readable', taskId: node, directMs: CALL_MS, maxTokens: CHECK_TOKENS })).text)) return 'not faithful';
  return { title, summary, lang: readableLanguage(rule) === WRITTEN_LANGUAGE ? 'his own' : readableLanguage(rule), at: new Date().toISOString(), of: wordsMark(words.text) };
}

/** Test seam: forget the waiting timers and the day's count; `settle` shortens the wait for his next line. */
export function _resetReadableForTesting(settle = READABLE_SETTLE_MS): void {
  settleMs = settle;
  posted.clear();
  for (const w of waiting.values()) clearTimeout(w.timer);
  waiting.clear();
  day = '';
  made = 0;
}

/**
 * Test seam: ends every wait for his next line now and resolves once every make started so far has
 * finished, so a test waits on the work, not on a clock (call it after the last line is filed). The
 * lines filed reach their wait after the write (threads-store.ts readableNotices): those first.
 */
export async function _readableSettledForTesting(): Promise<void> {
  await (await import('./threads-store.js'))._readableNoticesSettledForTesting();
  for (const w of [...waiting.values()]) { clearTimeout(w.timer); w.fire(); }
  await inFlightSettled(running);
}
