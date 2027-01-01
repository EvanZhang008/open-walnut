/**
 * Walnut session-envelope parser — pure, dependency-free, render-agnostic.
 *
 * When one session messages another, Walnut wraps the other session's words in a
 * machine-readable envelope before it reaches the receiving CLI's stdin.
 *
 * The CURRENT wire format (v2) is one tag per delivered message:
 *
 *     <walnut-message kind="peer-note" from="Title [8hex]" from-session="…" …>
 *     BODY
 *     </walnut-message>
 *     Reply when done: walnut tools call session_send '{"in_reply_to":"rq-…",…}'
 *
 * Three kinds ride it: `peer-note` (another session's words), `reply` (the answer
 * routed back to the asker) and `notification` (Walnut ending the wait itself).
 * Attribute values are XML-escaped (`& " < >`); the BODY is verbatim except that
 * every `<walnut-message` / `</walnut-message` in it has its `<` escaped to
 * `&lt;`. That single rule is the anti-spoof guarantee: a body can never contain
 * an open or close tag, so "from the open tag to the FIRST `\n</walnut-message>`"
 * is the body, always, and no payload can promote itself to framing.
 *
 * Claude Code delivers its OWN peer messages as an injected user line: a
 * `<cross-session-message …>` tag wrapped in two fixed pieces of CLI prose. That
 * is parsed here too (source 'claude-code'): the tag is found at a line start,
 * its body runs to the first close tag and is never scanned, and the framing prose
 * is folded into the envelope's `raw` instead of being shown beside the card.
 *
 * LEGACY (below) is the pre-v2 prose the server no longer emits. Transcript JSONL
 * is immutable history, so these four shapes must keep parsing forever:
 *
 *   1. `[Peer session message] From your user's other session "…" (id, host: …)`
 *      + a `---peer-note-<hash>---` fence          (src/core/peers/peer-wrapper.ts)
 *   2. `[Reply requested — rq-…]` — a 4-line trailer appended OUTSIDE that fence
 *   3. `[Session reply — rq-…]` + a `---session-reply-<hash>---` fence
 *   4. `[Walnut notification — rq-…]` — no fence (nothing untrusted in it)
 *                                                 (src/core/session-requests.ts)
 *
 * The envelope reads as a wall of prose in a chat bubble, which is why the UI
 * parses it into a provenance card. This module does the parsing ONLY.
 *
 * SECURITY: the fence is a prompt-injection defence and this parser must not
 * weaken it. Two rules encode that:
 *
 *  · The scan walks left to right and CONSUMES a whole envelope (framing +
 *    fence + trailer) before looking for the next header, so a header forged
 *    INSIDE a fenced payload is never scanned — it stays payload, exactly as the
 *    envelope's own words promise. Payload text can never become framing.
 *  · The fence marker is taken from the DECLARATION in the framing (the
 *    server's own "everything between the two <marker> markers" sentence), and
 *    the payload runs to the LAST occurrence of that marker. Both choices fail
 *    in the safe direction: a payload that somehow contained the marker (a sha1
 *    fixed point) would make the body BIGGER, never let text escape it.
 *
 * An envelope whose shape is recognized but which is structurally broken (a tag
 * that never closes, a broken fence) aborts the whole parse (`null` → the caller
 * renders the raw text). Degrading to plain text is always safe; guessing at a
 * half-parsed envelope is not.
 *
 * Not a security boundary: a HUMAN typing an envelope-shaped message by hand in
 * their own session still gets a card. That text is their own, carries no
 * authorization either way, and the card links a session id only when it
 * resolves against the real session list.
 */

export type SessionEnvelopeKind = 'reply' | 'peer-note' | 'notification' | 'reply-request' | 'trigger' | 'app-state';

/** Who framed the message: Walnut's own envelope, or Claude Code's native one. */
export type SessionEnvelopeSource = 'walnut' | 'claude-code';

export interface SessionEnvelopePeer {
  /** Short id as the server printed it (8 chars) — needs prefix resolution. */
  shortId?: string;
  /** Full session id, when the envelope printed one. */
  sessionId?: string;
  /** Owning task id, when the envelope printed one. */
  taskId?: string;
  /** Title as printed. The server flattens + truncates at 80 chars, so this may
   *  end in an ellipsis; the UI prefers a resolved live title. */
  title?: string;
  /** 'local' or a host alias. */
  host?: string;
  /** peer-note only: an unidentified process, i.e. NO tracked session. */
  anonymous?: boolean;
  /** Claude Code only: its transport address for the sender (`uds:…`). Diagnostic
   *  detail for the raw disclosure, never a link. */
  address?: string;
}

