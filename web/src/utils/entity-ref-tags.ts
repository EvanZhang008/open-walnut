/**
 * Client-side builders and parser for the entity-ref pill markup — the mirror of
 * the server's src/utils/entity-refs.ts. Keep the two in sync: an emitter on
 * either side must produce byte-identical tags, because the same regex shape
 * reads them back on both.
 *
 * Escaping contract (from the server's taskRefTag): inside an attribute only `"`
 * is escaped, to `&quot;`. Nothing else is touched — the value is XML-ish markup
 * that the render pipeline HTML-escapes for real when it emits the anchor, so
 * escaping `&`/`<` here would double-escape it there.
 *
 * A project has no separate identifier: its NAME is its identity, so a project
 * ref carries the name in `id` and keeps the attribute shape identical to the
 * other two kinds. One shape means one regex, one extractor.
 *
 * PURE MODULE — no React, no DOM, no import from markdown.ts (which pulls in
 * marked/dompurify). It has to load in a bare node test. (The entity-label store
 * it tells of a source's name is dependency-free too.)
 */
import { noteLinkFactRead, noteLinkFactsChanged } from '../stores/entity-label-store';

/** Escape a value for attribute context — `"` only, per the server's contract. */
function escAttr(s: string): string {
  return s.replace(/"/g, '&quot;');
}

/** Undo escAttr when a label leaves attribute context. */
function decodeAttr(s: string): string {
  return s.replace(/&quot;/g, '"');
}

/** Build a `<task-ref/>` tag. */
export function taskRefTag(id: string, label: string): string {
  return `<task-ref id="${escAttr(id)}" label="${escAttr(label)}"/>`;
}

/** Build a `<session-ref/>` tag — same contract as taskRefTag. */
export function sessionRefTag(id: string, label: string): string {
  return `<session-ref id="${escAttr(id)}" label="${escAttr(label)}"/>`;
}

/**
 * Build a `<project-ref/>` tag. `name` IS the identity, so it lands in `id`; the
 * label defaults to the name because a project pill has nothing else to show
 * (unlike a task, whose id is opaque and whose title is the label).
 */
export function projectRefTag(name: string, label?: string): string {
  return `<project-ref id="${escAttr(name)}" label="${escAttr(label ?? name)}"/>`;
}

/**
 * Build a `<source-ref/>` tag for a row picked from an "@" source: `id` is
 * `<source id>:<the source's ref>`. Mirror of the server's sourceRefTag.
 */
export function sourceRefTag(sourceId: string, ref: string, label: string): string {
  return `<source-ref id="${escAttr(`${sourceId}:${ref}`)}" label="${escAttr(label)}"/>`;
}

/** The source a `<source-ref/>` id names (`slack:user:U1` → `slack`). */
export function sourceOfRefId(id: string): string {
  const i = id.indexOf(':');
  return i > 0 ? id.slice(0, i) : id;
}

const sourceLabels = new Map<string, string>();
/** A source's name as a render reads it (stores/entity-label-store.ts LabelReads). */
const sourceKey = (sourceId: string) => `source:${sourceId}`;

/**
 * The server's source list arrived (stores/source-search.ts): its tab labels name the sources.
 * A pill drawn before it came shows a name made from the id: the rows that read that source's
 * name are told, so they draw the label without waiting for something else to draw them.
 */
export function rememberSourceLabels(list: ReadonlyArray<{ id: string; label: string }>): void {
  const changed: string[] = [];
  for (const s of list) {
    const label = s.label?.trim();
    if (!s.id || !label || sourceLabels.get(s.id) === label) continue;
    sourceLabels.set(s.id, label);
    changed.push(sourceKey(s.id));
  }
  if (changed.length) noteLinkFactsChanged(changed);
}

/** The sources' names forgotten (a test's start: nobody is told, the label store's own reset tells every reader). */
export function resetSourceLabelsForTesting(): void {
  sourceLabels.clear();
}

/**
 * The name a reference shows for its source: its tab label ("Slack", "Notes"), or, before
 * the source list has loaded (a draft restored at startup) or for a source since removed,
 * one made from the id (`team-chat` → `Team chat`). Every surface, the composer's token,
 * the sent pill, asks here, so they never disagree.
 */
export function sourceDisplayName(sourceId: string): string {
  noteLinkFactRead(sourceKey(sourceId));
  const known = sourceLabels.get(sourceId);
  if (known) return known;
  const words = sourceId.replace(/[-_.]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Source';
}

export type EntityRefKind = 'task' | 'session' | 'project' | 'source';

/** One tag occurrence: its kind, attributes, and `[start, end)` span in the text. */
export interface EntityRefMatch {
  kind: EntityRefKind;
  id: string;
  /** Decoded (`&quot;` → `"`). Absent when the tag carried no label attribute. */
  label?: string;
  start: number;
  end: number;
}

// Module-private: a shared `g`-flag regex is a lastIndex footgun for any consumer
// using .test()/.exec(). Only matchAll (which clones per spec) reads it.
const ENTITY_REF_RE = /<(task|session|project|source)-ref\s+id="([^"]*)"(?:\s+label="([^"]*)")?\s*\/?>/g;

/**
 * Every ref tag in `text`, in document order, with the span each one occupies.
 *
 * The span is what makes this usable for editing rather than only rendering: a
 * composer can replace a pill in place, and a highlighter can decorate it,
 * without re-deriving positions from a second scan that could disagree.
 */
export function extractEntityRefs(text: string): EntityRefMatch[] {
  const out: EntityRefMatch[] = [];
  // matchAll clones the regex per spec, so the shared g-flag instance is safe.
  for (const m of text.matchAll(ENTITY_REF_RE)) {
    const start = m.index ?? 0;
    const kind = m[1] as EntityRefKind;
    const ref: EntityRefMatch = {
      kind,
      // A task/session id is opaque and never carries a quote; a project's id
      // IS its display name, so it must come back decoded like a label does.
      // A source ref's id embeds the source's own handle, which may carry a quote.
      id: kind === 'project' || kind === 'source' ? decodeAttr(m[2] ?? '') : (m[2] ?? ''),
      start,
      end: start + m[0].length,
    };
    if (m[3] !== undefined) ref.label = decodeAttr(m[3]);
    out.push(ref);
  }
  return out;
}
