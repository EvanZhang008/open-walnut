/**
 * What a node keeps in its own notes: its MEMORY.md and the notes of its memory folder, never the ones Walnut writes
 * there. Walnut tells a node to keep a long quote of the user's in its MEMORY.md and to say the rule in its own words
 * (guidance-tidy.ts tellQuotedOver); a line it moved that way is kept, not lost (2026-12-27: a lead did so, and five
 * minutes later the check of what a rewrite dropped put the old line back beside the new one).
 */
import { normalizeForQuote } from './judge.js';

/** The text of them, normalized as a quote is compared; '' when none can be read: nothing counts as kept there. */
export async function ownNotesText(nodeId: string): Promise<string> {
  const [{ countsAsNote, listMemoryFiles, readMemoryFile }, { readNodeMemory }] = await Promise.all([import('../../sessions/memory-folder.js'), import('../../artifacts/node-memory.js')]);
  const names = (await listMemoryFiles(nodeId).catch(() => [])).filter((f) => countsAsNote(f) && !f.shared).map((f) => f.name);
  const texts = await Promise.all(names.map((n) => readMemoryFile(nodeId, n).then((f) => f.text, () => '')));
  return normalizeForQuote([(await readNodeMemory(nodeId).catch(() => undefined))?.text ?? '', ...texts].join('\n'));
}
