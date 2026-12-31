/**
 * Which messages of his on a thread are one Request (experiment threads_request_response): the ONE grouping, asked by the
 * card that draws them (web request-runs.ts requestHeads) and by every write that titles or joins them (request-titles.ts,
 * request-words-write.ts), so a title never lands on another set of messages than the one he sees.
 *
 * What is answered goes by it too: what one answer is filed under (reply-part.ts itsRequestOnly) and what it stands for
 * (thread-status5.ts coveredIn) both ask answerStands below.
 *
 *   - messages that share a number are one, and so are those an agent said ask one question (same-question.ts headsOf);
 *   - one thing may be said in a few lines before anything comes back: a line with no reply of its own, which no agent
 *     made a Request of, is in the one after it, so one question does not get two heads on a card. His words on
 *     a question put to him are no such line, and nothing before them is in them.
 *   - his words on a decision are in the Request that asked it, by the question they were filed on (same-question.ts placeOf): a
 *     numbered message by its pointer from then on; a choice, or his "ok, thanks" there (which answers nothing), is numbered in
 *     no request (`reactsTo`) and read here. His thanks typed in a box is in the Request of that box; anywhere else in none.
 *   - one an agent marked as asking nothing (asksNothing: "ok, thanks" on its own) asks no Request: it is a line of the Request
 *     its box is in, else of the one before it, the first post's where that is before it, and has no head there. With none
 *     before it, it is in the one after it. One with a title, or with words under it, is one as before.
 *
 * `head` is the message the group stands on: its title is stored there, so no line that only leans on it leaves the group
 * because a title came. Pure, browser-safe.
 */
import { answeredAsk, headsOf, placeOf, saidAgain, typedAt, wroteOnAsk } from './same-question.js';
import { sameWords } from './title-said.js';
import { eachMessageRead } from './reads-nothing.js';
import { requestKey, requestsOf, validReplies, type RequestFields, type RequestThread, type ThreadReply } from './thread-requests.js';

type Msg = { id: string; answer?: { text?: string }; re?: string; asksNothing?: unknown } & Omit<Parameters<typeof placeOf>[1], 'replies'> & RequestFields & { replies?: ThreadReply[] };

export interface RequestGroup {
  /** Its messages in the thread's order. */
  ids: string[];
  /** How many times he asked it. */
  times: number;
  /** The message its title is stored on. */
  head: string;
}

/** Words of the node are filed under his message, less an answer an older server filed on `after` too, the ones he said next. Pure. */
const hasWords = (m: Msg, after: readonly Msg[] = []): boolean => (!!m.answer?.text?.trim() && !after.some((x) => x.answer?.text === m.answer!.text)) || (m.replies ?? []).some((r) => r.text.trim() || r.ask?.trim());

const NO_LINES: ReadonlyMap<string, string | undefined> = new Map();
/**
 * His messages that ask nothing (`asksNothing`), each a line where another message stands: the one whose box he typed it in, else the one right
 * before it that is in a Request; undefined: there is none before it. By itself, whatever number it has: what he asks next takes that of words nobody
 * answered. Pure.
 */
function linesOf(msgs: readonly Msg[]): ReadonlyMap<string, string | undefined> {
  if (!msgs.some((m) => m.asksNothing)) return NO_LINES;
  const byId = new Map(msgs.map((m) => [m.id, m])), lines = new Map<string, string | undefined>();
  let before: string | undefined;
  for (const m of msgs) {
    const box = [m.sameAs, typedAt(msgs, m).re].find((id) => id !== undefined && id !== m.id && byId.has(id));
    if (m.asksNothing && !m.asks?.trim() && !hasWords(m)) lines.set(m.id, box ?? before);
    if (!m.reactsTo || box || lines.get(m.id)) before = m.id;
  }
  return lines;
}

/** The Requests of `t`, by when each was first asked. `filed`: the thread its stored requests are read from, where some words of his on `t` are only drawn (request-view-model.ts entriesOf). Pure. */
export const requestGroups = (t: RequestThread, filed: RequestThread = t): RequestGroup[] => grouped(t, filed).groups;

