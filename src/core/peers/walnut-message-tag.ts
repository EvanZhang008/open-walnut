/**
 * Walnut envelope v2: the ONE place a `<walnut-message …>` tag is serialized.
 *
 * Every delivery that carries something other than the human's own words into a
 * CLI's stdin (another session's note, a routed reply, a Walnut status notice)
 * is one tag: attributes carry the provenance, the body carries the words.
 *
 * Anti-spoof rule, and the reason the body is escaped at all: a body can never
 * contain `<walnut-message` or `</walnut-message`, so "from the open tag to the
 * FIRST `\n</walnut-message>`" is always the whole body. Text inside a body can
 * therefore never become framing, which is the same guarantee the old sha1
 * fence bought with three sentences of prose per message.
 */

import { createEnvelopeKit } from './envelope-kit.js';

/**
 * The serializer itself lives in envelope-kit.ts, one factory the server and the
 * host daemons both run, so an envelope a daemon builds while the server is away
 * is byte-identical to one the server builds.
 */
const kit = createEnvelopeKit();

export type WalnutMessageAttrName =
  | 'from' | 'from-session' | 'from-task' | 'host' | 'title'
  | 'about' | 'about-session' | 'about-task'
  | 'request' | 'asked' | 'outcome' | 'closed-by' | 'anonymous' | 'note' | 'answers' | 'instead';
export type WalnutMessageAttrs = Partial<Record<WalnutMessageAttrName, string | undefined>>;
/** `topic`: a topic's wake (core/topics/topic-text.ts), built on the server only (the daemons never write one). */
export type WalnutMessageKind = 'peer-note' | 'reply' | 'notification' | 'trigger' | 'topic';

const TAG = 'walnut-message';

/** XML attribute rules, plus: any whitespace run becomes one space, trimmed. */
export const escapeAttr: (value: string) => string = kit.escapeAttr;

/** Only the leading `<` of the two tag sequences is touched; a body is
 *  otherwise verbatim, INCLUDING the tag name's original case (rewriting it
 *  would edit the sender's words, and would not round-trip). A body that
 *  already holds the escaped form gets one more `&amp;` so the two never
 *  collide on the wire: without that, "&lt;walnut-message" typed by a sender
 *  would decode into a real tag on the reader's side. */
export const escapeBody: (body: string) => string = kit.escapeBody;

/**
 * escapeBody's two rules for any other tag Walnut frames text with (a topic's `<topic-line>`,
 * core/topics/topic-text.ts): text can then never open or close that tag. `tag` is a fixed name of
 * letters and dashes. `escapeTagIn(x, 'walnut-message') === escapeBody(x)`.
 */
export function escapeTagIn(text: string, tag: string): string {
  const name = tag.replace(/[^a-z-]/gi, '');
  return text
    .replace(new RegExp(`&lt;(\\/?)(${name})`, 'gi'), '&amp;lt;$1$2')
    .replace(new RegExp(`<(\\/?)(${name})`, 'gi'), '&lt;$1$2');
}

/** Exact inverse of escapeBody (reverse order of its two rules). */
export function unescapeBody(body: string): string {
  return body
    .replace(/&lt;(\/?)(walnut-message)/gi, '<$1$2')
    .replace(/&amp;lt;(\/?)(walnut-message)/gi, '&lt;$1$2');
}

function unescapeAttr(value: string): string {
  // &amp; LAST, or an escaped "&amp;lt;" would decode twice.
  return value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * `Title [8hex]` exactly as envelopes and `session_list` print it, and exactly
 * what `session_send`'s `to` accepts back. The title is flattened and capped
 * BEFORE the id suffix, so a long or multi-line title can never push the id off
 * the line it identifies. No title → just `[8hex]`.
 */
export const sessionHandle: (title: string | null | undefined, sessionId: string | null | undefined) => string =
  kit.sessionHandle;

/** A message's one-line title as its envelope prints it: flattened, and capped. */
export const messageTitle: (title: string | null | undefined) => string = kit.messageTitle;

export function buildWalnutMessage(input: {
  kind: WalnutMessageKind;
  attrs?: WalnutMessageAttrs;
  body: string;
}): string {
  // The kit's kind list is the daemons' (envelope-kit.ts); a server-only kind serializes the same way.
  return kit.buildWalnutMessage(input as Parameters<typeof kit.buildWalnutMessage>[0]);
}

/**
 * A note of Walnut's own that asks nothing, as a notice the timeline folds in front of a message
 * (outcome `status` is on lib/history-walnut-riders.ts RIDER_NOTICE_OUTCOMES and rides, never wakes:
 * sessions/wake-policy.ts). For words Walnut puts in front of or after another envelope, which would
 * otherwise read as the user's.
 */
export function buildWalnutNote(body: string): string {
  return buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'status', note: 'a note from Walnut, not a work request' }, body });
}

