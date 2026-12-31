/**
 * The lines the old session of a switch or a move had in its input and never read. A line written into
 * a live CLI waits in that process's own queue, which ends with it. Walnut's queue keeps its own rows
 * until the CLI took them, but a host writes some lines itself (a task_send between two sessions of that
 * host, a trigger's fire, the phone's words by the host's direct path): those are on no queue, so once
 * the CLI is stopped only its transcript says they came. Read there once the stop is confirmed, they join
 * the switch's rows (its transit), and go where those go: to the new session, or back when it fails.
 *
 * Judged from the CLI's own log of its input (`queue-operation`), never from the parsed history's
 * `queued`: that is a display flag, gone once anything is written after the line, such as the marker a
 * stopped turn leaves. Beside it, the host's own mark of each line it wrote (`walnut-injected` in the
 * session's stream file, made before the line's last byte goes in): it holds the words, so a line with a
 * picture, which the CLI logs with no words at all, goes on too, and so does one the CLI was stopped
 * before it logged. A picture that is a file of the old host is brought here with it.
 *
 * 2026-12-30: a message written 0.3 s before a move stopped the old CLI was answered "queued" and
 * reached neither session.
 */
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import type { EngineSwitchState, SessionRecord } from '../types.js';
import type { QueuedMessage } from '../session-queue-store.js';
import { log } from '../../logging/index.js';
import { queuedCommandText } from '../history-parse.js';
import { typedUserText } from '../../lib/history-injected-banner.js';
import { everyAttachmentBlock, IMAGES_ATTACHED_LINE } from '../../lib/attachment-headers.js';
import { nonHumanLine, type LineSender } from '../../lib/history-session-envelope.js';
import { transcriptSentBy } from './transcript-sent-by.js';
import { isSwitchStop } from './switch-stop.js';

interface RawLine extends LineSender {
  type?: string; timestamp?: string; operation?: string; content?: unknown;
  message?: { content?: unknown };
  attachment?: { type?: string; prompt?: unknown };
}
/** `raw`: the line as it was written, which a row of Walnut's own queue is found by; `text`: what is sent again. */
export interface UnreadLine { at: string; raw: string; text: string; sentBy: 'person' | 'agent'; ids: string[]; /** The words of each of its marks (`ids`). */ marked: string[] }
/** The host's own note of a line it wrote. `ordered`: made inside that write, so never after the CLI's log of it. */
export interface WrittenMark { at: number; id: string; text: string; ordered: boolean }

/** How the id of a row made of an unread line starts. */
const UNREAD_ROW_ID = 'qm-unread-';
/** How much of the transcript's end is read: what waits in a CLI's input is among its newest lines. */
const TAIL_BYTES = 4 * 1024 * 1024;
/** The marks of one write are made in one go, and its line is logged right after. */
const ONE_WRITE_MS = 5;
/** The largest picture brought from the old host (what a person may send, image.save). */
const MAX_PICTURE_BYTES = 15 * 1024 * 1024;
const PICTURE_TYPE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** The switch's time is this server's clock, the transcript's its host's. */
const CLOCK_SLACK_MS = 5_000;

const textOf = (content: unknown): string => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((b) => ((b as { type?: string })?.type === 'text' ? String((b as { text?: unknown }).text ?? '') : '')).filter(Boolean).join('\n') : '');
/** An attachment's path line by its file's name: the host's copy of a file lies elsewhere than the file the sender's words name (outbound-attachments.ts). */
const byName = (text: string): string => (text.includes('- /') ? text.replace(/^- \/(?:.*\/)?([^/\n]+?)(?: \(could not be copied to this host: .*\))?\r?$/gm, '- $1') : text).trim();
/** Whether `inside` is `text`, or whole lines of it: one line of the transcript joins several sends. */
const holds = (text: string, inside: string): boolean => !!inside.trim() && `\n${byName(text)}\n`.includes(`\n${byName(inside)}\n`);

