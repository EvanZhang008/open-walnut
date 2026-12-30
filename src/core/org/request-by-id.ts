/**
 * The message of his a line names by its own id (continues="tm-1a2b", as thread_get and the notes give it) as the number of
 * the Request it is in, once the card is known. An id is never mistaken for another message (2026-12-26: a number read off
 * thread_get's place count put an answer under a question it was not for). Pure.
 */
import type { CardTag, NamedById } from '../../lib/card-tag-types.js';
import { requestOn } from './thread-requests.js';
import type { SaidRefusal } from './thread-requests-said.js';
import type { OrgThread } from './threads-model.js';

const requestOf = (t: OrgThread, id: string): number | undefined => { const m = t.messages.find((x) => x.id === id); return m && requestOn(m)?.req; };

/** `c` with each id that is a message of his on `t` read as its Request's number; one that is none stays in `byId`, to be told (idsLeft). */
export function withNumbers(t: OrgThread | undefined, c: CardTag): CardTag {
  const also = c.also?.map((x) => withNumbers(t, x)), given = also && also.some((x, i) => x !== c.also![i]) ? { ...c, also } : c;
  if (!t || !c.byId) return given;
  const { byId, ...line } = given, out: CardTag = line, left: NamedById = {};
  for (const what of ['continues', 'same', 'follows'] as const) for (const id of byId![what] ?? []) {
    const req = requestOf(t, id);
    if (req === undefined) (left[what] ??= []).push(id); else out[what] = [...new Set([...(out[what] ?? []), req])];
  }
  const { replaces, request } = byId!, corrects = replaces && requestOf(t, replaces.id), titles = request && requestOf(t, request);
  if (corrects) out.replaces = { req: corrects, ...(replaces.name ? { name: replaces.name } : {}) }; else if (replaces) left.replaces = replaces;
  if (titles) out.request = titles; else if (request) left.request = request;
  return Object.keys(left).length ? { ...out, byId: left } : out;
}

/** What the session is told of the ids no message of his on `t` has: that word of the line was left out. */
export function idsLeft(t: Pick<OrgThread, 'id'>, c: CardTag): SaidRefusal[] {
  return [c, ...(c.also ?? [])].flatMap(({ byId }) => (['continues', 'replaces', 'same', 'follows', 'request'] as const).flatMap((what): SaidRefusal[] => {
    const v = byId?.[what], ids = !v ? [] : typeof v === 'string' ? [v] : Array.isArray(v) ? v : [v.id];
    return ids.length ? [{ thread: t.id, what, code: 'unknown', text: `${t.id}: its line's ${what === 'continues' || what === 'follows' ? 'request' : what}="${ids.join(' ')}" was not applied (${ids.length > 1 ? 'they are' : 'it is'} no message of his there that has a number; thread_get gives each message's id).` }] : [];
  }));
}
