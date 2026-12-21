/**
 * An id written in agent text becomes a link that opens what it names: a letter's
 * (`lt-mvx2abcd-9f3k`, opened in the notification center's reader) and, with the
 * experiment thread_id_links on, a thread's (`th-3fa9c01b7e22`, opened in the Threads
 * view of the task that holds it). Agents refer to both by id ("the video is in letter
 * lt-...", "on its card (thread th-...)"); before this, the user read the id and had to
 * go find it himself (2026-11-02: "u can give me a link to the letter").
 *
 * ONE maker for every kind: the bare-id pass (`linkAgentIds`, run on marked's OUTPUT
 * like linkBareTaskIds), the `[words](letter:lt-…)` / `[words](thread:th-…)` destination
 * (`idHrefAnchor`, from markdown.ts's link renderer and its raw-HTML pass) and the anchor
 * itself (`idAnchor`). Never inside an anchor or an element where a link is invalid;
 * inside code the id is linked in place with its text unchanged. Clicks are the app's
 * (utils/open-anywhere.ts). Shapes are the stores' own, shared with the server
 * (src/lib/letter-id-shape.ts, src/lib/thread-id-shape.ts); dependency-free so the
 * markdown test tier runs it in a bare node env.
 */
import { anchorRanges, NO_LINK_ELEMENTS, splitHtml, TAG_NAME_RE } from './bare-task-ids';
import { LETTER_HREF_SRC, LETTER_ID_SRC } from '../../../src/lib/letter-id-shape';
import { THREAD_HREF_SRC, THREAD_ID_SRC } from '../../../src/lib/thread-id-shape';
import { THREAD_TASK_GONE, threadFound, threadIdGone, threadIdMissing, threadLinksOn } from './thread-link-facts';

export { LETTER_ID_SRC, THREAD_ID_SRC };

interface IdLinkKind {
  /** A cheap test before the regex runs. */
  mark: string;
  id: RegExp;
  href: RegExp;
  /** The anchor's class and the data attribute that carries the id. */
  cls: string;
  attr: string;
  /** Whether this kind links now. */
  on: () => boolean;
  /** Extra classes and attributes, and the hover, for this id. */
  face: (id: string) => { cls?: string; title: string; extra?: string };
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Every kind of id link. tests/web/markdown/id-links.test.ts fails on a third kind until it is classified there. */
export const ID_LINK_KINDS = {
  letter: {
    mark: 'lt-', id: new RegExp(LETTER_ID_SRC, 'g'), href: new RegExp(LETTER_HREF_SRC),
    cls: 'letter-link', attr: 'data-letter-id',
    on: () => true,
    face: () => ({ title: 'Open this letter' }),
  },
  thread: {
    mark: 'th-', id: new RegExp(THREAD_ID_SRC, 'g'), href: new RegExp(THREAD_HREF_SRC),
    cls: 'thread-link', attr: 'data-thread-link',
    on: threadLinksOn,
    face: (id) => {
      // An id an earlier click found no thread for reads as text and says so (ThreadLinkOpener.tsx).
      if (threadIdMissing(id)) return { cls: 'thread-link-missing', title: threadIdGone(id) ? THREAD_TASK_GONE : 'No thread has this id', extra: ' aria-disabled="true"' };
      const title = threadFound(id)?.title;
      return { title: title ? `Open thread: ${title}` : 'Open this thread' };
    },
  },
} satisfies Record<string, IdLinkKind>;

export type IdLinkKindName = keyof typeof ID_LINK_KINDS;
const KINDS = Object.entries(ID_LINK_KINDS) as Array<[IdLinkKindName, IdLinkKind]>;
/** Each kind's shape without the global flag: one test, no lastIndex carried between calls. */
const PROBES = new Map(KINDS.map(([kind, k]) => [kind, new RegExp(k.id.source)]));

/** The anchor for an id of `kind`; `label` is HTML (the markdown form's words), else the id. */
export function idAnchor(kind: IdLinkKindName, id: string, label?: string): string {
  const k: IdLinkKind = ID_LINK_KINDS[kind];
  const face = k.face(id);
  return `<a class="${k.cls}${face.cls ? ` ${face.cls}` : ''}" ${k.attr}="${id}" href="#" title="${escapeAttr(face.title)}"${face.extra ?? ''}>${label ?? id}</a>`;
}

/**
 * Which kinds a surface takes: all of them, or a few (the Board's page text takes letters only: its
 * frame opens no thread yet, and a link that opens nothing is worse than text).
 */
export type IdLinkKinds = readonly IdLinkKindName[] | undefined;
const takes = (only: IdLinkKinds, kind: IdLinkKindName, k: IdLinkKind) => (!only || only.includes(kind)) && k.on();

/** The id a link destination names (`letter:lt-…`, `thread:th-…`), for a kind that links now. */
export function idHref(href: string, only?: IdLinkKinds): { kind: IdLinkKindName; id: string } | null {
  for (const [kind, k] of KINDS) {
    // The destination's shape first: a link that names no id of this kind never reads whether the kind links.
    const m = k.href.exec(href);
    if (m && takes(only, kind, k)) return { kind, id: m[1]! };
  }
  return null;
}

/** The bare-id pass on rendered HTML: every id of a kind that links now becomes its anchor. */
export function linkAgentIds(html: string, only?: IdLinkKinds): string {
  // The cheap checks first (as the letter pass did alone): text with no id is returned before the split.
  // Whether a kind links now is asked last: a render with no id of that kind in it has not read the
  // switch, so the switch turning (Threads' setting arriving after the first rows) draws it for nothing.
  const kinds = KINDS.filter(([kind, k]) => html.includes(k.mark) && PROBES.get(kind)!.test(html) && takes(only, kind, k));
  if (!kinds.length) return html;
  const parts = splitHtml(html);
  const anchors = anchorRanges(html);
  let nextAnchor = 0;
  const inAnchor = (at: number): boolean => {
    while (nextAnchor < anchors.length && anchors[nextAnchor]![1] <= at) nextAnchor++;
    const a = anchors[nextAnchor];
    return !!a && a[0] <= at && at < a[1];
  };
  let noLinkDepth = 0;
  let changed = false;
  const out: string[] = [];
  for (const p of parts) {
    if (p.tag) {
      const name = TAG_NAME_RE.exec(p.s)?.[1]?.toLowerCase();
      if (name && NO_LINK_ELEMENTS.has(name)) {
        if (p.s.startsWith('</')) noLinkDepth = Math.max(0, noLinkDepth - 1);
        else if (!p.s.endsWith('/>')) noLinkDepth++;
      }
      out.push(p.s);
      continue;
    }
    if (noLinkDepth > 0 || inAnchor(p.at)) { out.push(p.s); continue; }
    let next = p.s;
    // The kinds' shapes never overlap (each starts with its own prefix), so one pass each is enough.
    for (const [kind, k] of kinds) {
      if (next.includes(k.mark)) next = next.replace(k.id, (id) => idAnchor(kind, id));
    }
    if (next !== p.s) changed = true;
    out.push(next);
  }
  return changed ? out.join('') : html;
}