/** The same, with those of his messages that are a line of another's Request (linesOf). Pure. */
function grouped(t: RequestThread, filed: RequestThread): { groups: RequestGroup[]; lines: ReadonlyMap<string, string | undefined> } {
  const msgs = t.messages as unknown as readonly Msg[];
  const heads = headsOf(msgs);
  // A message is in one request: one with no number yet is read beside its neighbours, which may have theirs.
  const stored = new Set<string>();
  const asked = requestsOf(filed).map((r) => r.messageIds.filter((id) => !stored.has(id) && !!stored.add(id))).filter((ids) => ids.length > 0);
  // Words of his on their way are in no stored request yet: each is one of its own.
  const each = [...asked, ...msgs.filter((m) => !stored.has(m.id) && (!m.reactsTo || m.asks)).map((m) => [m.id])];
  const byId = new Map(msgs.map((m) => [m.id, m]));
  const place = new Map(msgs.map((m, i) => [m.id, i]));
  // A line with nothing before it leans on the one after it, as any words of his no agent titled.
  const lines = linesOf(msgs), all = each.map((ids) => ids.filter((id) => lines.get(id) === undefined)).filter((ids) => ids.length > 0);
  all.sort((a, b) => place.get(a[0]!)! - place.get(b[0]!)!);
  const loose = (ids: readonly string[], after: readonly string[]): boolean => !heads.has(ids[0]!) && ids.every((id) => { const m = byId.get(id)!; return !m.asks && !wroteOnAsk(m) && !m.sameAs && !m.followsTo && !m.apartFrom && !hasWords(m, after.map((a) => byId.get(a)!)); });
  // Never into words he typed in another box, a question's or the first post's or the summary's, or on a question put to him: they are that one's.
  const elsewhere = (ids: readonly string[], after: readonly string[]): boolean => after.some((id) => { const m = byId.get(id)!, re = m.re || m.replyTo ? typedAt(msgs, m).re : undefined; return wroteOnAsk(m) || (!!re && !ids.includes(re)); });
  const into = new Map<string, string>();
  for (let i = all.length - 2; i >= 0; i--) if (!elsewhere(all[i]!, all[i + 1]!) && loose(all[i]!, all[i + 1]!)) { const next = all[i + 1]![0]!; into.set(all[i]![0]!, into.get(next) ?? heads.get(next) ?? next); }
  const groups = new Map<string, RequestGroup>();
  for (const ids of all) {
    const own = into.get(ids[0]!), head = own ?? heads.get(ids[0]!) ?? ids[0]!;
    const g = groups.get(head) ?? groups.set(head, { ids: [], times: 0, head }).get(head)!;
    g.ids.push(...ids);
    if (!own) g.times++;
  }
  for (const m of msgs) {
    // His pick is where an agent put it, else in the Request that asked it.
    const place = lines.get(m.id) ?? (m.reactsTo && !m.asks && (m.sameAs ?? placeOf(msgs, m) ?? m.re));
    if (place) [...groups.values()].find((g) => g.ids.includes(place))?.ids.push(m.id);
  }
  // Its title is stored on words that are its own.
  const headIn = (g: RequestGroup): string => (lines.get(g.head) === undefined ? g.head : g.ids.find((id) => lines.get(id) === undefined)!);
  return { groups: [...groups.values()].map((g) => ({ ...g, head: headIn(g), ids: g.ids.sort((a, b) => place.get(a)! - place.get(b)!) })).sort((a, b) => place.get(a.ids[0]!)! - place.get(b.ids[0]!)!), lines };
}

/**
 * Which of his messages one answer is for: those of one Request, but for a question the node passed over (ThreadMessage.passedAt)
 * and what he asked there after it, which are two: an answer to the newer one must not clear the "No reply yet" of the older one
 * that nobody has answered. His messages of one number are always one, and so are two the agent said ask the same
 * (saidAgain). By message, one key for each that go together. Pure.
 */
