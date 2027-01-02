/**
 * Closed cards that are on no task now and stand in the git history of the data folder: an older release deleted a card a
 * week after its close, with his words and the answers on it (until 371ef6d58dc). Found here, read only; put back by
 * thread-swept-back.ts.
 *
 * Every version of a node's file is known by one log; the files are read from the newest back, one look in LOOK_EVERY_MS,
 * for a closed card stood in its file for days; on a node that lost one sooner every version is read. A card first seen in a look is then read in the versions between that look
 * and the newer one, so what is taken is the last version it stands in. What counts is where it was seen last, on any node:
 * as a record of a merge or the sign of a move it went on elsewhere, and is not put back.
 */
import crypto from 'node:crypto';
import { WALNUT_HOME } from '../../constants.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { CLOSED_KEEP_MS } from './threads-model.js';
import { headsOf, isRaw, storedReplies, type Raw } from './thread-one-shape.js';
import { norm } from './thread-text-stands.js';
import { threadsHistory, type HistoryCounts, type ThreadsHistory } from './threads-history.js';

const LOOK_EVERY_MS = 12 * 3600_000;

/** Where a card stood last: the version of its node's file, when that was written, and when the next one without it was. */
export interface Swept { id: string; node: string; sha: string; at: number; gone: number; closed: string; /** It may have said more than this version does: the one after it could not be read, or another one has a message of his or an answer that is nowhere now. */ unsure?: true; /** Read marks another side of the history has on its replies: they come along. */ marks?: Array<{ reply: string; acted: Raw }> }
/** Why one that is gone is not put back. */
export const NOT_BACK = ['merge_record', 'sign_of_a_move', 'merged_into_another', 'open_when_last_seen', 'closed_this_week'] as const;
export interface SweptFound {
  cards: Swept[]; others: Record<(typeof NOT_BACK)[number], string[]>;
  /** Of `cards`, those gone before their week was over (a release kept no more than so many closed cards). */ within_week: string[];
  /** Messages a card had in any other version read, or an answer later than its own, that are neither in its last one nor anywhere else: a deletion took whole cards, so only two versions side by side leave any. */
  messages_missing: Missing[];
  /** Cards open when last seen that are nowhere now: where and when, and how many of their messages and answers stand nowhere. None is put back. */ open_gone: Array<{ thread: string; node: string; last_seen: string; gone: string; messages: number; nowhere: number }>;
  git: HistoryCounts & { looks: number }; nodes: number; not_reached: string[];
}

/** The ids of a card's messages, his and the node's. */
const messagesOf = (t: Raw): Array<Raw & { id: string }> => [...headsOf(t).filter((h) => h !== t.opener), ...storedReplies(t)].map((m) => m as Raw).filter((m): m is Raw & { id: string } => typeof m.id === 'string');
export const messageIds = (t: Raw): string[] => messagesOf(t).map((m) => m.id);
const wasOf = (t: Raw): string[] => (Array.isArray(t.was) ? t.was.filter((x): x is string => typeof x === 'string') : []);

/** What stands on the install now: every card by id, pointers too, the ids merged into one, every message, and every text with its time (timedKey). */
export interface Standing { cards: Set<string>; was: Set<string>; messages: Set<string>; words: Set<string>; /** The node's words under the user's messages, each by its hash. */ said: Set<string> }
export const nothingStands = (): Standing => ({ cards: new Set(), was: new Set(), messages: new Set(), words: new Set(), said: new Set() });
export const saidKey = (text: unknown): string | undefined => (typeof text === 'string' && text.trim() ? crypto.createHash('sha1').update(norm(text)).digest('base64') : undefined);
export function standsToo(on: Standing, t: Raw): void {
  on.cards.add(String(t.id));
  for (const x of [...headsOf(t).map((h) => h.answer?.text), ...storedReplies(t).map((r) => r.text)]) { const k = saidKey(x); if (k) on.said.add(k); }
  for (const id of wasOf(t)) on.was.add(id);
  for (const id of messageIds(t)) on.messages.add(id);
  for (const x of wordsOf(t)) { const k = timedKey(x); if (k) on.words.add(k); }
}

