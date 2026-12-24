/**
 * Save the raw view's text when no rendered editor can take it (MarkdownEditorPanel flushRaw).
 *
 * The text is the body only, so it goes out with the frontmatter and the hash of a fresh read.
 * When the note changed between the two (409), or the server never answered within the limit, it is
 * held and shown, with its banner, when the note is opened: nothing goes over a newer note.
 */
import { keepSaving } from '@/api/keep-saving';
import { WriteSuperseded, writeRetryable } from '@/api/write-retry';
import { holdDepartedText } from '@/hooks/useNoteGone';
import { splitFrontmatter, joinFrontmatter } from './frontmatter';
import type { RawFlushIO } from './MarkdownEditorPanel';

export async function flushRawNote(io: RawFlushIO, path: string, body: string): Promise<void> {
  try {
    await keepSaving(`raw-note:${path}`, body, 'Notes', async () => {
      if (!io.splitFrontmatter) { await io.save(path, body); return; }
      const { content: onDisk, contentHash } = await io.read(path);
      const { frontmatter } = splitFrontmatter(onDisk);
      await io.save(path, joinFrontmatter(frontmatter, body), contentHash);
    });
  } catch (err) {
    if (err instanceof WriteSuperseded) return; // a newer text of this buffer is on its way
    if (writeRetryable(err) || (err as { status?: unknown } | null)?.status === 409) {
      holdDepartedText(io.notePath ?? path, { md: body, base: null, hash: null, stillThere: true });
      return;
    }
    // Last resort: save the body as-is rather than drop the edit.
    try { await io.save(path, body); } catch { /* surfaced via save status next edit */ }
  }
}