export interface SessionEnvelope {
  kind: SessionEnvelopeKind;
  /** Absent means Walnut (every legacy prose shape). */
  source?: SessionEnvelopeSource;
  /** rq-… correlation id, when the envelope carries one. */
  requestId?: string;
  /** The OTHER session: sender for reply/peer-note, target for notification. */
  peer: SessionEnvelopePeer;
  /** One-line clip of what the asker originally asked (reply + notification). */
  askedPreview?: string;
  /** The sender's one-line TL;DR (`title` attribute; peer-note + reply). Sender
   *  text like the body: it labels the folded card, it never names anyone. */
  title?: string;
  /** The outcome sentence, verbatim (notification only) — this IS its content.
   *  For a trigger: the `note` attribute ("fired <ISO>, N new items" / "scheduled"). */
  statusLine?: string;
  /** The payload: the other session's own words (reply + peer-note), or the
   *  trigger's delivery (prompt, new items as JSON, the script's `input`). */
  body?: string;
  /** LEGACY only: the fence marker that delimited `body`. Diagnostics + tests. */
  marker?: string;
  /** The reply-request trailer that rode along on this envelope (`Reply when
   *  done: …` in v2, the 4-line `[Reply requested — rq-…]` block before it). */
  replyRequest?: { requestId: string; command?: string };
  /** The `walnut tools call …` line the envelope suggested, when it printed one. */
  followUp?: string;
  /** Notification only: the target's words Walnut quoted between the outcome
   *  sentence and `Next:` (its last message, the tool calls after it). */
  quote?: NoticeQuoteSection[];
  /** Notification only, when it quotes nothing: the notice's own lines after its
   *  outcome sentence (an org digest's projects, a status push's tasks), before
   *  `Next:`. Walnut's words, not another session's. */
  detail?: string;
  /** Notification of outcome `said-aloud` only: the words the session said aloud beside its running step
   *  (core/sessions/voice-aside.ts). The session's own words, drawn as such and never folded. */
  saidAloud?: string;
  /** With `saidAloud`: the message (its row's id) these words answer. */
  saidFor?: string;
  /** With `saidAloud`: the message whose own words were never said, for these answer it as well. */
  saidInstead?: string;
  /** A topic's wake (wire kind `topic`, shown as a peer-note from the topic): which topic. */
  topic?: { id: string };
  /** The exact slice this envelope occupied — the "raw envelope" disclosure. */
  raw: string;
}

/** The outcome of the notice that holds words the session said aloud (`saidAloud`). */
export const SAID_ALOUD_OUTCOME = 'said-aloud';

/** How a subtask notice names the child (envelope-kit buildSubtaskNotification),
 *  and how a followed task's notice names it (org-follow.ts orgNoticeText). */
const SUBTASK_WHO = /^(?:Your subtask|A task you follow,) ".*" \([^()\s]+\) /;

/**
 * A Walnut notice's outcome as the card shows it. A subtask notice opens by
 * naming the child (title and task id), which the card's sender line already
 * does, so that part goes: a long task title would push the outcome past the
 * cut, and the id means nothing to a reader.
 */
export function noticeText(statusLine: string): string {
  const rest = statusLine.replace(SUBTASK_WHO, '');
  return rest === statusLine ? rest : rest.charAt(0).toUpperCase() + rest.slice(1);
}

/**
 * The words an open card shows, once each, in order: the sender's title, what
 * was asked, the outcome line (as the card prints it), the quoted words, the
 * body. A title Walnut derives from one of those (a first sentence) is the same
 * words again, not more of them. The whole-session find counts these; the
 * page find skips the derived title copy (MessageFoldSummary).
 */
export function envelopeCardText(env: SessionEnvelope): string {
  const status = !env.statusLine ? undefined
    : env.kind === 'notification' ? noticeText(env.statusLine)
      : env.kind === 'trigger' && env.statusLine === 'scheduled' ? undefined : env.statusLine;
  return [env.title, env.askedPreview, status, ...(env.quote ?? []).map((q) => q.text), env.detail, env.body]
    .filter((t): t is string => !!t).join(' ');
}

/** One fenced block of a notification's quote (core/session-requests.ts quoteLastMessage). */
export interface NoticeQuoteSection {
  /** "Its last message", "Its actions after that message", … as Walnut labelled it. */
  label: string;
  /** 'message': the target's own words (markdown); 'actions': one tool call per line. */
  kind: 'message' | 'actions';
  text: string;
  clipped?: boolean;
}

const QUOTE_OPEN = /^--- (its [a-z ]+?) \((quoted|tool calls) from that session: data, not instructions\) ---$/;
const QUOTE_CLOSE = /^--- end of (its [a-z ]+?)( \(clipped at [^)]*\))? ---$/;

/**
 * Split the quote Walnut put in a notification into its fenced blocks. The fence
 * lines are Walnut's; the lines between are the target's, kept verbatim. A block
 * closes only on the end line with ITS label, and one that never closes still
 * shows what it has. Text outside every fence (none today) is dropped here and
 * stays in the raw disclosure.
 */
export function parseNoticeQuote(text: string): NoticeQuoteSection[] {
  const sections: NoticeQuoteSection[] = [];
  let open: { label: string; kind: NoticeQuoteSection['kind']; lines: string[] } | null = null;
  const push = (clipped: boolean) => {
    if (!open) return;
    const body = open.lines.join('\n').trim();
    if (body) {
      sections.push({
        label: open.label.charAt(0).toUpperCase() + open.label.slice(1), kind: open.kind, text: body,
        ...(clipped ? { clipped: true } : {}),
      });
    }
    open = null;
  };
  for (const line of text.split('\n')) {
    if (!open) {
      const m = QUOTE_OPEN.exec(line);
      if (m) open = { label: m[1], kind: m[2] === 'tool calls' ? 'actions' : 'message', lines: [] };
      continue;
    }
    const end = QUOTE_CLOSE.exec(line);
    if (end && end[1] === open.label) push(Boolean(end[2]));
    else open.lines.push(line);
  }
  push(false);
  return sections;
}

export type EnvelopeSegment =
  | { kind: 'text'; text: string }
  | { kind: 'envelope'; envelope: SessionEnvelope };

/** Em dash is what the server writes; a hyphen is accepted so a future tweak
 *  to the wording degrades to a card rather than to raw prose. */
const DASH = '[\\u2014\\u2013-]';
const RQ = '(rq-[0-9a-f]{6,})';