/** The marks in a stream file's lines, oldest first, each message's newest. */
export function writtenMarks(stream: string): WrittenMark[] {
  const byId = new Map<string, WrittenMark>();
  for (const l of stream.split('\n')) {
    if (!l.includes('"walnut-injected"')) continue;
    try {
      const r = JSON.parse(l) as RawLine & { subtype?: string; walnutMessageId?: unknown; walnutDelivery?: unknown };
      const text = textOf(r.message?.content);
      if (r.subtype !== 'walnut-injected' || typeof r.walnutMessageId !== 'string' || !text.trim() || !r.timestamp) continue;
      byId.set(r.walnutMessageId, { at: Date.parse(r.timestamp), id: r.walnutMessageId, text, ordered: r.walnutDelivery === 'ordered' });
    } catch { /* a torn line */ }
  }
  return [...byId.values()].sort((a, b) => a.at - b.at);
}

/**
 * The lines written into the CLI and never given to the model, oldest first: their words are in no later
 * prompt, and no turn began on them. Not one from before `after` (a person's Stop dropped it), nor one the
 * CLI's input had moved past (a later one was read): the process it waited in ended long ago. One the CLI
 * was told to drop counts only when that was at `cutAt` or later: the switch dropped it with the turn it
 * stopped. `marks`: what the host wrote. `lost`: when each line came whose words are nowhere (a picture's
 * line is logged without any, and an older host's server left no mark).
 */
