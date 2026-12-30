/**
 * What a new session is told of the task's transcript file (engine-switch-io.ts writeTaskTranscript).
 * One sentence for every text that names the file: "from the very start" is said only of a file
 * that goes back to it, and a file that does not says what it lacks and where that is. A session
 * told it holds the whole record never looks for the rest.
 */

/** A file's size as a person says it: 1.6 GB, 34 MB, 800 KB. */
export function fileSizeText(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/**
 * `text` (the context an earlier switch carried) without that switch's claim of a full transcript:
 * the file this switch writes covers every session of the task, and the older one lies on a host
 * the task left, or was written when the claim was made without a look (before `gaps`).
 */
export function withoutFullTranscriptClaim(text: string): string {
  return text.replace(/The full transcript, from the very start, is at [^;\n]*; read it \(newest part first\) when you need something older\. ?/g, '');
}

/** The line naming the transcript file at `path`; `gaps`: what it does not hold, one phrase each. */
export function transcriptPointer(path: string, gaps: readonly string[] | undefined): string {
  const file = `is at ${path} (long tool results are shortened in it); read it (newest part first) when you need something older.`;
  return gaps?.length
    ? `The transcript ${file} It is not the whole record: ${gaps.join('; ')}.`
    : `The full transcript, from the very start, ${file}`;
}
