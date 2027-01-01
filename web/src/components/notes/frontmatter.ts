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

/** A new id as the server makes one (generateNoteId, src/core/parse-frontmatter.ts). */
export const mintNoteId = (): string => `n_${Date.now().toString(36)}${Array.from({ length: 3 }, () => Math.floor(Math.random() * 36).toString(36)).join('')}`;

/** Notes the server gives no id, it goes by their path (noteIdFromPath, src/core/notes/vault-files.ts). */
export const hasPathId = (path: string): boolean => /^(?:projects\/[^/]+\/)?(?:memory|skills)\//.test(path) || path.replace(/(?:\.md)?$/i, '').toLowerCase() === 'global-notes';

const PLAIN = String.raw`[\p{L}\p{N}](?:(?!: |:$| #)[^\p{C}\p{Zl}\p{Zp}])*`;
const SCALAR = String.raw`(?:${PLAIN}|"[^"\\\p{C}\p{Zl}\p{Zp}]*" *|'[^'\p{C}\p{Zl}\p{Zp}]*' *)`;
const WORD = String.raw`[\p{L}\p{N}][\p{L}\p{N} _./-]*`;
const KEY_LINE = new RegExp(String.raw`^([a-z][a-z0-9_-]{0,99}):(?: +(?:${SCALAR}|\[ *(?:${WORD}(?:, *${WORD})*)?\] *)?)?$`, 'u');
const ITEM_LINE = new RegExp(`^( {0,8})- +${SCALAR}$`, 'u');

/**
 * Is the block one the server reads as frontmatter for certain? It finds the id in a block only when all of it is
 * YAML, and gives a note a new id on every save when it is not. So: `key: value` lines and no other, a value with
 * nothing in it that YAML may read another way, a list of such values, a remark. Each key once, and none of them
 * `id`, which is not the person's to give. In doubt it is no such block, and stays text that both views show.
 */
export function isPlainBlock(block: string): boolean {
  const lines = block.split(/\r?\n/).slice(1); // the last is '', or the fence of a block that ends the note
  if (lines.at(-1) === '') lines.pop();
  lines.pop();
  const keys = new Set<string>();
  /** How far the list under the key above is indented; null where no list can be. */
  let indent: number | 'any' | null = null;
  for (const line of lines) {
    if (/^#[^\p{C}\p{Zl}\p{Zp}]*$/u.test(line)) continue;
    const item = ITEM_LINE.exec(line);
    if (item) {
      if (indent === null || (indent !== 'any' && indent !== item[1].length)) return false;
      indent = item[1].length;
      continue;
    }
    const key = KEY_LINE.exec(line)?.[1];
    if (key === undefined || key === 'id' || keys.has(key)) return false;
    keys.add(key);
    indent = /: *$/.test(line) ? 'any' : null;
  }
  return keys.size > 0;
}

/**
 * The note's bytes with `body` as its text, where the raw view may have typed a block at the top of it. A note with no
 * frontmatter but the id the server gave it shows none there, so that block is its frontmatter, and the id goes into it,
 * as the server puts it there on the first save: with the id's own block before it its title and tags would be text.
 * Only a block that is frontmatter for certain (isPlainBlock), and not when the note as it was read (`read`) had one
 * in its text already. Any other stays text under the note's own id.
 *
 * With no `frontmatter` a block at the top of the file is its frontmatter, whatever is in it, and neither view shows it
 * once the note is opened again. Where that is text, `asText` puts something above it: the id of a note that gets
 * one, which the server would put into the block otherwise, or a blank line (belowBlankLine).
 */
export function joinTyped(frontmatter: string, body: string, read: string | null, asText?: (body: string) => string): string {
  const block = splitFrontmatter(body).frontmatter;
  if (!block) return joinFrontmatter(frontmatter, body);
  const plain = isPlainBlock(block);
  if (!frontmatter) return plain || !asText ? body : asText(body);
  const stays = !plain || !isOnlyId(frontmatter) || read === null || splitFrontmatter(splitFrontmatter(read).body).frontmatter !== '';
  return stays ? frontmatter + body : stampNoteId(body, noteIdOf(frontmatter)!);
}

/** For a note that goes by its path, and so has no id to be put above its text. */
export const belowBlankLine = (body: string): string => `${/^---\r/.test(body) ? '\r\n' : '\n'}${body}`;

/** `text` under `id` where it has nothing but an id of its own: the server gave the note that one meanwhile. */
export function underId(text: string, id: string): string {
  const { frontmatter, body } = splitFrontmatter(text);
  return isOnlyId(frontmatter) ? stampNoteId('', id) + body : text;
}

/** The other way round: the block the raw view typed stays in the text, and the id alone is what the view does not show. */
export function splitTyped(raw: string): SplitNote {
  const id = noteIdOf(raw);
  return { frontmatter: id === null ? '' : stampNoteId('', id), body: withoutNoteId(raw) };
}