/** One thing a card holds. `mark`: what he did with the message `text` names, no words. `one`: it is said once, so the same name with other words on two sides is two things. */
interface Word { name: string; kind: Kind; at: string; text: unknown; mark?: true; one?: true; acted?: Raw }
const KINDS = ['his', 'reply', 'answer', 'choice', 'first_post', 'last_word', 'mark'] as const;
type Kind = (typeof KINDS)[number];
/** What a card lacks. `beside`: no version before the one taken had it, so it is on another side; else it was taken off on the way to it. `words_here`: the card says the same at another time. */
export interface Missing { thread: string; message: string; kind: Kind; beside: boolean; words_here: boolean }
/** The same words said at the same time are one message, whatever it is called: a yes to another question is another. */
export const timedKey = (x: Omit<Word, 'name' | 'kind'>): string | undefined => { const k = x.at ? (x.mark ? `mark:${String(x.text)}` : saidKey(x.text)) : undefined; return k && `${x.at} ${k}`; };
/**
 * All a card holds, by name: each message by its id, or its time and words where it has none; that he read it (`<id> acted`), the choice he made on it (`<id> choice`); the answer
 * kept on each of his (`<id> answer`), the node's first post (`first_post`) and the card's last word (`last_word`).
 */
function wordsOf(t: Raw): Word[] {
  const at = (...xs: unknown[]): string => xs.find((x): x is string => typeof x === 'string' && !!x) ?? '', out: Word[] = [], one = (name: string, kind: Kind, when: string, text: unknown): void => { if (typeof text === 'string' && text.trim()) out.push({ name, kind, at: when, text }); };
  for (const h of headsOf(t) as Raw[]) {
    const id = typeof h.id === 'string' ? h.id : undefined, when = at(h.at);
    if (h === t.opener) one('first_post', 'first_post', when, h.text); else if (id) out.push({ name: id, kind: 'his', at: when, text: h.text, one: true }); else one(`at ${timedKey({ at: when, text: h.text }) ?? saidKey(h.text)}`, 'his', when, h.text);
    if (isRaw(h.answer)) one(`${id ?? when} answer`, 'answer', at(h.answer.at), h.answer.text);
  }
  for (const m of storedReplies(t) as Raw[]) {
    const when = at(m.at);
    if (isRaw(m.acted)) {
      const name = typeof m.id === 'string' ? m.id : when, { at: by, how, pick, ended } = m.acted;
      out.push({ name: `${name} acted`, kind: 'mark', acted: m.acted, at: at(by), text: `${name} ${String(how)}`, mark: true });
      // Its own name: the other machine may have marked the same question done later, and know nothing of his choice.
      if (how === 'choice' || ended) out.push({ name: `${name} choice`, kind: 'choice', at: at(by), text: `${name} choice ${JSON.stringify(pick ?? null)}`, mark: true, one: true });
    }
    if (typeof m.id === 'string') out.push({ name: m.id, kind: 'reply', at: when, text: m.text, one: true }); else one(`at ${timedKey({ at: when, text: m.text }) ?? saidKey(m.text)}`, 'reply', when, m.text);
  }
  one('last_word', 'last_word', at(t.replyAt, t.updatedAt), t.reply);
  return out;
}
/** What the card keeps for itself, often the copy of a message on it with another time. */
const CARDS_OWN = /^(?:first_post|last_word)$/;
/** `first`: the oldest version read that has it. */
interface Held { at: string; key: string | undefined; kind: Kind; first: string; acted?: Raw }
type Said = Map<string, Held>;
/** One look at a card: the version, when it was written and when the next one was, and what of it is asked. */
export interface Sight { node: string; sha: string; at: number; gone: number; as: 'card' | 'merge_record' | 'sign_of_a_move'; closed?: string; was: string[]; messages: string[]; unsure?: true; /** What it left behind stood in that node after it. */ left?: true; /** Of a record of a merge: the card it went into. */ into?: string }
/** Where one was seen last, and where it stood last as a card itself. `to`: the nodes a sign of a move names. `said`: all it said in any version read. */
export interface Seen { last: Sight; card?: Sight; to: Set<string>; said: Said; /** What was said once on a side of its own history, each name and key: an edit there, or another choice, is seen by it. */ sides: Map<string, { name: string; key: string; kind: Kind }>; /** What the version it stood in last says. */ now: { names: Said; keys: Set<string>; /** Its words, whatever their time. */ texts: Set<string> } }
export interface LookInput { nodes?: readonly string[]; history?: string; deadline: number; stopping: () => void; now: number }

