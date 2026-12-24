/**
 * The check of what older threads are read as (thread-one-record.ts), by a reader of its own: it takes a
 * thread as it was stored and as it is read, as plain records, and shares NO code with that reading,
 * so a wrong rule there is not repeated here (tests/core/org/thread-one-record-check.test.ts breaks the
 * outcome in every way we know, and each must be told). Two things:
 *
 * - `faults`: what must not be. A field the reading has no business with that changed; a message of
 *   his, a question, a choice, a mark of his or an id that is gone; a decision that no longer waits;
 *   and a paragraph that was left out though it stands nowhere word for word, white space alone aside;
 * - `left`: each text that is no message of its own after, by what became of it. No program may leave
 *   out words unless the very same words stay on the same thread.
 *
 * Fixed words and numbers alone, NEVER a word of a thread. Pure.
 */
import { hisOwnAct, isTold } from './thread-requests.js';
import type { ThreadsFile } from './threads-model.js';

type Raw = Record<string, unknown>;
interface Reply extends Raw { name?: string; id?: string; at: string; filedAt?: string; kind?: string; told?: true; text: string; from?: string; ask?: string; options?: unknown[]; choices?: Array<{ label?: string; detail?: string }>; askId?: string; handedTo?: string[]; acted?: { at: string; how: string; word?: unknown } }
export interface Checked { faults: Record<string, number>; left: Record<string, number>; /** The shape of what a fault is of, in fixed words and sizes. */ why: Record<string, number> }

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const sorted = (x: unknown): unknown => (Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)])) : x);
/** What `f` makes of a text, kept while one thread is checked (a long one is compared pair by pair). */
const kept: Array<Map<string, unknown>> = [];
const once = <T>(f: (s: string) => T): ((s: string) => T) => { const had = new Map<string, unknown>(); kept.push(had); return (s) => { const x = had.get(s) as T | undefined; if (x !== undefined) return x; const y = f(s); had.set(s, y); return y; }; };
const line = once((s) => s.split(/\s+/).filter(Boolean).join(' '));
const paragraphs = once((s) => s.split(/\n\s*\n/).map((p) => line(p)).filter(Boolean));
const apart = once((s) => new Set(paragraphs(s)));
/** The head of an earlier note as the store writes it: after an empty line, which holds a space for a note kept in a note. The same words inside a sentence are the node's own. */
const LABEL = /\n[^\S\n]*\n\*\*(?:Earlier on this card:|\u8fd9\u5f20\u5361\u4e4b\u524d\uff1a)\*\*(?:\s+|$)/g;
const CUT = '\u2026';