/**
 * Add `add` to the body of the LAST envelope in `text`: before its closing "Next:" list when it has
 * one, else just before its close tag. Escaped like any body, so the added words can never close the
 * envelope early. Null when `text` ends in no envelope: the caller must frame `add` itself, because
 * words placed beside an envelope read as the user's (2026-11-22: a status line after a completion
 * notice with no "Next:" list was stored after the close tag and read `sentBy: "person"`).
 */
export function addToEnvelopeBody(text: string, add: string): string | null {
  const close = text.lastIndexOf(CLOSE_TAG);
  if (close === -1 || text.slice(close + CLOSE_TAG.length).trim()) return null;
  const open = text.lastIndexOf(`<${TAG} `, close);
  if (open === -1) return null;
  const body = escapeBody(add);
  const next = text.lastIndexOf('\n\nNext:\n', close);
  if (next > open) return `${text.slice(0, next)}\n\n${body}${text.slice(next)}`;
  return `${text.slice(0, close)}\n\n${body}${text.slice(close)}`;
}

export interface ParsedWalnutMessage {
  kind: string;
  attrs: Record<string, string>;
  body: string;
  /** The exact slice the envelope occupied, open tag through close tag. */
  raw: string;
}

const OPEN_TAG = new RegExp(`<${TAG}((?:\\s+[a-z-]+="[^"]*")*)\\s*>\\n`, 'i');
const CLOSE_TAG = `\n</${TAG}>`;

/**
 * Read back the FIRST envelope in `text`, this serializer's own inverse, used
 * to prove a body cannot open or close a tag. The chat's provenance card has
 * its own parser (it also understands the pre-v2 prose shapes); this one exists
 * so the server can check its own round trip.
 */
export function parseWalnutMessage(text: string): ParsedWalnutMessage | null {
  const open = OPEN_TAG.exec(text);
  if (!open) return null;
  const bodyStart = open.index + open[0].length;
  const closeAt = text.indexOf(CLOSE_TAG, bodyStart);
  if (closeAt === -1) return null;
  const attrs: Record<string, string> = {};
  for (const m of (open[1] ?? '').matchAll(/([a-z-]+)="([^"]*)"/g)) {
    attrs[m[1]] = unescapeAttr(m[2]);
  }
  return {
    kind: attrs.kind ?? '',
    attrs,
    body: unescapeBody(text.slice(bodyStart, closeAt)),
    raw: text.slice(open.index, closeAt + CLOSE_TAG.length),
  };
}

/** Every envelope in `text`, in order (parseWalnutMessage read again past each one), and the text
 *  outside them, which is someone's own words when it is more than whitespace. */
export function parseWalnutMessages(text: string): { envelopes: ParsedWalnutMessage[]; outside: string } {
  const envelopes: ParsedWalnutMessage[] = [];
  let outside = '';
  let rest = text;
  for (let found = parseWalnutMessage(rest); found; found = parseWalnutMessage(rest)) {
    const at = rest.indexOf(found.raw);
    outside += rest.slice(0, at);
    envelopes.push(found);
    rest = rest.slice(at + found.raw.length);
  }
  return { envelopes, outside: outside + rest };
}

/** Where one envelope stands in a text: its tag line, its body, and its attributes as written (escaped). */
export interface EnvelopeSpan {
  start: number;
  /** Just past the `>` that ends the opening tag. */
  headEnd: number;
  bodyStart: number;
  bodyEnd: number;
  /** Just past the close tag. */
  end: number;
  attrs: Record<string, string>;
}

const HEAD = new RegExp(`^<${TAG}(?:\\s+[a-z][a-z0-9-]*="[^"]*")*\\s*>$`);

/**
 * Every envelope that opens a line of `text`, with its offsets, so a part of one can be written again
 * in place (hints/envelope-once.ts, sessions/notice-content-once.ts). An escaped tag in a body, and a
 * tag quoted inside a line, are no envelopes.
 */
export function envelopeSpans(text: string): EnvelopeSpan[] {
  const out: EnvelopeSpan[] = [];
  for (let at = text.indexOf(`<${TAG} `); at !== -1;) {
    const lineEnd = text.indexOf('\n', at);
    if (lineEnd === -1) break;
    const head = text.slice(at, lineEnd);
    const close = (at === 0 || text[at - 1] === '\n') && HEAD.test(head) ? text.indexOf(CLOSE_TAG, lineEnd) : -1;
    if (close === -1) { at = text.indexOf(`<${TAG} `, at + 1); continue; }
    const attrs: Record<string, string> = {};
    for (const m of head.matchAll(/([a-z][a-z0-9-]*)="([^"]*)"/g)) if (!(m[1] in attrs)) attrs[m[1]] = m[2];
    const end = close + CLOSE_TAG.length;
    out.push({ start: at, headEnd: lineEnd, bodyStart: lineEnd + 1, bodyEnd: Math.max(close, lineEnd + 1), end, attrs });
    at = text.indexOf(`<${TAG} `, end);
  }
  return out;
}

/** A peer note Walnut framed around a line no task wrote (sessions/send-frame.ts: hooks, nudges, wake clocks). */
export function isWalnutFrame(from: string | undefined): boolean {
  return /^Walnut \(/.test(from ?? '');
}
