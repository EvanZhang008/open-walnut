/**
 * The cached-history line, as one clean sentence (N2-22). The reason comes
 * from the server in these shapes: "Reconnecting to <host>", "<host> did not
 * answer in time" or "<host> is not answering" (the link is up, the host was
 * slow or paused its reads), or a sentence of its own
 * ("Can't reach <host> right now."), and was pasted into "(...). Reconnecting..."
 * with its own punctuation, doubling both. A host whose link is up is not being
 * reconnected to: its line says the read goes again instead.
 */
export function staleBannerText(reason: string): string {
  const r = reason.trim().replace(/[\s.\u2026]+$/u, '');
  if (!r) return 'Showing cached history. Reconnecting...';
  if (/^reconnecting\b/i.test(r)) return `Showing cached history. ${r}...`;
  if (/\b(?:did not answer in time|is not answering)$/i.test(r)) return `Showing cached history. ${r}. Trying again...`;
  return `Showing cached history. ${r}. Reconnecting...`;
}
