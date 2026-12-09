/**
 * A search result's snippet as plain words (N26): search snippets carry the note or message source
 * (markdown marks, wiki links, highlight tags, entities, line breaks), which a result row would
 * print as punctuation. Every search screen's rows read it: the phone search layer and the Home
 * task panel's thread hits.
 */
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

export function plainSnippet(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/```[a-z]*\n?/gi, ' ')
    .replace(/<\/?[a-z][^<>]{0,200}>/gi, '')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e: string) => ENTITIES[e] ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a: string, b?: string) => b ?? a)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|\*|`|~~)/g, '')
    // `_word_` emphasis; an identifier's own underscores (snake_case) stay.
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}
