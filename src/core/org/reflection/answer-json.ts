/**
 * The JSON object a model answered with, for every reader of the reflection's calls: from the first `{` to the brace
 * that closes it, braces inside strings left alone, so what stands after it (prose, a stray `}`) costs nothing.
 * 2026-12-23, a run with a real model: 3 of 16 judge answers ended in one brace too many; read up to the last `}` they
 * were no JSON, and the user's angry messages they judged were marked done with no lesson and no word in the record.
 * An answer cut off before it closes is given whole from its first brace, for the readers that take what is complete.
 */
export function answerObject(raw: string): string {
  const from = raw.indexOf('{');
  if (from < 0) return '';
  let depth = 0;
  let inString = false;
  for (let i = from; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) { if (ch === '\\') i++; else if (ch === '"') inString = false; continue; }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return raw.slice(from, i + 1);
  }
  const to = raw.lastIndexOf('}');
  return to < from ? '' : raw.slice(from, to + 1);
}