/** Where each line of a text starts once all of it stands on one line, and where it would start after its bullet. */
const lineStarts = once((s) => { const at = new Set<number>(); let n = 0; for (const l of s.split('\n').map(line).filter(Boolean)) { at.add(n); const b = /^(?:[-*+]|\d+[.)])\s/.exec(l); if (b) at.add(n + b[0].length); n += l.length + 1; } return at; });
/** `part` stands in `text` as whole sentences or whole lines, one after another, line breaks aside. */
const within = (text: string, part: string): boolean => {
  const [t, p, starts] = [line(text), line(part), lineStarts(text)];
  const over = (s: string) => /[.!?\u2026\u3002\uFF01\uFF1F]["')\]*_]*$/.test(s);
  for (let i = p ? t.indexOf(p) : -1; i >= 0; i = t.indexOf(p, i + 1)) if ((starts.has(i) || (t[i - 1] === ' ' && over(t.slice(0, i - 1)))) && (i + p.length === t.length || (t[i + p.length] === ' ' && (over(p) || starts.has(i + p.length + 1))))) return true;
  return false;
};
/** `text` holds every paragraph of `part`, each whole: never a part of a sentence. */
const stands = (text: string, part: string): boolean => { const held = apart(text); return line(text) === line(part) || paragraphs(part).every((p) => held.has(p) || within(text, p)); };
/** `part` is `text` cut short: it ends with the store's cut mark, and `text` starts with all before it; `from`: read from a place in `text`. */
const cutOf = (text: string, part: string, from = 0): boolean => {
  const p = line(part);
  const head = p.endsWith(CUT) ? p.slice(0, -1).trimEnd() : '';
  return head.length >= 40 && line(text).startsWith(head, from);
};
/** Cut short from the start of one of `text`'s paragraphs on. */
const cutIn = (text: string, part: string): boolean => { let at = 0; return paragraphs(text).some((p) => { const from = at; at += p.length + 1; return cutOf(text, part, from); }); };

const SIZES = [40, 200, 400, 1000, 2000, 8000, 16_000];
const size = (w: string): string => { const i = SIZES.findIndex((n) => w.length <= n); return i < 0 ? 'over 16000' : `to ${SIZES[i]}`; };
const told = (r: Reply): string => `${r.kind} from ${r.from}${r.acted ? ` (${r.acted.how})` : ''}`;
/** A text's size and marks, and the one of `others` nearest to it: fixed words alone. */
function beside(text: string, others: ReadonlyArray<readonly [string, string]>): string {
  const w = line(text), start = w.slice(0, 40);
  const how = (o: string) => (o === w ? 'the same words' : o.startsWith(start) ? (o.includes(w) ? 'starts with it' : w.includes(o) ? 'its start' : 'starts the same') : o.includes(w) ? 'holds it' : w.includes(o) ? 'a part of it' : o.includes(start) ? 'holds its start' : '');
  const ranks = ['the same words', 'starts with it', 'holds it', 'its start', 'a part of it', 'starts the same', 'holds its start'];
  const near = others.filter(([, o]) => o.trim()).map(([from, o]) => ({ from, o, how: how(line(o)) })).filter((x) => x.how).sort((x, y) => ranks.indexOf(x.how) - ranks.indexOf(y.how))[0];
  return `${size(w)}${w.endsWith(CUT) ? ', cut short' : ''}${/\*\*(?:Earlier on this card|\u8fd9\u5f20\u5361\u4e4b\u524d)/.test(text) ? ', a note\'s head in it' : ''}; ${near ? `${near.from} ${near.how}, ${size(line(near.o))}${line(near.o).endsWith(CUT) ? ', cut short' : ''}` : 'nothing like it'}`;
}

const heads = (t: Raw): Raw[] => [(t.opener ?? {}) as Raw, ...((t.messages ?? []) as Raw[])];
const repliesOf = (h: Raw): Reply[] => (Array.isArray(h.replies) ? (h.replies as Reply[]).filter((r) => r && typeof r === 'object' && typeof r.text === 'string') : []);
const choicesOf = (r: Pick<Reply, 'choices' | 'options'>): string[] => [...(r.choices ?? []).flatMap((c) => [c.label ?? '', c.detail ?? '']), ...(r.options ?? []).flatMap((o) => (typeof o === 'string' ? [o] : []))].map(line).filter(Boolean);
/** His act on a question that ends it. */
const ended = (r: Reply): boolean => ['choice', 'close', 'legacy', 'settled'].includes(r.acted?.how ?? '');
const HIS = (r: Reply): boolean => !!r.acted && hisOwnAct(r.acted.how) && r.acted.how !== 'settled' && r.acted.at >= r.at;

/** What the reading may put on a record that had none; what it may write anew. Every other field stays as it was. */
const NUMBERS = ['req', 'reqNode', 'round', 'n', 'id', 'answerFiled'];
const MAY: Record<'thread' | 'message' | 'opener', { add: readonly string[]; write: readonly string[] }> = {
  thread: { add: ['tno', 'opener', 'listed'], write: ['messages', 'opener', 'description', 'entriesRead', 'nextN', 'listed'] },
  message: { add: NUMBERS, write: ['replies', 'n', 'answerFiled'] },
  opener: { add: NUMBERS, write: ['replies', 'n'] },
};
function changed(kind: keyof typeof MAY, a: Raw, b: Raw): string[] {
  const { add, write } = MAY[kind];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !write.includes(k) && !(a[k] === undefined && add.includes(k)) && !same(a[k], b[k]));
}