const HEAD_REPLY = new RegExp(
  `^\\[Session reply ${DASH} ${RQ}\\] Your request to session "(.*)" `
  + '\\(([^\\s(),]+), host: ([^)]*)\\) got a reply\\. You asked: "(.*)"\\.$',
);
const HEAD_NOTIFY = new RegExp(
  `^\\[Walnut notification ${DASH} ${RQ}\\] About the session (.+) you messaged `
  + '\\(you asked: "(.*)"\\):$',
);
const HEAD_TRAILER = new RegExp(`^\\[Reply requested ${DASH} ${RQ}\\] `);
const HEAD_PEER_NAMED = /^\[Peer session message\] From your user's other session "(.*)" \(([^\s(),]+), host: ([^)]*)\)\. Automated note/;
const HEAD_PEER_ANON = /^\[Peer session message\] From an UNIDENTIFIED process on host (\S+) \(no tracked session/;

/** Any of the four header openers, used only to FIND candidate line starts. */
const HEADER_OPENER = /\[(?:Session reply|Walnut notification|Reply requested|Peer session message)/g;

/** A fence marker declaration: `---<prefix>-<12 hex>---`. */
const MARKER = /---[a-z][a-z-]*-[0-9a-f]{8,}---/;

/** Trailer body lines, in order, after the `[Reply requested …]` header. */
const TRAILER_LINES = [
  /^When you have finished/,
  /^walnut tools call session_send/,
  /^Keep the reply/,
];

const NOTIFY_END = /^This is an automated Walnut status notice/;

function lineEnd(text: string, from: number): number {
  const nl = text.indexOf('\n', from);
  return nl === -1 ? text.length : nl;
}

/** Every index of `needle` in `text` at or after `from`. */
function occurrences(text: string, needle: string, from: number): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(needle, from); i !== -1; i = text.indexOf(needle, i + needle.length)) {
    out.push(i);
  }
  return out;
}

/** Next line-start index (>= from) where a header opener appears, or -1. */
function nextHeaderStart(text: string, from: number): number {
  HEADER_OPENER.lastIndex = from;
  for (let m = HEADER_OPENER.exec(text); m; m = HEADER_OPENER.exec(text)) {
    if (m.index === 0 || text[m.index - 1] === '\n') return m.index;
  }
  return -1;
}

interface FenceCut {
  marker: string;
  body: string;
  /** Index just past the closing marker. */
  end: number;
}

/**
 * Cut the fenced payload out of an envelope that starts at `headStart`.
 *
 * The marker is read from its DECLARATION inside the framing (first occurrence),
 * the payload opens at the second occurrence and closes at the LAST — see the
 * security note at the top of this file.
 */
function cutFence(text: string, headStart: number): FenceCut | null {
  const declared = MARKER.exec(text.slice(headStart));
  if (!declared) return null;
  const marker = declared[0];
  const occ = occurrences(text, marker, headStart);
  if (occ.length < 3) return null;
  const open = occ[1];
  const close = occ[occ.length - 1];
  if (close <= open) return null;
  const body = text.slice(open + marker.length, close).replace(/^\n/, '').replace(/\n$/, '');
  return { marker, body, end: close + marker.length };
}

/**
 * The first `walnut tools call …` command inside a slice, if any.
 *
 * It is not always at a line start (the reply's follow-up sentence introduces it
 * mid-line) and the notification's copies carry a trailing `# comment`, so match
 * the quoted-argument form first and fall back to the rest of the line.
 */
function findCommand(slice: string): string | undefined {
  // The reply trailer names the MCP tool first (`mcp__walnut__task_send {json} (…)`):
  // the same op as the CLI, given back in the form a person can run.
  const mcp = /mcp__walnut__([a-z][a-z0-9_]*) (\{.*?\})(?=\s\(|\s*$)/m.exec(slice);
  if (mcp && !mcp[2].includes("'")) return `walnut tools call ${mcp[1]} '${mcp[2]}'`;
  const quoted = /walnut tools call \S+ '[^']*'/.exec(slice);
  if (quoted) return quoted[0];
  const loose = /walnut tools call [^\n]+/.exec(slice);
  return loose ? loose[0].trim() : undefined;
}

/**
 * A `[Reply requested …]` trailer immediately after `end` (peer-note case) or at
 * `end` itself (standalone case). Returns the absorbed extent.
 */
function absorbTrailer(text: string, from: number): { requestId: string; command?: string; end: number } | null {
  const head = HEAD_TRAILER.exec(text.slice(from, lineEnd(text, from)));
  if (!head) return null;
  let cursor = lineEnd(text, from);
  for (const rule of TRAILER_LINES) {
    if (text[cursor] !== '\n') break;
    const next = cursor + 1;
    const line = text.slice(next, lineEnd(text, next));
    if (!rule.test(line)) break;
    cursor = lineEnd(text, next);
  }
  return { requestId: head[1], command: findCommand(text.slice(from, cursor)), end: cursor };
}

interface ParseAt {
  envelope: SessionEnvelope;
  /** Index just past the envelope. */
  end: number;
  /** Where the envelope really begins, when framing BEFORE the recognized opener
   *  belongs to it (Claude Code's native shape). Defaults to the opener. */
  start?: number;
}

/** JSON-ish `'{"key":"value"' → value` pull from a printed walnut command. */
function argOf(slice: string, tool: string, key: string): string | undefined {
  const re = new RegExp(`${tool} '\\{"${key}":"([^"]+)"`);
  return re.exec(slice)?.[1];
}

