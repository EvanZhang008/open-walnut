/**
 * Save the raw view's text when no rendered editor can take it (MarkdownEditorPanel flushRaw).
 *
 * The text is the body only, so it goes out with the frontmatter and the hash of a fresh read.
 * `seed` is the body it was typed on: a note that changed since is merged. When it cannot be, or the
 * note changes between the read and the save (409), or the save does not land, the text is held and
 * shown, with its banner, when the note is opened: nothing goes over a newer note.
 */
import { keepSaving } from '@/api/keep-saving';
import { WriteSuperseded } from '@/api/write-retry';
import { holdDepartedText } from '@/hooks/useNoteGone';
import { splitFrontmatter, joinFrontmatter } from './frontmatter';
import { mergeOver } from './unsaved-words';
import type { RawFlushIO } from './MarkdownEditorPanel';

export async function flushRawNote(io: RawFlushIO, path: string, body: string, seed: string | null = null): Promise<void> {
  // What the text is held with: the note's own frontmatter, and the version it was typed on, once read.
  let frontmatter = '';
  let hash: string | null = null;
  const hold = () => holdDepartedText(io.notePath ?? path, {
    md: joinFrontmatter(frontmatter, body), base: seed === null ? null : joinFrontmatter(frontmatter, seed), hash, stillThere: true,
  });
  try {
    const landed = await keepSaving(`raw-note:${path}`, body, 'Notes', async () => {
      if (!io.splitFrontmatter) { await io.save(path, body); return true; }
      const { content: onDisk, contentHash } = await io.read(path);
      const now = splitFrontmatter(onDisk);
      frontmatter = now.frontmatter;
      if (seed === null || now.body === seed) hash = contentHash ?? null;
      const merge = seed === null || now.body === seed ? null : mergeOver(seed, [], body, now.body);
      if (merge && !merge.ok) return false;
      await io.save(path, joinFrontmatter(frontmatter, merge ? merge.merged : body), contentHash);
      return true;
    });
    if (!landed) hold();
  } catch (err) {
    if (!(err instanceof WriteSuperseded)) hold(); // superseded: a newer text of this buffer is on its way
  }
}