/** Of every card `want` asks for, in the history of every node: where it was seen last, and last as a card. */
export async function lastSeen(o: LookInput, want: (id: string) => boolean): Promise<{ seen: Map<string, Seen>; git: SweptFound['git']; nodes: number; not_reached: string[]; /** Whether version `a` came before `b`. */ cameBefore: ThreadsHistory['cameBefore'] }> {
  const history: ThreadsHistory = await threadsHistory(o.history ?? WALNUT_HOME), seen = new Map<string, Seen>();
  const every = await history.nodes(), nodes = o.nodes ? every.filter((n) => o.nodes!.includes(n)) : every;
  let looks = 0, not_reached: string[] = [];
  for (const [i, node] of nodes.entries()) {
    if (Date.now() > o.deadline) { not_reached = nodes.slice(i); break; }
    // The newest first. Where a merge made one of two sides, every version of both is read: the newest by time may be the older text.
    const vs = await history.versionsOf(node), beside = history.beside(node);
    let mine = new Map<string, Seen>();
    // A node that lost a closed card before its week was over had too many of them (the cap of 200): one may have come and gone between two looks.
    for (const every_ms of [LOOK_EVERY_MS, 0]) {
      if (!every_ms && ![...mine.values()].some(({ last: s }) => s.closed !== undefined && s.gone - Date.parse(s.closed) < CLOSED_KEEP_MS && s.gone !== o.now && s.as === 'card')) break;
      mine = new Map();
      let last = -1;
      for (let at = 0; at < vs.length;) {
        o.stopping();
        const there = await history.threadsAt(node, vs[at]!.sha);
        looks++;
        // Not seen yet, or seen only as what it left behind, and here a card itself.
        const fresh = new Map([...there.values()].map((t) => [String(t.id), t] as const).filter(([id, t]) => want(id) && (!mine.has(id) || (!mine.get(id)!.card && asOf(t) === 'card'))));
        const note = (id: string, t: Raw, v: number): void => {
          const as = asOf(t), had = mine.get(id);
          if (had && as !== 'card') return;
          const s: Sight = { node, sha: vs[v]!.sha, at: vs[v]!.at, gone: v ? vs[v - 1]!.at : o.now, as, ...(had ? { left: true as const } : {}), ...(isRaw(t.closed) && typeof t.closed.at === 'string' ? { closed: t.closed.at } : {}), was: wasOf(t), messages: messageIds(t), ...(isRaw(t.mergedInto) && typeof t.mergedInto.id === 'string' ? { into: t.mergedInto.id } : {}), ...(v && history.unreadable(node, vs[v - 1]!.sha) ? { unsure: true as const } : {}) };
          const to = isRaw(t.movedTo) && typeof t.movedTo.task === 'string' ? [t.movedTo.task] : [];
          mine.set(id, { last: had?.last ?? s, ...(as === 'card' ? { card: s } : {}), to: new Set([...(had?.to ?? []), ...to]), said: had?.said ?? new Map(), sides: had?.sides ?? new Map(), now: as === 'card' ? saidOn(t, s.sha) : had?.now ?? saidOn({ id }, s.sha) });
          if (as === 'card') fresh.delete(id);
        };
        for (let v = last + 1; v < at && fresh.size; v++) {
          const then = await history.threadsAt(node, vs[v]!.sha);
          looks++;
          for (const id of [...fresh.keys()]) { const t = then.get(id); if (t) note(id, t, v); }
          await yieldLoopTurn();
        }
        for (const [id, t] of fresh) note(id, t, at);
        for (const t of there.values()) { const s = mine.get(String(t.id)); if (!s || asOf(t) !== 'card') continue; heard(s.said, t, vs[at]!.sha); if (beside.has(vs[at]!.sha)) heardBeside(s.sides, t); }
        last = at;
        const next = vs.findIndex((v, k) => k > at && (v.at <= vs[at]!.at - every_ms || beside.has(v.sha)));
        // The oldest version is looked at as well: a card may stand in the first ones alone.
        at = next >= 0 ? next : at < vs.length - 1 ? vs.length - 1 : vs.length;
        await yieldLoopTurn();
      }
    }
    // Of two sides, one that cannot be read may have said more of any card here.
    if ([...beside].some((sha) => history.unreadable(node, sha))) for (const { last, card } of mine.values()) { last.unsure = true; if (card) card.unsure = true; }
    for (const [id, s] of mine) {
      const had = seen.get(id), later = <K extends Sight | undefined>(a: K, b: K): K => (!a || (b && b.at > a.at) ? b : a);
      const card = later(had?.card, s.card);
      const said: Said = had?.said ?? new Map();
      for (const [name, x] of s.said) keepLater(said, name, x.at, () => x);
      seen.set(id, { last: later(had?.last, s.last)!, ...(card ? { card } : {}), to: new Set([...(had?.to ?? []), ...s.to]), said, sides: new Map([...(had?.sides ?? []), ...s.sides]), now: card && card === had?.card ? had.now : s.now });
    }
  }
  return { seen, git: { ...history.counts, looks }, nodes: nodes.length, not_reached, cameBefore: history.cameBefore };
}
const asOf = (t: Raw): Sight['as'] => (isRaw(t.mergedInto) ? 'merge_record' : isRaw(t.movedTo) ? 'sign_of_a_move' : 'card');