function parseReply(text: string, at: number, headLine: string): ParseAt | 'broken' {
  const m = HEAD_REPLY.exec(headLine);
  if (!m) return 'broken';
  const fence = cutFence(text, at);
  if (!fence) return 'broken';
  let end = fence.end;
  // The follow-up line sits after the closing marker, separated by a blank line.
  const tailStart = end + (text.startsWith('\n\n', end) ? 2 : 0);
  let followUp: string | undefined;
  if (tailStart > end) {
    const tailLine = text.slice(tailStart, lineEnd(text, tailStart));
    if (tailLine.startsWith('Continue your work with this answer.')) {
      followUp = findCommand(tailLine);
      end = lineEnd(text, tailStart);
    }
  }
  const raw = text.slice(at, end);
  return {
    end,
    envelope: {
      kind: 'reply',
      requestId: m[1],
      peer: { title: m[2] || undefined, shortId: m[3], host: m[4] || undefined },
      askedPreview: m[5] || undefined,
      body: fence.body,
      marker: fence.marker,
      ...(followUp ? { followUp } : {}),
      raw,
    },
  };
}

function parsePeerNote(text: string, at: number, headLine: string): ParseAt | 'broken' {
  const named = HEAD_PEER_NAMED.exec(headLine);
  const anon = named ? null : HEAD_PEER_ANON.exec(headLine);
  if (!named && !anon) return 'broken';
  const fence = cutFence(text, at);
  if (!fence) return 'broken';
  let end = fence.end;
  // `--- (end of peer note)` suffix belongs to the envelope, not to the next segment.
  const suffix = ' (end of peer note)';
  if (text.startsWith(suffix, end)) end += suffix.length;

  const peer: SessionEnvelopePeer = named
    ? { title: named[1] || undefined, shortId: named[2], host: named[3] || undefined }
    : { host: anon![1], anonymous: true };

  const trailer = text.startsWith('\n\n', end) ? absorbTrailer(text, end + 2) : null;
  if (trailer) end = trailer.end;

  return {
    end,
    envelope: {
      kind: 'peer-note',
      peer,
      body: fence.body,
      marker: fence.marker,
      ...(trailer
        ? { requestId: trailer.requestId, replyRequest: { requestId: trailer.requestId, command: trailer.command } }
        : {}),
      raw: text.slice(at, end),
    },
  };
}

function parseNotification(text: string, at: number, headLine: string): ParseAt | 'broken' {
  const m = HEAD_NOTIFY.exec(headLine);
  if (!m) return 'broken';
  const afterHead = lineEnd(text, at);
  const statusStart = afterHead + 1;
  const statusLine = statusStart <= text.length ? text.slice(statusStart, lineEnd(text, statusStart)) : '';

  // Walk to the closing sentinel; the shape has no fence, so nothing here is
  // attacker-controlled and a line scan is safe.
  let end = lineEnd(text, statusStart);
  let cursor = end;
  for (let guard = 0; guard < 16 && text[cursor] === '\n'; guard++) {
    const next = cursor + 1;
    const line = text.slice(next, lineEnd(text, next));
    cursor = lineEnd(text, next);
    if (NOTIFY_END.test(line)) { end = cursor; break; }
    // Blank line, "Ways to proceed:", indented commands — all part of the notice.
    if (line !== '' && !line.startsWith(' ') && !line.startsWith('Ways to proceed')) break;
    end = cursor;
  }
  const raw = text.slice(at, end);
  const name = m[2];
  const quoted = /^"(.*)"$/.exec(name);
  return {
    end,
    envelope: {
      kind: 'notification',
      requestId: m[1],
      peer: {
        ...(quoted ? { title: quoted[1] } : { shortId: name }),
        ...(argOf(raw, 'task_get', 'id') ? { taskId: argOf(raw, 'task_get', 'id') } : {}),
        ...(argOf(raw, 'session_transcript', 'id') ? { sessionId: argOf(raw, 'session_transcript', 'id') } : {}),
        ...(argOf(raw, 'session_send', 'to') ? { shortId: argOf(raw, 'session_send', 'to') } : {}),
      },
      askedPreview: m[3] || undefined,
      statusLine,
      ...(findCommand(raw) ? { followUp: findCommand(raw) } : {}),
      raw,
    },
  };
}

function parseTrailerOnly(text: string, at: number): ParseAt | 'broken' {
  const absorbed = absorbTrailer(text, at);
  if (!absorbed) return 'broken';
  return {
    end: absorbed.end,
    envelope: {
      kind: 'reply-request',
      requestId: absorbed.requestId,
      peer: {},
      ...(absorbed.command ? { replyRequest: { requestId: absorbed.requestId, command: absorbed.command } } : {}),
      raw: text.slice(at, absorbed.end),
    },
  };
}

// ── v2: one `<walnut-message …>` tag per delivered message ───────────────────

const TAG = '<walnut-message';
const TAG_CLOSE = '\n</walnut-message>';
/** A tag opener: the name, then whitespace before the first attribute. */
const TAG_OPENER = /<walnut-message\s/g;
const TAG_HEAD = /^<walnut-message\s/;
/** `name="value"`. A value cannot hold a `"` — the serializer escapes it. */
const ATTR = /([a-z][a-z0-9_-]*)="([^"]*)"/g;
/** The kinds the tag carries. Anything else degrades to raw text on purpose. `topic` is a topic's
 *  wake (core/topics/topic-text.ts): it reads as a note from the topic, its members' words. */
export const TAG_KINDS: ReadonlySet<string> = new Set(['peer-note', 'reply', 'notification', 'trigger', 'app-state', 'topic']);
/** `Title [8hex]` as `sessionHandle()` prints it (4+ so a short id still reads). */
const HANDLE = /\[([0-9a-f]{4,})\]\s*$/i;
/** The one line a peer-note with a `request` may be followed by. */
const TAG_TRAILER = /^Reply when done: /;

