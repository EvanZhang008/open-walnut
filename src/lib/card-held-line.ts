/**
 * A reply's end line while it still streams in, as the chat's cards read it (2026-12-14, QA: for about 2 s a reply
 * with no opening line drew its words as plain words while its card line arrived, then the same words jumped into
 * a card). The line is held as the line written so far: its attributes written whole, closed there. Once that line
 * reads as a card line of a thread (the shared parser says so: known attributes, a known state, a thread id) and
 * what is still being written can go on to one (a start of a known attribute's name, of a known state), the words
 * above are that thread's card from then on, not closed yet (web/src/components/sessions/chat-cards.tsx
 * chatCardsWhileWritten). A line that cannot read so far holds nothing: its words stay plain words, so a line that
 * closes unreadable (an unknown attribute, state="finished", state="needs" with no ask) never put them in a card
 * that jumps back (review rawline r1 M1). Pure, shared with the web client; the phone ports it
 * (tests/fixtures/hidden-lines/no-card-lines.json `held`).
 */
import { CARD_ALIASES, CARD_ATTRIBUTE, CARD_ATTRIBUTES, CARD_NAMED_THREAD, CARD_STATES, CARD_TAG_NAME, SAID_STATE, cardSpans } from './card-tag.js';
import { openingsAlone } from './card-open-inline.js';

const HEAD = `<${CARD_TAG_NAME}`;
const NAMES: readonly string[] = [...CARD_ATTRIBUTES, ...Object.keys(CARD_ALIASES)];
const STATES: readonly string[] = [...CARD_STATES, SAID_STATE];
/** What may follow the attributes written whole: a name being written, its `=`, its value being written; or the close. */
const REST = /^(?:\s+([a-z_]*)(?:(=)(?:"([^"]*))?)?|\s*\/?)$/u;

/** A tag still written (from its head on), closed after its attributes written whole; null when what follows them can go on to no card line. Pure. */
function lineSoFar(span: string): string | null {
  const from = span.indexOf(HEAD) + HEAD.length;
  const body = span.slice(from);
  const attribute = new RegExp(CARD_ATTRIBUTE); // the parser's own pattern, with a place of its own
  let at = 0;
  for (;;) {
    attribute.lastIndex = at;
    if (!attribute.exec(body)) break;
    at = attribute.lastIndex;
  }
  const rest = REST.exec(body.slice(at));
  if (!rest) return null;
  const [, name = '', equals, value] = rest;
  if ((name || equals) && !(equals ? NAMES.includes(name) : NAMES.some((n) => n.startsWith(name)))) return null;
  if (value !== undefined && (CARD_ALIASES[name] ?? name) === 'state' && !STATES.some((s) => s.startsWith(value))) return null;
  return `${span.slice(0, from + at)}/>`;
}

/** The reply with its end line still written read as that line so far (lineSoFar), and the thread it names; null when none applies. */
export function heldEndLine(raw: string): { text: string; thread: string } | null {
  const lines = openingsAlone(raw).text.split('\n');
  const open = cardSpans(lines).find((s) => s.open);
  if (!open) return null;
  const line = lineSoFar(lines.slice(open.start).join('\n'));
  const thread = line ? CARD_NAMED_THREAD.exec(line)?.[1] : undefined;
  if (!line || !thread) return null;
  return { text: [...lines.slice(0, open.start), line].join('\n'), thread };
}