export function askedTogether(t: RequestThread): Map<string, string> {
  const msgs = t.messages as unknown as readonly (Msg & { passedAt?: string })[], groups = requestGroups(t);
  const of = new Map(groups.flatMap((g, i) => g.ids.map((id) => [id, `${i}`] as const)));
  if (!msgs.some((m) => m.passedAt)) return of;
  const number = (m: Msg): string => (m.req === undefined ? m.id : requestKey(m.req, m.reqNode)), passed = new Map<string, string>();
  for (const m of msgs) if (m.passedAt && !passed.has(number(m))) passed.set(number(m), m.passedAt);
  const its = new Map(msgs.flatMap((m) => (of.has(m.id) ? [[m.id, `${of.get(m.id)} ${passed.get(number(m)) ?? ''}`] as const] : [])));
  for (const m of msgs) for (const to of saidAgain(msgs, m)) {
    const [a, b] = [its.get(m.id), its.get(to)];
    if (a !== undefined && b !== undefined && a !== b && of.get(m.id) === of.get(to)) for (const [id, key] of its) if (key === a) its.set(id, b);
  }
  return its;
}

/**
 * Whether an answer filed for his message `under` stands for his question `id` too: only one asked together with it
 * (askedTogether), for a question that says so (ThreadMessage.ownAnswer). One stored before that rule, or with threads_request_response off, takes any, as it did,
 * so no thread he has finished waits for him again. `own`: question `id` is one that says so. The grouping is read when first asked: most threads never ask. Pure but
 * for the switch.
 */
export function answerStands(t: RequestThread): ((under: string, id: string) => boolean) & { own: (id: string) => boolean } {
  let marked: Set<string> | undefined, of: Map<string, string> | undefined;
  const own = (id: string): boolean => eachMessageRead() && (marked ??= new Set(t.messages.filter((m) => (m as { ownAnswer?: true }).ownAnswer).map((m) => m.id))).has(id);
  return Object.assign((under: string, id: string) => {
    if (under === id || !own(id)) return true;
    of ??= askedTogether(t);
    return of.get(under) === of.get(id);
  }, { own });
}

/** The message whose title names the group: its head's, else the first of it that has one. A later one's own title is kept beside it, and is its title again when it is taken apart. Pure. */
export function titledIn<M extends { id: string; asks?: string }>(g: RequestGroup, byId: ReadonlyMap<string, M>): M | undefined {
  return [g.head, ...g.ids].map((id) => byId.get(id)).find((m) => !!m?.asks?.trim());
}

/**
 * What a group is called: its title and the one line about it, which is left out where it is the title itself. Empty:
 * no agent has titled it, so it is no Request. The one rule of the card (web request-runs.ts requestHeads) and of what the
 * server serves the phone (requests-served.ts). Pure.
 */
export function namedAs(g: RequestGroup, byId: ReadonlyMap<string, { id: string; asks?: string; asksAbout?: string }>): { title?: string; about?: string } {
  return calledBy(titledIn(g, byId));
}
/** The title an agent wrote on a message, his, its own or the first post, and the line about it. */
interface Titled { asks?: string; asksAbout?: string }
function calledBy(m: Titled | undefined): { title?: string; about?: string } {
  const title = m?.asks?.trim(), about = m?.asksAbout?.trim();
  return title ? { title, ...(about && !sameWords(about, title) ? { about } : {}) } : {};
}

/** What names a thread's first post wherever a card, a status or a client keys it (thread-status5.ts OPENER_KEY). */
export const FIRST_POST = 'opener';
/** A Request as a card draws it. `n`: its number, 0 where no agent has titled it. `first`: the thread's first post's, called what the thread is called until an agent gives it a title. */
export interface DrawnRequest { ids: string[]; times: number; n: number; title?: string; about?: string; first?: true }