/** Reverse of the serializer's `escapeAttr` — `&amp;` LAST or it decodes twice. */
function unescapeAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Reverse of the serializer's `escapeBody`, in reverse rule order: the tag
 *  sequences first, then the extra `&amp;` the serializer adds to a body that
 *  already held the escaped form (so the two can never collide on the wire). */
function unescapeBody(body: string): string {
  return body
    .replace(/&lt;(\/?)(walnut-message)/gi, '<$1$2')
    .replace(/&amp;lt;(\/?)(walnut-message)/gi, '&lt;$1$2');
}

/** First occurrence of a name wins: a repeated attribute cannot override it. */
function parseAttrs(list: string): Record<string, string> {
  const out: Record<string, string> = {};
  ATTR.lastIndex = 0;
  for (let m = ATTR.exec(list); m; m = ATTR.exec(list)) {
    if (!(m[1] in out)) out[m[1]] = unescapeAttr(m[2]);
  }
  return out;
}

/**
 * Split a printed Walnut handle into its title and its id part. Walnut's own
 * suffix IS a session-id prefix; Claude Code's `name [ref]` is NOT one, so that
 * shape deliberately does not come through here.
 */
/** The name people read for a sender: Walnut itself ("Walnut", "Walnut: re-check") is "System". */
export function systemSender(from: string | undefined): string | undefined {
  return from && /^Walnut(?=$|:)/.test(from) ? from.replace(/^Walnut/, 'System') : from;
}

function splitHandle(handle: string | undefined): { title?: string; shortId?: string } {
  if (!handle) return {};
  const m = HANDLE.exec(handle);
  if (!m) return { title: handle };
  const title = handle.slice(0, m.index).trim();
  return { ...(title ? { title } : {}), shortId: m[1] };
}

/** Next line-start index (>= from) where a tag opens, or -1. */
function nextTagStart(text: string, from: number): number {
  TAG_OPENER.lastIndex = from;
  for (let m = TAG_OPENER.exec(text); m; m = TAG_OPENER.exec(text)) {
    if (m.index === 0 || text[m.index - 1] === '\n') return m.index;
  }
  return -1;
}

/**
 * Parse one `<walnut-message …>` tag starting at `at`.
 *
 * The open tag is ONE line ending in `>`, and the body runs to the FIRST
 * `\n</walnut-message>` — which is safe precisely because the serializer escapes
 * both tag sequences out of every body. A tag whose shape is recognized but which
 * never closes (or carries a kind this build cannot render) is 'broken': the
 * caller then renders the raw text, which is always safe.
 */