/** One text the thread held, where, and when it was written. */
interface Text { from: 'first post' | 'answer' | 'message' | 'summary' | 'earlier note'; text: string; at: string }
function textsOf(t: Raw): Text[] {
  const out: Text[] = [];
  const say = (from: Text['from'], text: unknown, at: unknown) => {
    if (typeof text !== 'string' || !text.trim()) return;
    const [head, ...notes] = text.split(LABEL);
    if (head!.trim()) out.push({ from, text: head!, at: String(at ?? '') });
    // Whole: the store cuts a note as one text, so only its end is cut.
    for (const n of notes) if (n.trim()) out.push({ from: 'earlier note', text: n, at: String(at ?? '') });
  };
  say('first post', (t.opener as Raw | undefined)?.text, (t.opener as Raw | undefined)?.at);
  for (const m of (t.messages ?? []) as Raw[]) say('answer', (m.answer as Raw | undefined)?.text, (m.answer as Raw | undefined)?.at);
  for (const h of heads(t)) for (const r of repliesOf(h)) say('message', r.text, r.at);
  const [reply, whole] = [t.reply, t.replyWhole].map((x) => (typeof x === 'string' ? x : ''));
  // A whole kept beside a summary the thread no longer has is no word of its card.
  const [own, ...older] = reply!.split(LABEL);
  say('summary', whole && cutOf(whole, own!) ? [whole, ...older].join('\n\n**Earlier on this card:** ') : reply, t.replyAt ?? t.updatedAt);
  return out;
}

/** Whether a decision waits on him. `strict`: a question with words is asked by a message. */
const standing = (t: Raw, all: readonly Reply[], strict = false): boolean => {
  if (t.closed || t.state !== 'needs') return false;
  const asks = all.filter((r) => r.kind === 'ask' && (!t.askId || !r.askId || r.askId === t.askId));
  const said = [t.ask, t.reply].some((w) => typeof w === 'string' && !!w.trim()) && heads(t).some((h) => h.id || h.req !== undefined);
  // A letter or a Board choice waits while it is live and offers him something to pick.
  const held = [t.letter, t.choice].some((x) => { const h = x as { done?: unknown; off?: unknown; options?: unknown[] } | undefined; return !!h && !h.done && !h.off && !!h.options?.length; });
  // One that names no question asks by its title.
  return held || (asks.length ? asks.some((r) => !ended(r)) : !(strict && said) && (!!((t.options as unknown[] | undefined)?.length || t.heldAsk || t.ask) || (!t.letter && !t.choice)));
};