function keepLater(said: Said, name: string, at: string, make: () => Held): void { const had = said.get(name); if (!had || had.at < at) said.set(name, make()); }
/** Versions are read from the newest back, so the last one told of is the oldest that has it. */
function heard(said: Said, t: Raw, sha: string): void {
  for (const x of wordsOf(t)) {
    const had = said.get(x.name);
    if (had?.at === x.at) had.first = sha; else keepLater(said, x.name, x.at, () => ({ at: x.at, key: timedKey(x) ?? ` ${saidKey(x.text)}`, kind: x.kind, first: sha, ...(x.acted ? { acted: x.acted } : {}) }));
  }
}
const heardBeside = (sides: Seen['sides'], t: Raw): void => { for (const x of wordsOf(t)) { const key = x.one ? timedKey(x) : undefined; if (key) sides.set(`${x.name} ${key}`, { name: x.name, key, kind: x.kind }); } };
const wordsIn = (key: string): string => key.slice(key.indexOf(' ') + 1);
function saidOn(t: Raw, sha: string): Seen['now'] {
  const names: Said = new Map();
  heard(names, t, sha);
  const keys = new Set(wordsOf(t).flatMap((x) => timedKey(x) ?? []));
  return { names, keys, texts: new Set([...keys].map(wordsIn)) };
}
/** What a card held in any version read that the one taken of it lacks and that stands nowhere else, by a message's id (`there`) or the same words of the same time (`said`). */
export function lacks(s: Seen, there: (name: string) => boolean, said: (key: string) => boolean): Array<Omit<Missing, 'thread' | 'beside'> & { first?: string; acted?: Raw }> {
  const { now } = s, standsAs = (key: string): boolean => now.keys.has(key) || said(key);
  const lost = [...s.said].filter(([name, x]) => {
    const its = now.names.get(name);
    if ((its && its.at >= x.at) || (CARDS_OWN.test(name) && x.key && now.texts.has(wordsIn(x.key)))) return false;
    return !(there(name) || (x.key && standsAs(x.key)));
  }).map(([message, { kind, key, first, acted }]): ReturnType<typeof lacks>[number] => ({ message, kind, words_here: !!key && now.texts.has(wordsIn(key)), first, ...(acted ? { acted } : {}) }));
  for (const { name, key, kind } of s.sides.values()) if (now.names.has(name) && !standsAs(key) && !lost.some((x) => x.message === name)) lost.push({ message: name, kind, words_here: false });
  return lost;
}
/** Where a card stood last, when nothing tells it went on from there: its last sight; or the node a sign of its move names, though that sign was seen as late or later. */
const stoodLast = ({ last, card, to }: Seen): Sight => (last.as === 'sign_of_a_move' && card && !card.left && to.has(card.node) ? card : last);