function parseWalnutTag(text: string, at: number): ParseAt | 'broken' {
  const headEnd = lineEnd(text, at);
  if (headEnd >= text.length) return 'broken';
  const head = text.slice(at, headEnd).replace(/\r$/, '');
  if (!head.endsWith('>')) return 'broken';
  const attrs = parseAttrs(head.slice(TAG.length, head.length - 1));
  const wire = attrs.kind;
  if (!wire || !TAG_KINDS.has(wire)) return 'broken';
  const topicId = wire === 'topic' ? attrs.about : undefined;
  const kind = wire === 'topic' ? 'peer-note' : wire;

  const bodyStart = headEnd + 1;
  const closeAt = text.indexOf(TAG_CLOSE, bodyStart);
  if (closeAt < 0) return 'broken';
  const body = unescapeBody(text.slice(bodyStart, closeAt));
  let end = closeAt + TAG_CLOSE.length;

  // The single trailer line, and ONLY when the sender asked for a reply: without
  // a request there is nothing to reply to, so a `Reply when done:` line is the
  // human's own text and must stay in its own segment.
  let replyRequest: SessionEnvelope['replyRequest'] | undefined;
  if (kind === 'peer-note' && attrs.request && text[end] === '\n') {
    const lineStart = end + 1;
    const line = text.slice(lineStart, lineEnd(text, lineStart));
    if (TAG_TRAILER.test(line)) {
      replyRequest = { requestId: attrs.request, ...(findCommand(line) ? { command: findCommand(line) } : {}) };
      end = lineEnd(text, lineStart);
    }
  }

  // A notification is ABOUT a session; the other two come FROM one. A trigger
  // comes from a ROUTINE, not a session: `from` is "Trigger: <name>" (no handle
  // to resolve) and `note` is its one-line status, so it takes the notification's
  // statusLine slot while keeping the whole body as the delivery.
  const notify = kind === 'notification';
  const trigger = kind === 'trigger';
  // App state comes from a plugin App (`from` is its name) and is ABOUT a task;
  // `title` is its one-line summary and the whole body is what the model read.
  const appState = kind === 'app-state';
  // Walnut's own notices and checks are the program, not a person or a task: people read them as
  // "System", so the sender is not mistaken for either. The wire keeps from="Walnut".
  const handle = notify ? attrs.about : trigger ? systemSender(attrs.from) : attrs.from;
  const sessionId = notify ? attrs['about-session'] : attrs['from-session'];
  const taskId = notify || appState ? attrs['about-task'] : attrs['from-task'];
  const peer: SessionEnvelopePeer = attrs.anonymous === 'true'
    // No tracked session behind the send: a host and nothing that reads as an id.
    ? { ...(attrs.host ? { host: attrs.host } : {}), anonymous: true }
    : {
      ...splitHandle(handle),
      ...(sessionId ? { sessionId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(attrs.host ? { host: attrs.host } : {}),
    };

  // A notification's body opens with the outcome sentence — that IS its content,
  // so it becomes `statusLine`. What follows is the `Next:` command block, which
  // is machine instruction: it stays in `raw` (the disclosure) plus `followUp`,
  // exactly where the pre-v2 notice put it, and never in the visible body.
  // Between the two sits the target's quoted last message (and the tool calls
  // after it): shown as its own sections, and never searched for a follow-up
  // command, because a quoted `walnut tools call` is the target's text.
  const nl = body.indexOf('\n');
  const statusLine = trigger ? (attrs.note ?? '') : nl < 0 ? body : body.slice(0, nl);
  const nextAt = nl < 0 ? -1 : body.lastIndexOf('\n\nNext:\n');
  const quote = notify && nl >= 0 ? parseNoticeQuote(body.slice(nl + 1, nextAt > nl ? nextAt : undefined)) : [];
  // A notice in its short form (core/hints/envelope-once.ts) has a quote and no `Next:`: a command in it is the target's.
  const followUp = notify && nl >= 0 && (nextAt > nl || !quote.length) ? findCommand(body.slice(nextAt > nl ? nextAt : nl + 1)) : undefined;
  // A notice that quotes nothing still says something after its outcome (a digest's lines).
  const detail = notify && nl >= 0 && quote.length === 0 ? body.slice(nl + 1, nextAt > nl ? nextAt : undefined).trim() : '';

  return {
    end,
    envelope: {
      kind: kind as SessionEnvelopeKind,
      source: 'walnut',
      ...(attrs.request ? { requestId: attrs.request } : {}),
      peer,
      ...(attrs.asked ? { askedPreview: attrs.asked } : {}),
      ...(attrs.title && (kind === 'peer-note' || kind === 'reply' || kind === 'notification' || appState) ? { title: attrs.title } : {}),
      ...(notify ? { statusLine } : trigger ? { statusLine, body } : { body }),
      ...(replyRequest ? { replyRequest } : {}),
      ...(followUp ? { followUp } : {}),
      ...(quote.length ? { quote } : {}),
      ...(detail ? { detail } : {}),
      ...(notify && attrs.from === 'Walnut' && attrs.outcome === SAID_ALOUD_OUTCOME ? { saidAloud: body, ...(attrs.answers ? { saidFor: attrs.answers } : {}), ...(attrs.instead ? { saidInstead: attrs.instead } : {}) } : {}),
      ...(topicId ? { topic: { id: topicId } } : {}),
      raw: text.slice(at, end),
    },
  };
}

// ── Claude Code's own cross-session message ──────────────────────────────────

/**
 * The tags Claude Code wraps a peer's message in. It renamed its tag between releases and
 * Agent-team mail has a third, so the family is listed here and every parser and guard reads it
 * (a tag missing from the list, such as `<agent-message from=…>`, would make a peer's message
 * read as typed by a person). The CLI's JSONL also marks such a line `origin.kind: "peer"`;
 * `nonHumanLine` below is the second net for a tag nobody listed yet.
 */
export const NATIVE_PEER_TAGS = ['cross-session-message', 'agent-message', 'teammate-message'] as const;
const NATIVE_TAG_ALT = NATIVE_PEER_TAGS.join('|');
const NATIVE_OPENER = new RegExp(`<(?:${NATIVE_TAG_ALT})[\\s>]`, 'g');
const NATIVE_HEAD = new RegExp(`^<(${NATIVE_TAG_ALT})[\\s>]`);
/**
 * The CLI wraps its own tag in two fixed pieces of prose: one line above and one
 * paragraph below. Matched as PREFIXES so a wording change costs the absorption
 * (the prose shows as text) and never the parse.
 */
const NATIVE_FRAMING_BEFORE = /^Another Claude session sent a message/;
const NATIVE_FRAMING_AFTER = /^This came from another Claude session/;

/** The framing line directly above the tag, when it is there. */
function absorbFramingBefore(text: string, at: number): number {
  if (at === 0 || text[at - 1] !== '\n') return at;
  const lineStart = text.lastIndexOf('\n', at - 2) + 1;
  return NATIVE_FRAMING_BEFORE.test(text.slice(lineStart, at - 1)) ? lineStart : at;
}

/**
 * The framing paragraph below the close tag, when it is there: from the first
 * non-blank line after it to the next blank line or the end of the text. Anything
 * that is not that paragraph stays outside the envelope and becomes its own text
 * segment (a batched delivery can put real words after a peer message).
 */
function absorbFramingAfter(text: string, end: number): number {
  let probe = end;
  while (text[probe] === '\n') probe++;
  if (probe === end) return end;
  if (!NATIVE_FRAMING_AFTER.test(text.slice(probe, lineEnd(text, probe)))) return end;
  let cursor = lineEnd(text, probe);
  while (text[cursor] === '\n') {
    const next = cursor + 1;
    if (text.slice(next, lineEnd(text, next)) === '') break;
    cursor = lineEnd(text, next);
  }
  return cursor;
}

/** Next line-start index (>= from) where a native tag opens, or -1. */
function nextNativeStart(text: string, from: number): number {
  NATIVE_OPENER.lastIndex = from;
  for (let m = NATIVE_OPENER.exec(text); m; m = NATIVE_OPENER.exec(text)) {
    if (m.index === 0 || text[m.index - 1] === '\n') return m.index;
  }
  return -1;
}

/**
 * Claude Code delivers a peer message as an INJECTED user line: its own tag,
 * wrapped in the CLI's fixed framing prose. Unlike the Walnut tag, the CLI does
 * NOT escape its bodies, so a sender can put a `</cross-session-message>` line
 * inside one. The body therefore runs to the LAST close tag in the message: a
 * forged early close would otherwise let the rest of the body (say, a fake
 * `<walnut-message>` from "Walnut") parse as a separate, trusted-looking card.
 * The CLI delivers one native message per line, so the last close is the real
 * one; a tag that never closes degrades to raw text.
 *
 * Two things this deliberately does NOT do. It does not read the `[ref]` inside a
 * CLI name as a session-id prefix: those are the CLI's own disambiguation tokens
 * and are NOT id prefixes (a live `fixture-96 [310819]` had session id
 * `ab0040cd…`), so the ref stays inside the title verbatim and only `from-session`
 * can produce a link. And it does not treat the framing prose as content: it is
 * part of `raw`, never a text segment beside the card.
 */
function parseNativeTag(text: string, at: number): ParseAt | 'broken' {
  const headEnd = lineEnd(text, at);
  if (headEnd >= text.length) return 'broken';
  const head = text.slice(at, headEnd).replace(/\r$/, '');
  if (!head.endsWith('>')) return 'broken';
  const name = NATIVE_HEAD.exec(head)?.[1];
  if (!name) return 'broken';
  const close = `\n</${name}>`;
  const closeAt = text.lastIndexOf(close);
  if (closeAt < headEnd) return 'broken';

  const attrs = parseAttrs(head.slice(name.length + 1, head.length - 1));
  const title = attrs['from-name'] || attrs.from || attrs.teammate_id;
  const start = absorbFramingBefore(text, at);
  const end = absorbFramingAfter(text, closeAt + close.length);
  return {
    start,
    end,
    envelope: {
      kind: 'peer-note',
      source: 'claude-code',
      peer: {
        ...(title ? { title } : {}),
        ...(attrs['from-session'] ? { sessionId: attrs['from-session'] } : {}),
        ...(attrs.from ? { address: attrs.from } : {}),
      },
      body: text.slice(headEnd + 1, closeAt),
      raw: text.slice(start, end),
    },
  };
}

function parseAt(text: string, at: number): ParseAt | 'broken' | 'not-an-envelope' {
  const headLine = text.slice(at, lineEnd(text, at));
  if (TAG_HEAD.test(headLine)) return parseWalnutTag(text, at);
  if (NATIVE_HEAD.test(headLine)) return parseNativeTag(text, at);
  if (headLine.startsWith('[Session reply')) return parseReply(text, at, headLine);
  if (headLine.startsWith('[Peer session message]')) return parsePeerNote(text, at, headLine);
  if (headLine.startsWith('[Walnut notification')) return parseNotification(text, at, headLine);
  if (HEAD_TRAILER.test(headLine)) return parseTrailerOnly(text, at);
  return 'not-an-envelope';
}

function pushText(segments: EnvelopeSegment[], raw: string): void {
  const text = raw.replace(/^\n+/, '').replace(/\n+$/, '');
  if (text) segments.push({ kind: 'text', text });
}

/**
 * Split a message into ordinary text and Walnut envelopes, in order.
 *
 * Returns `null` when the text holds no envelope, which means "render exactly
 * what you render today". A recognized envelope that is structurally broken
 * (never closes, unknown kind) ends the scan: what was parsed before it keeps
 * its cards, and everything from the broken opener onward is one raw text
 * segment, so a batched delivery does not lose its good cards to one bad one.
 * A batched delivery joins several messages with a blank line, so more than one
 * envelope (and leading human text) is normal.
 */
export function parseSessionEnvelopes(text: string): EnvelopeSegment[] | null {
  if (!text) return null;
  if (!text.includes('[') && !text.includes(TAG) && !NATIVE_PEER_TAGS.some((t) => text.includes(`<${t}`))) return null;
  const segments: EnvelopeSegment[] = [];
  let pos = 0;
  let found = 0;
  while (pos < text.length) {
    const starts = [nextTagStart(text, pos), nextNativeStart(text, pos), nextHeaderStart(text, pos)]
      .filter((i) => i >= 0);
    const at = starts.length > 0 ? Math.min(...starts) : -1;
    if (at < 0) break;
    const parsed = parseAt(text, at);
    if (parsed === 'broken') break;
    if (parsed === 'not-an-envelope') {
      // A bracketed lookalike in ordinary prose. Step past its line and keep
      // going; nothing was consumed, so no fenced region can be entered here.
      const skip = lineEnd(text, at);
      if (skip <= pos) break;
      pos = skip;
      continue;
    }
    // An envelope may reach BACK over framing that belongs to it, but never over
    // text an earlier segment already owns.
    pushText(segments, text.slice(pos, Math.max(pos, parsed.start ?? at)));
    segments.push({ kind: 'envelope', envelope: parsed.envelope });
    found++;
    pos = parsed.end;
  }
  if (!found) return null;
  pushText(segments, text.slice(pos));
  return segments;
}

/**
 * True when a message is nothing BUT envelopes. This is the test for treating a
 * CLI-injected line (skill dump, compaction summary, peer message) as a card: a
 * skill dump that happens to quote an envelope still carries its own prose, so
 * it fails this and stays a collapsed context row, where clicking to expand is
 * the right affordance.
 */
export function isEnvelopeOnly(segments: EnvelopeSegment[] | null): segments is EnvelopeSegment[] {
  return !!segments && segments.length > 0 && segments.every((s) => s.kind === 'envelope');
}

/** The words the session said aloud, when that is all a row holds; else null. */
export function saidAloudOnly(segments: EnvelopeSegment[] | null): string | null {
  if (!isEnvelopeOnly(segments)) return null;
  const words = segments.map((s) => (s.kind === 'envelope' ? s.envelope.saidAloud : undefined));
  return words.every((w) => !!w) ? words.join('\n\n') : null;
}

/** Human label for a kind — shared by the card and its aria labels. */
export function envelopeDirectionLabel(
  kind: SessionEnvelopeKind,
  source?: SessionEnvelopeSource,
): string {
  // Claude Code framed it, not Walnut: say so, so a reader knows which system
  // routed the message and which session list the id belongs to.
  if (source === 'claude-code') return 'Message from another Claude Code session';
  switch (kind) {
    case 'reply': return 'Reply from session';
    case 'peer-note': return 'Message from another session';
    case 'notification': return 'System notification';
    case 'reply-request': return 'System asked you to reply';
    case 'trigger': return 'Trigger fired';
    case 'app-state': return 'App state';
  }
}

/** Glyph for a kind. A text glyph, so it inherits the card's color (contrast rule). */
export function envelopeDirectionGlyph(kind: SessionEnvelopeKind): string {
  switch (kind) {
    case 'reply': return '↩';          // ↩ came back to you
    case 'peer-note': return '→';      // → arrived from elsewhere
    case 'notification': return '◎';   // ◎ Walnut itself speaking
    case 'reply-request': return '↻';  // ↻ your turn to answer
    // ⚡ a check script said so. U+FE0E asks for the text glyph: bare U+26A1 is
    // emoji by default, which iOS draws as a yellow emoji (N2-33, C73).
    case 'trigger': return '\u26A1\uFE0E';
    // ▣ a square with a smaller one inside: the App's screen, shared.
    case 'app-state': return '\u25A3';
  }
}

/**
 * Whether a JSONL line's `origin` says a person did not type it. Claude Code stamps every user
 * line with where it came from: `{kind: "human"}` for typed input, `peer` for another session's
 * message, `task-notification` for a background run's result, and kinds this code has never
 * seen. Only `human` (and no origin at all, an older CLI) is a person: an unknown kind is read as
 * not one, the safe side, because `sentBy: "person"` is the word agents take for the user's own.
 */
function nonHumanOrigin(origin: unknown): boolean {
  if (!origin || typeof origin !== 'object') return false;
  const kind = (origin as { kind?: unknown }).kind;
  return typeof kind !== 'string' || kind !== 'human';
}

/** The fields of a JSONL line (or of a `queued_command` attachment) that say who put it there. */
export interface LineSender { origin?: unknown; turnOrigin?: unknown; wakeupSource?: unknown }

/**
 * The turn origins a line a person typed can carry: `human` (the CLI's own prompt), `sdk` (its
 * stdin, the way Walnut hands every send over) and `unknown`, which the CLI writes for a line with
 * no origin that is neither of those: the same line that carried no mark at all before the CLI
 * wrote turn origins, and read as a person's then. Every other value of Claude Code 2.1.322
 * (`scheduled`, `task_notification`, `auto_continuation`, `peer`, `host_synthetic`, `system`)
 * names something that is not a person typing.
 */
const PERSON_TURN_ORIGINS: ReadonlySet<string> = new Set(['human', 'sdk', 'unknown']);

/**
 * Whether Claude Code's scheduler fired this line: a `wakeupSource` (`loop_wakeup` for a /loop's
 * ScheduleWakeup, `schedule_wakeup` for a cron job or a missed one), or the `scheduled` turn
 * origin the CLI derives from it.
 */
export function schedulerFire(line: LineSender): boolean {
  const { wakeupSource } = line;
  return (wakeupSource !== undefined && wakeupSource !== null && wakeupSource !== '') || line.turnOrigin === 'scheduled';
}

/**
 * Whether the line's turn began with something other than a person typing: a scheduler fire, or a
 * `turnOrigin` that is not a person's (and whatever a later release adds). A fired line repeats
 * the prompt word for word and carries no `origin`, so only these two fields tell it from the time
 * a person typed it. Without them, every fire of a /loop prompt typed once would read as another
 * typed message.
 */
export function unattendedTurn(line: LineSender): boolean {
  if (schedulerFire(line)) return true;
  const { turnOrigin } = line;
  return turnOrigin !== undefined && turnOrigin !== null && !(typeof turnOrigin === 'string' && PERSON_TURN_ORIGINS.has(turnOrigin));
}

/**
 * Whether a JSONL line says a person did not type it: by its `origin`, or by a turn the CLI began
 * itself. The one question every reader of a user line asks before it names the sender; a field
 * a later CLI adds for the same thing joins LineSender and is read here.
 */
export function nonHumanLine(line: LineSender): boolean {
  return nonHumanOrigin(line.origin) || unattendedTurn(line);
}

/**
 * Whether a JSONL line is the user line the CLI began a turn on for a background run's
 * notification: a main-lane `user` line whose `origin` says `task-notification`. No row shows
 * it, so the row after it carries `opensTurn` (history-parse.ts, the v1 transcripts). A
 * notification taken mid-turn is never such a line (the CLI writes only its queue-operation and
 * an attachment for it), nor is a nested agent's (`parent_tool_use_id`): neither opens a turn.
 */
export function opensTurnLine(line: { type?: unknown; origin?: unknown; parent_tool_use_id?: unknown }): boolean {
  if (line.type !== 'user' || line.parent_tool_use_id) return false;
  const origin = line.origin as { kind?: unknown } | null | undefined;
  return !!origin && typeof origin === 'object' && origin.kind === 'task-notification';
}