/** What is wrong with thread `a` read as `b`, and what became of each of its texts. Pure. */
export function checkThread(a: Raw, b: Raw, drawn: readonly string[] = []): Checked {
  for (const x of kept) x.clear();
  const faults: Record<string, number> = {}, left: Record<string, number> = {}, why: Record<string, number> = {};
  const because = (k: string) => { why[k] = (why[k] ?? 0) + 1; };
  const fault = (k: string, n = 1) => { if (n > 0) faults[k] = (faults[k] ?? 0) + n; };
  const gone = (k: string) => { const key = `${k}, ${a.closed ? 'closed' : 'open'}`; left[key] = (left[key] ?? 0) + 1; };
  if (a.mergedInto || a.movedTo) { if (!same(a, b)) fault('a merged or moved thread changed'); return { faults, left, why }; }

  for (const k of changed('thread', a, b)) fault(`thread field changed: ${k}`);
  const [mine, now] = [(a.messages ?? []) as Raw[], (b.messages ?? []) as Raw[]];
  if (mine.length !== now.length) fault('his messages: not as many', Math.abs(mine.length - now.length));
  // A read time that is his choice's own is no read of another answer: only an act on that answer is.
  const chosen = new Set(a.closed ? [] : mine.flatMap((m) => (m.chose === true ? [m.at] : [])));
  mine.forEach((m, i) => { for (const k of changed('message', m, now[i] ?? {})) if (k !== 'readAt' || now[i]?.readAt || !chosen.has(m.readAt)) fault(`his message changed: ${k}`); });
  if (a.opener) for (const k of changed('opener', a.opener as Raw, (b.opener ?? {}) as Raw)) fault(`first post changed: ${k}`);
  for (const [k, v] of Object.entries((a.entriesRead ?? {}) as Raw)) if (!((b.entriesRead ?? {}) as Raw)[k] || (k !== 'opener' && !same(v, ((b.entriesRead ?? {}) as Raw)[k]))) fault('a read mark of his is gone');

  // A Reply sent from one message's box is no read of another beside it, whose words that one does not say.
  const sent = a.closed || typeof a.listed === 'string' ? [] : mine.filter((m) => typeof m.re === 'string' && !(m.reReplies as unknown[] | undefined)?.length);
  const byReply = (r: Reply, on: number, head: string): boolean => r.acted?.how === 'reply' && sent.some((m) => {
    const box = mine.findIndex((x) => x.id === m.re), ans = mine[box]?.answer as Raw | undefined;
    if (m.at !== r.acted!.at || !ans || stands(String(ans.text), head)) return false;
    const mark = (a.entriesRead as Raw | undefined)?.description;
    return r.from === 'summary' ? r.at > String(ans.at) && typeof mark === 'string' && mark < r.at : r.from === 'answer' && on > 0 && on !== box + 1 && !mine[on - 1]?.readAt;
  });
  // The node's messages, before and after.
  // The first post's copy among them goes by the first post's id.
  const [had, has] = [heads(a), heads(b)].map((hs) => hs.flatMap((h, on) => repliesOf(h).map((r) => ({ on, r: !on && !r.id && r.from === 'opener' && typeof h.id === 'string' ? { ...r, id: h.id } : r, w: r.text })))) as [Array<{ on: number; r: Reply; w: string }>, Array<{ on: number; r: Reply; w: string }>];
  const all = has.map((x) => x.r);
  const ids = new Map(has.flatMap((x) => (x.r.id ? [[x.r.id, x] as const] : [])));
  if (ids.size !== has.length) fault('messages with no id, or one id twice', has.length - ids.size);
  for (const on of new Set(has.map((x) => x.on))) { const names = has.filter((x) => x.on === on).map((x) => x.r.name); fault('two messages with one name', names.length - new Set(names).size); }
  const says = (x: { w: string }, w: string) => stands(x.w, w) || cutOf(x.w, w);
  const times = new Set(JSON.stringify(a).match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g) ?? []);
  const description = typeof b.description === 'string' ? b.description : '';
  const texts = textsOf(a);
  // An older note is one message, its paragraphs together.
  const notes = [a.reply, a.replyEarlier, a.replyWhole, ...had.map((x) => x.w), ...mine.map((m) => (m.answer as Raw | undefined)?.text)].flatMap((w) => (typeof w === 'string' ? w.split(LABEL) : []));
  const wrote = new Set([...texts.map((y) => y.text), String(a.ask ?? ''), ...notes].map((w) => w.trim()));
  for (const x of has) {
    if (!times.has(x.r.at)) fault('a message with a time nobody wrote');
    // Of a summary, what no other message says already: paragraphs of one text, each whole.
    if (x.w && !wrote.has(x.w.trim()) && ![...wrote].some((w) => paragraphs(x.w).every((p) => apart(w).has(p)))) { fault('a message with words nobody wrote'); because(`words nobody wrote: ${told(x.r)}, ${beside(x.w, texts.map((y) => [y.from, y.text]))}`); }
  }
  const here = (y: { on: number; r: Reply }) => (y.r.id ? ids.get(y.r.id) : undefined) ?? has.find((x) => x.on === y.on && x.r.name === y.r.name);
  for (const { on, r, w } of had) {
    const head = r.text.split(LABEL)[0]!;
    const hosts = has.filter((x) => says(x, head));
    const it = here({ on, r });
    if (r.id && !ids.has(r.id) && (b.opener as Raw | undefined)?.id !== r.id && (has.some((x) => x.on === on && x.r.name === r.name) || !(hosts.some((x) => x.r.id) || stands(description, w)))) fault('the id of a message is gone');
    if (!it && !hosts.length && !(r.from === 'opener' && paragraphs(w).every((p) => [description, String(a.title ?? ''), String(a.ask ?? ''), ...has.map((x) => x.w)].some((x) => stands(x, p))))) fault('a message is gone');
    if (r.ask && r.kind === 'ask' && !all.some((x) => x.ask && line(x.ask) === line(r.ask!))) fault('a question is gone');
    // The message it is now: itself, or the one that says its words since the two are one; and what else is that one now.
    const near = it ? [it] : hosts;
    if (it && line(it.w) === line(head) && paragraphs(it.w).length < paragraphs(head).length) fault('paragraphs of a message were run together');
    // A first post that only says the decision that waits is no message: he answers the decision.
    const said = !it && r.from === 'opener' && standing(a, had.map((x) => x.r)) && [a.title, a.ask].some((x) => stands(String(x ?? ''), head));
    const others = had.filter((y) => y.r !== r && !here(y) && near.some((x) => says(x, y.w)) || (!it && y.r !== r && near.some((x) => x.r.id && x.r.id === y.r.id)));
    for (const k of ['choices', 'options'] as const) if (r[k]?.length && !near.some((x) => same(x.r[k], r[k]))) fault('a choice is gone or changed');
    // Only under the message whose stored answer it is: the same moment, the same whole text, one number.
    const names = (i: number) => { const ans = mine[i - 1]?.answer as Raw | undefined; return !!ans && ans.at === r.at && line(String(ans.text).split(LABEL)[0]!) === line(head); };
    const number = (i: number) => JSON.stringify([now[i - 1]?.req, now[i - 1]?.reqNode]);
    // One of two with the same words under one request stands for both.
    if (it && it.on !== on && !(on > 0 && it.on > 0 && names(it.on) && !names(on) && number(on) === number(it.on)) && !had.some((y) => y.on === it.on && number(on) === number(it.on) && line(y.w) === line(head))) fault('a message stands under another of his');
    if (!(r.handedTo ?? []).every((id) => near.some((x) => x.r.handedTo?.includes(id)))) fault('a task a message was handed to is gone');
    // One that went to the Description with its write's reply is marked read by the old mark.
    const there = !it && r.from === 'opener' && !!(a.opener as Raw | undefined)?.at && (b.entriesRead as Raw | undefined)?.opener === (a.opener as Raw).at;
    if (!near.length && !said && !there && r.snoozed && !all.some((x) => same(x.snoozed, r.snoozed))) fault('a field of a message changed: snoozed');
    for (const k of Object.keys(r)) if (near.length && !OWN.has(k) && !near.some((x) => same(x.r[k], r[k]))) {
      // The mark that he wrote after the question was asked goes: what he wrote ended it.
      if (k === 'keptOpen') continue;
      // Put aside, and one with a decision: that is never put aside by it.
      if (k === 'snoozed' && (said || there || near.some((x) => x.r.kind === 'ask'))) continue;
      // The one it was made one with said another thing of it.
      if (!others.some((y) => y.r[k] !== undefined && near.some((x) => same(x.r[k], y.r[k])))) fault(`a field of a message changed: ${k}`);
    }
    if (r.kind === 'ask' && r.keptOpen && a.state !== 'needs' && near.some((x) => x.r.kind === 'ask' && !ended(x.r))) fault('a question his reply ended still waits');
    // A press of his stands, unless its message is unread now because fuller words stand in its place, those words or a part of them were said again after it, or the message is the decision that waits. On a question that is over it is the time that stands. (A first post that went to the Description with its write's reply is read there.)
    // One an agent made on his words (`word`) gives way to any act that stands on the message the two are now.
    const stood = !HIS(r) || near.some((x) => same(x.r.acted, r.acted) || (!!r.acted!.word && !!x.r.acted) || (HIS(x.r) && x.r.acted!.at >= r.acted!.at) || (x.r.kind === 'ask' && (!x.r.acted || (x.r.acted.how === 'legacy' && x.r.acted.at === r.acted!.at))));
    if (near.length && !stood && !said && !there && !(byReply(r, on, head) && near.some((x) => !x.r.acted)) && !(near.some((x) => !x.r.acted) && [...texts, { text: typeof a.replyEarlier === 'string' ? a.replyEarlier : '', at: '' }].some((x) => ((stands(x.text, head) || cutOf(x.text, head)) && (x.at > r.acted!.at || line(x.text) !== line(head))) || (x.at > r.acted!.at && (stands(head, x.text) || cutOf(head, x.text)))))) {
      fault('a press of his is gone');
      because(`press gone: ${told(r)}, ${a.closed ? 'closed' : 'open'}, ${it ? 'it is' : 'one with'} ${near.map((x) => `${told(x.r)}${line(x.w) === line(head) ? '' : ', other words'}`).join(' and ')}; ${beside(head, near.map((x) => [told(x.r), x.w]))}`);
    }
  }

  // His marks in the old fields: the answer he read under his message, the first post.
  const read = (ans: Raw): boolean => { const hosts = has.filter((x) => x.r.at === ans.at && says(x, String(ans.text).split(LABEL)[0]!)); return !hosts.length || hosts.some((x) => !!x.r.acted || line(x.w) !== line(String(ans.text)) || x.r.kind === 'ask' || isTold(x.r)); };
  const byChoice = (m: Raw, ans: Raw) => chosen.has(m.readAt) && !had.some((x) => !!x.r.acted && line(x.w) === line(String(ans.text).split(LABEL)[0]!));
  const readOf = (m: Raw): Raw | null => { const ans = m.answer as Raw | undefined; return ans?.text && typeof m.readAt === 'string' && m.readAt >= String(ans.filedAt ?? ans.at) && !byChoice(m, ans) ? ans : null; };
  // The very same words under another line of his, not read there, are one message he has still to read.
  const again = (m: Raw, ans: Raw) => mine.some((o) => o !== m && !readOf(o) && line(String((o.answer as Raw | undefined)?.text ?? '')) === line(String(ans.text)));
  // His card draws these words, or a paragraph of them, unread in another place: not pressed there means not read.
  const shown = (ans: Raw) => drawn.some((w) => stands(w, String(ans.text)) || paragraphs(w).some((p) => stands(String(ans.text), p)));
  // Made one with a part of it he has not read, it is that one message, not read.
  const part = (ans: Raw) => texts.some((y) => line(y.text) !== line(String(ans.text)) && (stands(String(ans.text), y.text) || cutOf(String(ans.text), y.text)));
  for (const m of mine) { const ans = readOf(m); if (ans && !again(m, ans) && !shown(ans) && !part(ans) && !read(ans)) fault('an answer he read is unread'); }

  // What waits on him.
  const was = standing(a, had.map((x) => x.r)), is = standing(b, all, true);
  // One it holds beside a question of its own that waits too: the question waits still.
  const its = (t: Raw, rs: readonly Reply[]) => rs.filter((r) => r.kind === 'ask' && (!t.askId || !r.askId || r.askId === t.askId));
  const asks = (t: Raw, rs: readonly Reply[]) => its(t, rs).some((r) => !ended(r));
  // Asked in the thread's own words and in no message yet, it is a message now.
  const asked = asks(a, had.map((x) => x.r)) || (!!line(String(a.ask ?? '')) && !its(a, had.map((x) => x.r)).length);
  if (was && (!is || (asked && !asks(b, all)))) fault('a decision no longer waits');
  if (!was && is) fault('a decision waits that did not');
  if (was && is) {
    // It is asked by a message, whole; or the thread asks with no words of the node (a letter, a Board choice).
    const asks = all.filter((r) => r.kind === 'ask' && !ended(r));
    const [question, offers] = [line(String(a.ask ?? '')), (a.options ?? []) as unknown[]];
    if (asks.length && question && !asks.some((r) => [r.ask, r.text].some((w) => line(w ?? '') === question))) fault('the decision that waits asks something else');
    if (asks.length && offers.length && !asks.some((r) => same(r.choices, offers))) fault('the decision that waits offers something else');
  }

  // Every paragraph: a message, or what became of it.
  const title = String(a.title ?? ''), described = String(a.description ?? '');
  const question = is ? [String(a.ask ?? ''), ...all.flatMap((r) => (r.kind === 'ask' && !ended(r) ? [r.ask ?? ''] : []))] : [];
  const count = new Map<string, number>();
  // His own first words, said again by the node, are two messages.
  const hisPost = (a.opener as Raw | undefined)?.by === 'human';
  for (const x of has) if (!(hisPost && x.r.from === 'opener')) count.set(line(x.w), (count.get(line(x.w)) ?? 0) + 1);
  // As many messages with one text at most as were written: an old field and the message filed from it are one writing.
  const written = (w: string) => new Set([...texts.flatMap((y) => (line(y.text) === w ? [y.from === 'first post' || y.from === 'earlier note' ? `${y.from} ${y.at}` : y.at] : [])), ...(a.state === 'needs' && (line(String(a.ask ?? '')) === w || texts.some((y) => y.from === 'summary' && line(y.text) === w)) ? ['ask'] : [])]).size;
  has.forEach((x, i) => { if (!had.some((y) => (y.r.id ? y.r.id === x.r.id : y.on === x.on && y.r.name === x.r.name)) && has.some((y, k) => k !== i && y.on === x.on && y.r.at === x.r.at && y.r.from === x.r.from && line(y.w) === line(x.w))) fault('one message twice'); });
  for (const [w, n] of count) fault('one message twice', n - Math.max(1, written(w), had.filter((y) => line(y.w) === w).length));
  // The node saying what he said first says it itself.
  for (const x of texts) {
    const w = line(x.text);
    const theirs = has.filter((y) => !(hisPost && y.r.from === 'opener') || x.from === 'first post' || x.from === 'message' || x.at === y.r.at);
    const as = theirs.filter((y) => line(y.w) === w);
    // A message of its own; or an old field of one.
    if (as.length && (count.get(w) ?? 0) > 0) { if (x.from === 'message') count.set(w, count.get(w)! - 1); continue; }
    if (as.length) { gone(`${x.from}: the same words are another message`); continue; }
    if (theirs.some((y) => stands(y.w, x.text))) { gone(`${x.from}: whole inside a longer message`); continue; }
    if (theirs.some((y) => cutOf(y.w, x.text))) { gone(`${x.from}: cut short, its whole is a message`); continue; }
    const elsewhere = (p: string) => (described && (stands(described, p) || cutIn(described, p)) ? 'said by the Description' : stands(description, p) || cutIn(description, p) ? 'moved to the Description' : stands(title, p) || cutIn(title, p) ? 'said by the title' : question.some((q) => stands(q, p) || cutIn(q, p)) ? 'said by the question' : null);
    const whole = elsewhere(x.text);
    if (whole) { gone(`${x.from}: ${whole}`); continue; }
    // The very words of another text, which is judged itself.
    if (x.from === 'earlier note' && texts.some((y) => y.from !== 'earlier note' && line(y.text) === w)) { gone(`${x.from}: the same words as another text`); continue; }
    const parts = paragraphs(x.text);
    for (const [at, p] of parts.entries()) {
      // The last one, cut short, is told by the paragraphs before it too.
      const ends = at === parts.length - 1 && p.endsWith(CUT) ? parts.map((_, i) => parts.slice(i).join('\n\n')) : [p];
      const where = theirs.some((y) => stands(y.w, p) || ends.some((w) => cutIn(y.w, w))) ? 'said by a message' : ends.map(elsewhere).find(Boolean);
      if (where) { gone(`${x.from}: a paragraph ${where}`); continue; }
      fault('words left out, not found word for word');
      const all = paragraphs(x.text), i = all.indexOf(p);
      because(`left out: ${x.from}, ${all.length === 1 ? 'all of it' : i === 0 ? 'its first paragraph' : i === all.length - 1 ? 'its last paragraph' : 'a paragraph in it'}, ${a.closed ? 'closed' : 'open'}, ${beside(p, has.map((y) => [told(y.r), y.w]))}`);
    }
  }
  if (described && !stands(description, described)) fault('words of the Description are gone');
  return { faults, left, why };
}
/** The fields of a message of the node read by a rule of their own above, or that the reading may give anew. */
const OWN = new Set(['name', 'id', 'at', 'filedAt', 'kind', 'told', 'text', 'from', 'ask', 'options', 'choices', 'handedTo', 'acted', 'for', 'replaces', 'corrects', 'n']);

/** What is wrong with a node read as `after`, its threads aside (checkThread). Pure. */
export function checkNode(before: ThreadsFile, after: ThreadsFile | null): Record<string, number> {
  const out: Record<string, number> = {};
  const { threads: a, ...rest } = before as ThreadsFile & Raw;
  const { threads: b, ...now } = (after ?? { threads: [] }) as ThreadsFile & Raw;
  if (!same(rest, now)) out['the node changed'] = 1;
  if (!same(a.map((t) => t.id), b.map((t) => t.id))) out['threads gone, new or in another order'] = 1;
  return out;
}