export async function findSwept(o: LookInput & { on: Standing }): Promise<SweptFound> {
  const { seen: all, git, nodes, not_reached, cameBefore } = await lastSeen(o, (id) => !o.on.cards.has(id)), seen = new Map([...all].map(([id, s]) => [id, stoodLast(s)] as const));
  const out: SweptFound = { cards: [], others: Object.fromEntries(NOT_BACK.map((k) => [k, []])) as unknown as SweptFound['others'], within_week: [], messages_missing: [], open_gone: [], git, nodes, not_reached };
  const was = new Set([...o.on.was, ...[...seen.values()].filter((s) => s.as === 'card').flatMap((s) => s.was)]);
  for (const [id, s] of [...seen].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const closed = s.closed === undefined ? NaN : Date.parse(s.closed);
    const not = s.as !== 'card' ? s.as : was.has(id) ? 'merged_into_another' : !Number.isFinite(closed) ? 'open_when_last_seen' : o.now - closed <= CLOSED_KEEP_MS ? 'closed_this_week' : undefined;
    if (not) {
      out.others[not].push(id);
      if (not === 'open_when_last_seen') {
        const held = [...all.get(id)!.said].filter(([, x]) => x.kind === 'his' || x.kind === 'reply' || x.kind === 'answer');
        out.open_gone.push({ thread: id, node: s.node, last_seen: new Date(s.at).toISOString(), gone: new Date(s.gone).toISOString(), messages: held.length, nowhere: held.filter(([name, x]) => !o.on.messages.has(name) && !(x.key && o.on.words.has(x.key))).length });
      }
      continue;
    }
    out.cards.push({ id, node: s.node, sha: s.sha, at: s.at, gone: s.gone, closed: s.closed!, ...(s.unsure ? { unsure: true as const } : {}) });
    if (s.gone - closed < CLOSED_KEEP_MS) out.within_week.push(id);
  }
  // A message stands where its id does, or the same words of the same time; of an answer, an act of his, a first post and a last word only a later one than the card's own is
  // looked for; of what is said once, other words on a side of the history too. It may stand on a card that comes back with the others, so once one is found unsure the rest are asked again.
  const missing = new Map<string, Missing[]>();
  for (let more = true; more;) {
    const back = out.cards.filter((c) => !c.unsure).map((c) => all.get(c.id)!.now), names = new Set(back.flatMap((b) => [...b.names.keys()].filter((n) => !n.includes(' ') && !CARDS_OWN.test(n)))), keys = new Set(back.flatMap((b) => [...b.keys]));
    more = false;
    for (const c of out.cards) {
      if (missing.has(c.id)) continue;
      const lost = lacks(all.get(c.id)!, (name) => o.on.messages.has(name) || names.has(name), (key) => o.on.words.has(key) || keys.has(key));
      const taken = seen.get(c.id)!.sha, its = lost.map(({ first, acted, ...x }) => ({ ...x, acted, beside: !first || !cameBefore(first, taken) }));
      // That he read a reply is no word: a mark the other side has comes along; one taken off on the way to this version (his Undo) stays off.
      const marks = its.flatMap((x) => (x.kind === 'mark' && x.beside && x.acted && !x.message.startsWith('at ') ? [{ reply: x.message.slice(0, -' acted'.length), acted: x.acted }] : []));
      if (marks.length) c.marks = marks;
      const words = its.flatMap(({ acted: _act, ...x }) => (x.kind === 'mark' ? [] : [{ thread: c.id, ...x }]));
      if (!words.length) continue;
      missing.set(c.id, words);
      if (!c.unsure) { c.unsure = true; more = true; }
    }
  }
  out.messages_missing = [...missing.values()].flat().sort((a, b) => Number(b.beside) - Number(a.beside));
  return out;
}

/** How many of each kind are missing, and of those how many are on another side of the history alone with no such words on the card. */
export function missingByKind(all: readonly Missing[]): Partial<Record<Kind, { all: number; lost: number }>> {
  return Object.fromEntries(KINDS.flatMap((kind) => { const its = all.filter((x) => x.kind === kind); return its.length ? [[kind, { all: its.length, lost: its.filter((x) => x.beside && !x.words_here).length }]] : []; }));
}

/** The cards of `of` whole, as in the version each stood in last. One whose version can no longer be read is left out. */
export async function readSwept(of: readonly Swept[], folder?: string): Promise<Map<string, Raw>> {
  const history = await threadsHistory(folder ?? WALNUT_HOME), out = new Map<string, Raw>();
  for (const c of [...of].sort((a, b) => (`${a.node} ${a.sha}` < `${b.node} ${b.sha}` ? -1 : 1))) {
    const t = (await history.threadsAt(c.node, c.sha)).get(c.id);
    if (t) out.set(c.id, structuredClone(t));
    await yieldLoopTurn();
  }
  return out;
}