/**
 * The Requests of `t` as a card draws them, by when each was first asked: THE list and its numbers, of the web's card (request-runs.ts
 * requestHeads) and of what the phone is served (requests-served.ts). The thread's first post is one too, so a
 * decision an agent raises on a card of its own always has a Request to stand in: it holds what is kept under it, a decision no
 * message of his holds, and the words he typed on it that no agent titled. It is number 1 from the start, whatever he has read. `filed`: as requestGroups. `titledOnly`: without his
 * words no agent titled; most threads have no title, and then cost no grouping. A Request an agent opened with a message of its own
 * (openedOn) is one more, numbered by when that message came. Pure.
 */
export function drawnRequests(t: RequestThread, filed: RequestThread = t, titledOnly = false): DrawnRequest[] {
  const post = t.opener as ({ id?: string; text?: string; replies?: unknown } & Titled) | undefined, its = validReplies(post?.replies), opened = openedOn(t.messages as unknown as readonly Msg[], its);
  const byId = new Map(t.messages.map((m) => [m.id, m]));
  const first = post && (its.length || post.text?.trim()) ? [FIRST_POST, ...(post.id ? [post.id] : [])] : undefined;
  const on = first && onPost(t.messages as unknown as readonly Msg[], first, its), typed = on ? t.messages.filter((m) => on(m as unknown as Msg)).map((m) => m.id) : [];
  const read = (titledOnly ? opened.length || t.messages.some((m) => m.asks) : t.messages.length) ? grouped(t, filed) : undefined, lines = read?.lines ?? NO_LINES;
  const groups = withOpened((read?.groups ?? []).map((g) => ({ g, named: namedAs(g, byId) })), opened, t.messages as unknown as readonly Msg[], its);
  const held = new Set(groups.flatMap(({ g, named }) => (named.title ? g.ids : [])));
  // One that asks nothing is here where he typed it here, or where what is right before it is.
  const taken = new Set(first ? [...first, ...typed.filter((id) => !held.has(id) || lines.has(id) || first.includes((byId.get(id) as { sameAs?: string }).sameAs ?? ''))] : []);
  if (first) for (const [id, to] of lines) if (to === undefined || taken.has(to)) taken.add(id);
  const own = first ? [...first, ...t.messages.flatMap((m) => (taken.has(m.id) && !first.includes(m.id) ? [m.id] : []))] : [];
  let n = first ? 1 : 0;
  return [
    ...(first ? [{ ids: own, times: 1, n: 1, ...calledBy(post), first: true as const }] : []),
    ...groups.flatMap(({ g: { ids, times }, named }) => { const left = typed.length || lines.size ? ids.filter((id) => !taken.has(id)) : ids; return left.length ? [{ ids: left, times, n: named.title ? ++n : 0, ...named }] : []; }),
  ];
}