export function unreadLines(lines: readonly RawLine[], o: { after?: number; cutAt?: number; marks?: readonly WrittenMark[] } = {}): { lines: UnreadLine[]; lost: string[] } {
  const ms = (l: RawLine): number => Date.parse(l.timestamp ?? '');
  const prompts: Array<{ at: number; text: string }> = [];
  lines.forEach((l, at) => {
    const text = l.type === 'user' ? textOf(l.message?.content) : l.type === 'attachment' && l.attachment?.type === 'queued_command' ? queuedCommandText(l.attachment.prompt) ?? '' : '';
    if (text) prompts.push({ at, text });
  });
  interface Waiting { at: number; line: RawLine; words: string; marks: WrittenMark[]; read: boolean; removed?: number; removedWords?: string }
  // The CLI's own queue, walked as it logged it (as history-parse.ts does): a dequeue takes the oldest line; a
  // removal the one with its words, else the oldest logged with none, whose words it then gives.
  const waiting: Waiting[] = [];
  const queue: Waiting[] = [];
  lines.forEach((l, at) => {
    if (l.type !== 'queue-operation') return;
    const words = textOf(l.content);
    if (l.operation === 'enqueue') {
      const w: Waiting = { at, line: l, words, marks: [], read: false };
      waiting.push(w);
      queue.push(w);
    } else if (l.operation === 'dequeue') queue.shift();
    else if (l.operation === 'popAll') for (const w of queue.splice(0)) w.removed = ms(l);
    else if (l.operation === 'remove') {
      const same = (w: Waiting) => w.removed === undefined && !!words.trim() && w.words.trim() === words.trim();
      const w = queue.find(same) ?? waiting.find(same)
        // Words of no line seen here are a picture's, or those of a line from before the end that was read.
        ?? (!words.trim() || words.includes(IMAGES_ATTACHED_LINE) ? queue.find((x) => !x.words.trim()) : undefined);
      if (!w) return;
      if (queue.includes(w)) queue.splice(queue.indexOf(w), 1);
      w.removed = ms(l);
      if (!w.words.trim() && words.trim()) w.removedWords = words;
    }
  });
  // Whose mark is whose: by its words; a line logged with none has the newest picture written before it that no
  // prompt before it holds. Each mark is of one line. Of lines with the same words the newest has the newest mark: a
  // message said twice gave both lines the first one's time and id, and one of the two was lost (2026-12-30).
  const loose: WrittenMark[] = [...(o.marks ?? [])];
  const wordsOf = (w: Waiting): string => w.words || (w.removedWords ?? '');
  const newestOf = (w: Waiting, fits: (m: WrittenMark) => boolean): WrittenMark | undefined => {
    const m = loose.filter((x) => x.at <= ms(w.line) + ONE_WRITE_MS && fits(x)).at(-1);
    return m && loose.splice(loose.indexOf(m), 1)[0];
  };
  for (const w of [...waiting].reverse()) {
    const m = wordsOf(w).trim() ? newestOf(w, (x) => byName(x.text) === byName(wordsOf(w))) : undefined;
    if (m) w.marks.push(m);
  }
  // One line joins several messages: a mark of each.
  for (const w of [...waiting].reverse()) {
    if (w.marks.length || !wordsOf(w).trim()) continue;
    const got = new Set<string>();
    for (let m; (m = newestOf(w, (x) => !got.has(byName(x.text)) && holds(wordsOf(w), x.text)));) { got.add(byName(m.text)); w.marks.unshift(m); }
  }
  const take = (m: WrittenMark): WrittenMark => loose.splice(loose.indexOf(m), 1)[0]!;
  const bare = waiting.filter((w) => !w.words.trim() && !w.removedWords);
  for (const w of [...bare].reverse()) {
    const m = loose.filter((x) => x.ordered && x.text.includes(IMAGES_ATTACHED_LINE) && x.at <= ms(w.line) + ONE_WRITE_MS
      && !prompts.some((p) => p.at < w.at && holds(p.text, x.text))).at(-1);
    if (m) w.marks = [take(m)];
  }
  // The other messages of the same write (one line joins several).
  if (bare.every((w) => w.marks.length)) {
    for (const w of bare) for (const m of loose.filter((x) => Math.abs(x.at - w.marks[0]!.at) <= ONE_WRITE_MS)) w.marks.push(take(m));
  }
  /** What a prompt that read this line holds: its own words, those its removal gave, or its marks'. */
  const said = (w: Waiting): string[][] => [[w.words], [w.removedWords ?? ''], w.marks.map((m) => m.text)].filter((parts) => parts.some((t) => t.trim()));
  const named = new Set<number>();
  for (const w of waiting) {
    const by = prompts.filter((p) => p.at > w.at && said(w).some((parts) => parts.every((t) => holds(p.text, t))));
    by.forEach((p) => named.add(p.at));
    w.read = by.length > 0;
  }
  // A dequeue names no line. Where the prompt after it is no queued line's words (a command is written in its own
  // form), the oldest one still unaccounted for was taken. With nothing written after it, the CLI ended on the way.
  lines.forEach((l, at) => {
    if (l.type !== 'queue-operation' || l.operation !== 'dequeue') return;
    const next = lines.findIndex((n, i) => i > at && (n.type === 'assistant' || (n.type === 'user' && !textOf(n.message?.content).startsWith('[Request interrupted'))));
    if (next < 0 || named.has(next)) return;
    const taken = waiting.find((w) => w.at < at && !w.read);
    if (taken) taken.read = true;
  });
  // Taken out of the queue unread. (One a running turn took is logged so too, and its words are in that turn's attachment.)
  const dropped = (w: Waiting) => !w.read && w.removed !== undefined && w.removed < (o.cutAt ?? Infinity);
  const lastRead = waiting.reduce((n, w) => (w.read ? w.at : n), -1);
  const out: UnreadLine[] = [];
  const lost: string[] = [];
  /** `line`: the CLI's own log of it, which can say who sent it. */
  const add = (at: string, text: string, marks: readonly WrittenMark[], line: LineSender = {}): void => {
    const by = transcriptSentBy({ role: 'user', text, agentOrigin: nonHumanLine(line) });
    // The CLI's own (a background task's end): what ran is told by the move itself (left-running.ts).
    if (by === 'cli' || text.trimStart().startsWith('<task-notification>')) return;
    // The notes Walnut put round a person's words are made anew for the next line.
    out.push({ at, raw: text, text: by === 'person' ? typedUserText(text) || text : text, sentBy: by, ids: marks.map((m) => m.id), marked: marks.map((m) => m.text) });
  };
  for (const w of waiting) {
    const at = w.line.timestamp;
    if (w.read || dropped(w) || w.at < lastRead || !at || Date.parse(at) < (o.after ?? -Infinity)) continue;
    // A CLI still starting logs its input late, all at once: a message sent meanwhile would go before these (2026-12-30).
    const written = (...ms: WrittenMark[]) => new Date(Math.min(Date.parse(at), ...ms.map((m) => m.at))).toISOString();
    if (w.words.trim()) add(written(...w.marks), w.words, w.marks, w.line);
    else if (w.marks.length) w.marks.forEach((m) => add(written(m), m.text, [m], w.line));
    else if (w.removedWords) add(at, w.removedWords, [], w.line);
    else lost.push(at);
  }
  // Written, and the CLI ended before it logged them: what came after the last line it logged (the last prompt,
  // in a log that keeps no queue). It logs in the order it was written to, so a line written before that moment
  // but behind every logged one is such a line too, as long as each logged line since is accounted for.
  const taken = new Set(waiting.flatMap((w) => w.marks));
  const lastTaken = Math.max(-Infinity, ...[...taken].map((m) => m.at));
  const logged = waiting.length ? waiting.map((w) => ms(w.line)) : prompts.map((p) => ms(lines[p.at]!));
  if (logged.length) {
    const end = Math.max(...logged);
    for (const m of loose) {
      if (!m.ordered || m.at < (o.after ?? -Infinity) || prompts.some((p) => ms(lines[p.at]!) >= m.at && holds(p.text, m.text))) continue;
      const behind = m.at > lastTaken && taken.size > 0 && !waiting.some((w) => !w.marks.length && ms(w.line) >= m.at);
      if (m.at > end || behind) add(new Date(m.at).toISOString(), m.text, [m]);
    }
  }
  return { lines: out, lost };
}

