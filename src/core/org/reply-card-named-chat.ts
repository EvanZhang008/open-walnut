/**
 * His chat-only messages a reply's lines name by continues="#n" (thread-chat-first.ts placeTurn puts each on the first such
 * line's thread that can take it, 2026-12-28), as those lines read once that is known:
 *  - a line on another thread (one message of his held two matters): a message stands on one thread, so that number leaves
 *    this line, its words are an update there, never the answer to an older question, and the session is told where his line stands;
 *  - a line his message joins only after it is written (it asks him, or closes the thread: joinBeforeLines): the number
 *    leaves it too, for it is on no card yet, and is told to nobody: it is there a moment later.
 * Pure but for placeTurn's switches.
 */
import type { CardRead, CardTag } from '../../lib/card-tag.js';
import { namesHisLine, chatOnlyOf, joinsAfter, placementLines, placeTurn } from './thread-chat-first.js';
import type { SaidRefusal } from './thread-requests-said.js';
import { threadIdNow, type ThreadsFile } from './threads-model.js';

/** One message of his a line names: the thread it goes to, and whether it joins that one only after its line is written. */
interface NamedChat { id: string; req?: number; into: string; after: boolean }

/** Where his chat-only messages named by the turn's lines go. */
function namedChat(file: ThreadsFile, sid: string, reads: readonly Pick<CardRead, 'cards'>[]): NamedChat[] {
  const lines = placementLines(file, reads), marked = chatOnlyOf(file.threads, sid), places = placeTurn(file.threads, lines, marked);
  return marked.flatMap((t) => {
    const place = places.get(t.id);
    if (place?.how !== 'join' || !lines.some((c) => namesHisLine(c, t))) return [];
    return t.messages.map((m) => ({ id: m.id, ...(m.req !== undefined && !m.reqNode ? { req: m.req } : {}), into: place.into, after: joinsAfter(lines, place.into, t) }));
  });
}

/**
 * How the lines of one turn read, given where his messages they name go; the same lines when they name none. Asked before the
 * joins, and the answer applied after them (`joined`, the file then): a message whose join was refused is on no card, so its lines stay as written.
 */
export function linesNamingChat(file: ThreadsFile, sid: string, reads: readonly Pick<CardRead, 'cards'>[]): (joined: ThreadsFile) => (c: CardTag, told?: SaidRefusal[]) => CardTag {
  const named = namedChat(file, sid, reads);
  return (joined) => reader(file, named.filter((n) => n.after || joined.threads.some((t) => t.id === n.into && t.messages.some((m) => m.id === n.id))));
}

function reader(file: ThreadsFile, named: readonly NamedChat[]): (c: CardTag, told?: SaidRefusal[]) => CardTag {
  const read = (c: CardTag, told?: SaidRefusal[]): CardTag => {
    if (!named.length) return c;
    const thread = threadIdNow(file, c.thread), also = c.also?.map((x) => read(x, told)), out: CardTag = also ? { ...c, also } : c;
    const its = named.filter((n) => (n.req !== undefined && c.continues?.includes(n.req)) || c.byId?.continues?.includes(n.id)), gone = its.filter((n) => n.into !== thread || n.after);
    if (!its.length) return out;
    const { continues, byId, ...line } = out, ids = byId?.continues?.filter((id) => !its.some((n) => n.id === id));
    // An id is read as its number now: its message is on this card once the line is written.
    const reqs = [...new Set([...(continues ?? []), ...its.flatMap((n) => (n.req !== undefined ? [n.req] : []))])].filter((r) => !gone.some((n) => n.req === r));
    const { continues: _ids, ...rest } = byId ?? {}, left = { ...rest, ...(ids?.length ? { continues: ids } : {}) };
    const away = gone.find((n) => n.into !== thread);
    if (away) told?.push({ thread, what: 'continues', code: 'elsewhere', text: `${thread}: his message ${away.req !== undefined ? `#${away.req}` : away.id} stands on ${away.into}, so this line's words are an update on ${thread}.` });
    return { ...line, ...(Object.keys(left).length ? { byId: left } : {}), ...(reqs.length ? { continues: reqs } : {}), ...(away && !reqs.length ? { elsewhere: true as const } : {}) };
  };
  return read;
}