/** A Request an agent opened with a message that answers none of his: that message (`id`), what it is called, and the later ones it said are of it (ThreadReply.replyTo). */
interface Opened { id: string; at: string; ids: string[]; named: { title?: string; about?: string } }
function openedOn(msgs: readonly Msg[], onPostToo: readonly ThreadReply[]): Opened[] {
  const all = [...onPostToo, ...msgs.flatMap((m) => (m.replies ?? []).filter((r) => r.noAnswer))].filter((r) => !!r.id);
  if (!all.some((r) => r.asks?.trim())) return [];
  const out = new Map(all.filter((r) => r.asks?.trim()).map((r) => [r.id!, { id: r.id!, at: r.at, ids: [r.id!], named: calledBy(r) }]));
  for (const r of all) if (!out.has(r.id!)) out.get(r.replyTo?.id ?? '')?.ids.push(r.id!);
  return [...out.values()];
}
type Group = { g: RequestGroup; named: { title?: string; about?: string } };
/** `groups` with those Requests among them, each by its time; words of his typed on a message of one, that no agent titled, are in it. */
function withOpened(groups: Group[], opened: readonly Opened[], msgs: readonly Msg[], onPostToo: readonly ThreadReply[]): Group[] {
  if (!opened.length) return groups;
  const at = new Map(msgs.map((m) => [m.id, m.at ?? ''])), post = new Set(onPostToo.map((r) => r.id)), own = new Set(opened.flatMap((o) => o.ids)), put = new Map(msgs.flatMap((m) => (m.sameAs && own.has(m.sameAs) ? [[m.id, m.sameAs] as const] : []))), on = new Map(msgs.map((m) => [m.id, put.has(m.id) ? put.get(m.id) : m.sameAs === m.id ? undefined : post.has(m.replyTo?.id) ? m.replyTo!.id : typedAt(msgs, m).re])), taken = new Set<Group>();
  // A line typed on his own words there is of it too: asked until none is left.
  for (let more = true; more;) {
    more = false;
    for (const x of groups) {
      const to = taken.has(x) || (x.named.title && !x.g.ids.some((id) => put.has(id))) ? undefined : opened.find((o) => x.g.ids.some((id) => o.ids.includes(on.get(id) ?? '')));
      if (to) { to.ids.push(...x.g.ids); taken.add(x); more = true; }
    }
  }
  // His pick put there is in no group of its own.
  const grouped = new Set(groups.flatMap((x) => x.g.ids));
  for (const [id, to] of put) if (!grouped.has(id)) opened.find((o) => o.ids.includes(to))!.ids.push(id);
  const out = groups.filter((x) => !taken.has(x));
  for (const o of [...opened].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) {
    const i = out.findIndex((x) => (at.get(x.g.ids[0]!) ?? opened.find((y) => y.id === x.g.ids[0])?.at ?? '') > o.at);
    out.splice(i < 0 ? out.length : i, 0, { g: { ids: o.ids, times: 1, head: o.id }, named: o.named });
  }
  return out;
}

/**
 * Where a decision asked at `at` stands that no message of the thread says it was asked under (one its task asks, shown here): the newest Request
 * before it, one with a title before one with none, else the first there is. `n`: the number of the Request a message is in, none: in none. Pure.
 */
export function newestRequestAt(t: { messages: ReadonlyArray<{ id: string; at: string }> }, at: string, n: (id: string) => number | undefined): string | undefined {
  const all = [...(n(FIRST_POST) === undefined ? [] : [{ id: FIRST_POST, at: '' }]), ...t.messages.filter((m) => n(m.id) !== undefined)], before = all.filter((m) => m.at <= at);
  return (before.filter((m) => n(m.id)! > 0).at(-1) ?? before.at(-1) ?? all[0])?.id;
}

/** The card's own words, as a box he types in names them (box-ref.ts): the store keeps them under the first post or a message of his. */
const SUMMARY = 'description';
/**
 * Whether his words were typed on the first post (its ids `post`): in its box, as a Reply to one of `its` replies, or on a question kept there that no
 * message of his holds. Typed on the card's own words (`re` SUMMARY) they are where those are kept: the reply he named, else the newest there was as he wrote.
 */
function onPost(msgs: readonly Msg[], post: readonly string[], its: readonly ThreadReply[]): (m: Msg) => boolean {
  const ids = new Set([...post, ...its.flatMap((r) => (r.id ? [r.id] : []))]), asks = new Set(its.flatMap((r) => (r.askId ? [r.askId] : [])));
  let all: ThreadReply[] | undefined;
  const newest = (by: string): ThreadReply | undefined => (all ??= [...its, ...msgs.flatMap((x) => x.replies ?? [])].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))).filter((r) => r.at <= by).at(-1);
  return (m) => {
    const own = m.re === SUMMARY;
    if (m.re && !own && !ids.has(m.re)) return false;
    // The agent put it there (request-place.ts): the first post heads that Request.
    if (m.sameAs && post.includes(m.sameAs)) return true;
    const asked = answeredAsk(m), typed = ids.has(m.re ?? '') || (own && !m.replyTo && its.includes(newest(m.at ?? '')!)) || ids.has(m.replyTo?.id ?? '') || (!!asked && asks.has(asked));
    // Last, for it looks through every message: most of his are typed nowhere near the post.
    return typed && !placeOf(msgs, m);
  };
}