/** The end of `old`'s transcript, line by line, from the host it ran on. */
async function transcriptTail(old: SessionRecord): Promise<RawLine[]> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  const { isSafeForProjectEncoding, remoteJsonlPath } = await import('../session-file-reader.js');
  const { readHostOf } = await import('./session-row-owner.js');
  const host = readHostOf(old) ?? '__local__';
  const reader = new DaemonFileReader(host);
  let path = old.cwd && isSafeForProjectEncoding(old.cwd) ? remoteJsonlPath(old.claudeSessionId, old.cwd, host) : null;
  let stat = path ? await reader.stat(path) : null;
  if (!stat) {
    const { findTranscript } = await import('../transfer/daemon-transfer-client.js');
    const found = await findTranscript(host, old.claudeSessionId);
    path = found.kind === 'one' ? found.path : null;
    stat = path ? await reader.stat(path) : null;
  }
  const read = path && stat ? await reader.readFileRangeBuffer(path, Math.max(0, stat.size - TAIL_BYTES)) : null;
  if (!read) throw new Error('its transcript was not found');
  return read.buf.toString('utf8').split('\n').flatMap((l) => {
    try { return l.trim() ? [JSON.parse(l) as RawLine] : []; } catch { return []; /* the cut first line, or a torn one */ }
  });
}

/** What `old`'s host wrote into its CLI, from the end of its stream file; none when no such file is there. */
async function marksOf(old: SessionRecord): Promise<WrittenMark[]> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  const { streamPathsOf } = await import('../../providers/claude-code-session.js');
  const { readHostOf } = await import('./session-row-owner.js');
  const host = readHostOf(old) ?? '__local__';
  const reader = new DaemonFileReader(host);
  for (const path of await streamPathsOf(old.claudeSessionId, host)) {
    const stat = await reader.stat(path);
    const read = stat ? await reader.readFileRangeBuffer(path, Math.max(0, stat.size - TAIL_BYTES)) : null;
    if (read) return writtenMarks(read.buf.toString('utf8'));
  }
  return [];
}

/**
 * `text` with the pictures it names, files of `old`'s host, brought to this machine, from where every
 * message's pictures go to the session's host. One that cannot be brought keeps its path, with where it is.
 */
