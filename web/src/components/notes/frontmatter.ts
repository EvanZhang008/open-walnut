/**
 * Frontmatter split/join for the notes editor (FE side).
 *
 * The notes-v2 backend stamps a stable `id:` (and may carry other YAML keys —
 * tags, created, etc.) in a leading `---\n…\n---` frontmatter block. That block
 * is METADATA, not prose: it must never reach the TipTap surface, or it renders
 * as a stray `---` divider + an `id:` heading and — worse — gets re-serialized
 * into the BODY on the next autosave, after which the server stamps a *fresh* id
 * on top (doubled fence + leaked id + a changed identity that breaks backlinks).
 *
 * So the editor edits the BODY only. We keep the original frontmatter block
 * verbatim and re-prepend it byte-for-byte on save, so:
 *   - the user never sees/edits the metadata,
 *   - the saved bytes are `frontmatter + editedBody` (round-trip byte-clean),
 *   - the server sees the existing `id:` and leaves it untouched (no re-stamp).
 *
 * The regex mirrors the backend `parseFrontmatter` (parse-frontmatter.ts) exactly
 * so the FE/BE split is identical and `contentHash` stays in agreement.
 */

// Leading `---\n … \n---` block (with the optional trailing newline). Identical
// to the backend FRONTMATTER_RE; `frontmatter` keeps the fences + trailing EOL,
// `body` is everything after — so `frontmatter + body === original` verbatim.
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

export interface SplitNote {
  /** Verbatim leading frontmatter block incl. fences + trailing EOL, or '' if none. */
  frontmatter: string;
  /** Markdown body WITHOUT the frontmatter block (what the editor edits). */
  body: string;
}

/**
 * Split raw note bytes into `{ frontmatter, body }`. When there is no leading
 * frontmatter block, `frontmatter` is '' and `body` is the whole input. Never
 * throws; concatenating the two halves always reproduces the input byte-for-byte.
 */
export function splitFrontmatter(raw: string): SplitNote {
  const match = FRONTMATTER_RE.exec(raw);
  if (!match) return { frontmatter: '', body: raw };
  const frontmatter = match[0];
  return { frontmatter, body: raw.slice(frontmatter.length) };
}

/**
 * Re-attach a preserved frontmatter block to an edited body. Inverse of
 * `splitFrontmatter`. If `frontmatter` is empty, the body is returned unchanged
 * (the backend will stamp a fresh id on first save, as designed).
 */
export function joinFrontmatter(frontmatter: string, body: string): string {
  return frontmatter ? frontmatter + body : body;
}

/** The id the server gave the note (its frontmatter's `id:` line), which stays with it under any name; null when it has none yet. */
export function noteIdOf(raw: string): string | null {
  return /^id:[ \t]*["']?([^"'\s]+)["']?[ \t]*\r?$/m.exec(splitFrontmatter(raw).frontmatter)?.[1] ?? null;
}

/** The note's bytes without the `id:` line the server stamps on a save: the same text compares equal before and after. */
export function withoutNoteId(raw: string): string {
  const { frontmatter, body } = splitFrontmatter(raw);
  const rest = frontmatter.replace(/^id:[^\n]*\n/m, '');
  return /^---\r?\n---/.test(rest) ? body : rest + body;
}

/** The note's bytes as the server writes them when they name no id: a line in the first block, else a block of its own (stampId, src/core/parse-frontmatter.ts). */
export function stampNoteId(raw: string, id: string): string {
  const { frontmatter, body } = splitFrontmatter(raw);
  if (!frontmatter) return `---\nid: ${id}\n---\n${raw}`;
  const eol = frontmatter.includes('\r\n') ? '\r\n' : '\n';
  const inner = frontmatter.replace(/^---\r?\n/, '').replace(/\r?\n---[ \t]*(?:\r?\n)?$/, '');
  return `---${eol}id: ${id}${inner ? eol + inner : ''}${eol}---${eol}${body}`;
}

/** An id made from the note's path (pathNoteId, src/core/notes/vault-files.ts): the server never writes it in the file. */
export const isPathNoteId = (id: string): boolean => /^n_w[0-9a-f]{14}$/.test(id);

/** A block with the id the server gives a note, and nothing else. */
export const isOnlyId = (frontmatter: string): boolean => { const id = noteIdOf(frontmatter); return id !== null && frontmatter === stampNoteId('', id); };

/** `key: value` in the line right under the first `---`. The editor puts a blank line under a rule, so nobody wrote this in the rendered view. */
const TYPED_BLOCK_RE = /^---\r?\n(?:#[^\n]*\n)*["']?\w[\w. -]*["']?:(?=\s)/;

/**
 * `body` with its frontmatter, where the raw view may have typed one: a note with no frontmatter but the id the
 * server gave it shows none there, so a block typed at the top of its text is its frontmatter, and the id goes into
 * it, as the server puts it there on the first save. A note has one block: with the id's own put before it the typed
 * one is text, and its title and tags are gone. Not when the note as last written (`written`) has such a block in
 * its text already: that stays what it is.
 */
export function joinTyped(frontmatter: string, body: string, written: string | null): string {
  if (!TYPED_BLOCK_RE.test(body) || !isOnlyId(frontmatter)
    || written === null || TYPED_BLOCK_RE.test(splitFrontmatter(written).body)) return joinFrontmatter(frontmatter, body);
  const block = splitFrontmatter(body).frontmatter;
  if (!block) return joinFrontmatter(frontmatter, body);
  return noteIdOf(block) === null ? stampNoteId(body, noteIdOf(frontmatter)!) : body;
}

/** The other way round: the block the raw view typed stays in the text, and the id alone is what the view does not show. */
export function splitTyped(raw: string): SplitNote {
  const id = noteIdOf(raw);
  return { frontmatter: id === null ? '' : stampNoteId('', id), body: withoutNoteId(raw) };
}