async function withPicturesHere(text: string, old: SessionRecord): Promise<string> {
  const paths = [...new Set(everyAttachmentBlock(text.split('\n')).filter((b) => b.kind === 'images').flatMap((b) => b.paths))];
  if (!paths.length) return text;
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  const { readHostOf } = await import('./session-row-owner.js');
  const { hostDisplayName } = await import('../hosts/host-display-name.js');
  const { savePicturesToDisk } = await import('../../web/routes/images.js');
  const { rewriteShipped } = await import('../../providers/outbound-uploads.js');
  const host = readHostOf(old) ?? '__local__';
  if (host === '__local__') return text;
  const reader = new DaemonFileReader(host);
  const here = new Map<string, string>();
  const stayed = new Map<string, string>();
  await Promise.all(paths.map(async (p) => {
    // The words of a message this machine sent name its own file.
    if (await fsp.access(p).then(() => true, () => false)) return;
    try {
      const type = PICTURE_TYPE[p.split('.').pop()!.toLowerCase()];
      if (!type) throw new Error('it is no picture Walnut can send');
      const bytes = await reader.readFileBytes(p, MAX_PICTURE_BYTES);
      if (!bytes) throw new Error('no such file there any more');
      // Each on its own: one that cannot be kept leaves the others.
      const [saved] = await savePicturesToDisk([{ data: bytes.toString('base64'), mediaType: type }])
        .catch((err: unknown) => { throw new Error('Walnut could not keep a copy of it', { cause: err }); });
      here.set(p, saved!.filePath);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      log.session.warn('engine switch: a picture of an unread line stayed on the old host', { sessionId: old.claudeSessionId, host, path: p, error: why });
      stayed.set(p, `sent before the task moved, it was left at this path on ${hostDisplayName(host)}; ${why}`);
    }
  }));
  return rewriteShipped(text, here, stayed, { anywhere: true });
}

/** What the new session, and whoever reads its chat, is told of a line whose words are nowhere. */
const lostNotice = (at: string, old: SessionRecord, host: string): string => `<walnut-message kind="notification" from="Walnut" outcome="message-not-carried">
One message sent to this task at ${at}, just before it left its session on ${host}, was never read and could not be brought along: it held a picture, and that host kept no copy of its words. Tell the user in one line that it did not arrive, and ask them to send it again. (That session: ${old.claudeSessionId}.)
</walnut-message>`;

/** The rows of Walnut's own queue whose line is in `sessionId`'s CLI, read before a switch stops anything: that stop parks them, or gives them back. */
export async function rowsInCli(sessionId: string): Promise<QueuedMessage[]> {
  const { getStore } = await import('../session-queue-store.js');
  return ((await getStore().catch(() => null))?.queues[sessionId] ?? []).filter((r) => r.status === 'processing' || r.lineInDoubt);
}

/**
 * Put those lines of `old`, whose CLI is stopped, into switch `sw`'s transit, and answer the rows. A line
 * that carried rows of Walnut's own queue (`inCli`: what rowsInCli said before the stop) makes no second
 * one: such a row goes on under its own id when this switch's stop set it aside, and stays where it is when
 * it went back to its sender. Never throws: a transcript that cannot be read fails no switch.
 */
export async function takeUnreadLines(old: SessionRecord, sw: Pick<EngineSwitchState, 'id' | 'at' | 'turn_cut' | 'move'>, inCli: readonly QueuedMessage[]): Promise<QueuedMessage[]> {
  const sid = old.claudeSessionId;
  const { engineCaps } = await import('../agents/engine-registry.js');
  if (engineCaps(old.engine).historySource === 'acp-journal') return [];
  try {
    // As it is now: a person can press Stop while the switch works.
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const now = await getSessionByClaudeId(sid).catch(() => null) ?? old;
    const stops = [now.personStop?.at, now.stopRequest && !isSwitchStop(now.stopRequest) ? now.stopRequest.requestedAt : undefined].map((t) => Date.parse(t ?? '')).filter(Number.isFinite);
    const [tail, marks] = await Promise.all([
      transcriptTail(old),
      marksOf(old).catch((err: unknown) => {
        log.session.warn('engine switch: what the host wrote into the old session could not be read', { sessionId: sid, switchId: sw.id, error: err instanceof Error ? err.message : String(err) });
        return [];
      }),
    ]);
    const { lines, lost } = unreadLines(tail, {
      marks,
      ...(stops.length ? { after: Math.max(...stops) } : {}), ...(sw.turn_cut ? { cutAt: Date.parse(sw.at) - CLOCK_SLACK_MS } : {}),
    });
    if (lost.length) log.session.warn('engine switch: the old session never read a line that has no words to send again', { sessionId: sid, switchId: sw.id, lines: lost.length });
    if (!lines.length && !lost.length) return [];
    const { getStore } = await import('../session-queue-store.js');
    const { takeIntoTransit, adoptIntoTransit } = await import('../session-queue-transit.js');
    const { handedBack, leaveParked, queuedAgain } = await import('../queue-held-spans.js');
    const { STOP_PARKED_REASON } = await import('../relay-fates.js');
    const store = await getStore();
    const own = [...inCli, ...(store.queues[sid] ?? []), ...(store.transit?.[sw.id]?.rows ?? []), ...Object.values(store.cancelled?.[sid] ?? {}).flatMap((c) => c.rows)];
    // Whose line each row's is: by its mark, else by its words. Two rows of the same words are two lines, and words that
    // a mark of the line gives to another message are not this row's (a peer's "continue" in its envelope, beside his own).
    const carriedBy = new Map<UnreadLine, QueuedMessage[]>();
    for (const r of new Map(own.map((x) => [x.id, x] as const)).values()) {
      const l = lines.find((x) => x.ids.includes(r.id)) ?? lines.find((x) => holds(x.raw, r.message)
        && (r.id.startsWith(UNREAD_ROW_ID) || !x.marked.some((t) => holds(t, r.message)))
        && !carriedBy.get(x)?.some((c) => byName(c.message) === byName(r.message)));
      if (l) carriedBy.set(l, [...(carriedBy.get(l) ?? []), r]);
    }
    const inALine = new Set([...carriedBy.values()].flat().map((r) => r.id));
    const setAside = (r: QueuedMessage) => r.status === 'processing' || !!r.lineInDoubt || (r.status === 'parked' && r.parkedReason === STOP_PARKED_REASON && (r.parkedAt ?? '') >= sw.at);
    // A line logged with no words, on a host whose server marks none: that of a row of Walnut's own with pictures, when there is one.
    const pictured = new Set(own.filter((r) => r.message.includes(IMAGES_ATTACHED_LINE) && !inALine.has(r.id)).map((r) => r.id).slice(0, lost.length));
    const back = await takeIntoTransit(sw.id, 'switch', sid, (r) => setAside(r) && (pictured.has(r.id) || inALine.has(r.id)), (r) => {
      if (r.status === 'parked') leaveParked(r);
      r.status = 'pending';
      handedBack(r);
      delete r.lineUuid; delete r.lineTries; delete r.lineTracked; delete r.lineInDoubt; delete r.lineAt;
    });
    const row = (at: string, raw: string, message: string, sentBy: 'person' | 'agent', ids: readonly string[] = []): QueuedMessage => {
      const made: QueuedMessage = {
        id: `${UNREAD_ROW_ID}${createHash('sha256').update([sid, at, raw, ...ids].join('\n')).digest('hex').slice(0, 32)}`,
        sessionId: sid, message, status: 'pending', enqueuedAt: at, sentBy,
      };
      // It was in the old session's input since `at`: this delivery starts now.
      queuedAgain(made);
      return made;
    };
    const made = await Promise.all(lines.filter((l) => !carriedBy.has(l))
      .map(async (l) => row(l.at, l.raw, sw.move ? await withPicturesHere(l.text, old) : l.text, l.sentBy, l.ids)));
    const unseen = lost.slice(pictured.size);
    if (unseen.length) {
      const { hostDisplayName } = await import('../hosts/host-display-name.js');
      const { readHostOf } = await import('./session-row-owner.js');
      const host = readHostOf(old);
      const place = host && host !== '__local__' ? hostDisplayName(host) : 'the main machine';
      made.push(...unseen.map((at) => { const told = lostNotice(at, old, place); return row(at, told, told, 'agent'); }));
    }
    await adoptIntoTransit(sw.id, 'switch', sid, made);
    log.session.info('engine switch: lines the old session never read go on with the task', { sessionId: sid, switchId: sw.id, own: back.length, hostWritten: made.length - unseen.length, told: unseen.length });
    return [...back, ...made];
  } catch (err) {
    log.session.warn('engine switch: whether the old session left lines unread could not be read', { sessionId: sid, switchId: sw.id, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}
