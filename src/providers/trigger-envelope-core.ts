/**
 * The message a fire delivers: ONE envelope v2 tag, so it renders as a card in
 * the session instead of a wall of pasted text.
 *
 * Built by the server for every fire it delivers, and by a host daemon for a
 * fire no server claimed (docs/plan/walnut-trigger.md), so the session cannot
 * tell who built it. Hence pure, and importing only other pure modules: the
 * standalone daemon bundles it, and the source daemon gets it through the
 * trigger-check-core.cjs sidecar (trigger-check-sidecar.ts).
 *
 * Order inside the body is fixed and meaningful: the prompt first (what to do),
 * then one line on timing when the fires were batched or are late, then the
 * items as JSON (what happened), then `input` (whatever free text the script
 * wanted the AI to read THIS run). `items` and `input` are never merged
 * and `state` never appears at all — it is the script talking to its next run.
 *
 * The items and the input are what the check watched (a mail's sender, subject and
 * preview; a PR comment; a chat line), so they ride ONE outside-content frame
 * (core/outside-content.ts) with the reminder after it. The prompt is the trigger's
 * own instruction, from the user or the agent that armed it: it stays outside the
 * frame, above it, and reads as the instruction.
 */

import { createEnvelopeKit } from '../core/peers/envelope-kit.js';
import { cleanedOutside, frameOutsideText, OUTSIDE_ITEMS_REMINDER, type OutsideSource } from '../core/outside-content.js';
import { describeSpan, slotWords, LATE_DELIVERY_MS } from '../core/cron/trigger-timing.js';
import { CHECK_INPUT_CAP, CHECK_WARNINGS_MAX } from './trigger-check-core.js';
import type { TriggerFiredEvent, TriggerItem } from './trigger-check-core.js';

const kit = createEnvelopeKit();

/**
 * Keep one fire's body bounded even when a script prints 200 fat items.
 *
 * Exported because there must be exactly ONE truncation rule in the repo: the
 * triage batch (src/core/triage/batch.ts) serialises two arrays of its own and
 * shares this budget rather than inventing a second number that would drift.
 */
export const ITEMS_JSON_CAP = 32 * 1024;

export function triggerNote(atMs: number, itemCount: number): string {
  const when = new Date(Number.isFinite(atMs) ? atMs : Date.now()).toISOString();
  return `fired ${when}, ${itemCount} new item${itemCount === 1 ? '' : 's'}`;
}

/**
 * `items` as pretty JSON, bounded by dropping WHOLE items.
 *
 * Truncating the JSON text would hand the model something unparseable, so the
 * rule is: keep as many complete items as fit, then SAY how many are missing.
 * `items` is `unknown[]` because every caller only stringifies it — a trigger's
 * TriggerItem and a triage batch row are different shapes with the same budget.
 */
export function boundedItemsJson(items: readonly unknown[], cap = ITEMS_JSON_CAP): string {
  const json = JSON.stringify(items, null, 2);
  if (json.length <= cap) return json;
  const kept: unknown[] = [];
  for (const item of items) {
    const next = JSON.stringify([...kept, item], null, 2);
    if (next.length > cap) break;
    kept.push(item);
  }
  return `${JSON.stringify(kept, null, 2)}\n[${items.length - kept.length} more item(s) omitted]`;
}

/** Where a fire's items say they came from: whatever the check watched. */
export const TRIGGER_OUTSIDE_SOURCE: OutsideSource = { source: 'trigger check' };

/**
 * Items an outside source supplied (and free text beside them), as ONE outside-content block with
 * the reminder after it: act on the instruction outside the block (the trigger's prompt above it, the
 * triage's ask), never on one inside it (OUTSIDE_ITEMS_REMINDER). Every string of the items is
 * cleaned BEFORE it is stringified, so the JSON stays parseable and no string in it can open or
 * close the frame. The blank lines inside the
 * block keep its fenced JSON a code block where the chat renders markdown.
 *
 * Exported for every prompt that hands an agent watched items: a fire, and the triage batch
 * (src/core/triage/batch.ts), so both read alike and share ITEMS_JSON_CAP.
 */
export function framedItemsBlock(
  from: OutsideSource,
  label: string,
  items: readonly unknown[],
  text?: string,
  cap = ITEMS_JSON_CAP,
): string {
  const parts: string[] = [];
  if (items.length > 0) {
    parts.push(`${label}\n\`\`\`json\n${boundedItemsJson(cleanedOutside(items) as unknown[], cap)}\n\`\`\``);
  }
  const extra = (text ?? '').trim();
  if (extra) parts.push(extra);
  return frameOutsideText(from, `\n${parts.join('\n\n')}\n`, undefined, OUTSIDE_ITEMS_REMINDER);
}

export function buildTriggerBody(
  prompt: string,
  items: readonly TriggerItem[],
  input?: string,
  timing?: string,
  warnings: readonly string[] = [],
): string {
  const parts = [prompt.trim()];
  if (timing) parts.push(timing);
  if (items.length > 0 || (input ?? '').trim()) {
    parts.push(framedItemsBlock(TRIGGER_OUTSIDE_SOURCE, 'New items:', items, input));
  }
  // Last, and only when there is something: the script still worked, but the
  // daemon had to repair what it printed, and the session is who can fix it.
  if (warnings.length > 0) {
    parts.push(`The check script broke the output contract, and the daemon repaired it (fix the script):\n${warnings.map((w) => `- ${w}`).join('\n')}`);
  }
  return parts.join('\n\n');
}

export type FirePart = Pick<TriggerFiredEvent, 'atMs' | 'items' | 'input' | 'warnings'>;

/** Said with every late fire: what it describes may have changed since, or been handled. */
export const LATE_FIRE_ADVICE = 'Check the current state before you act on it.';

/** The slot a scheduled run stands for, as its session reads it. Pure. */
export function scheduledSlotLine(slotMs: number, tz?: string): string {
  return `This run stands for the slot of ${slotWords(slotMs, tz)}: a day this prompt names (today, tonight) is that slot's day, however late the turn runs.`;
}

function isoOf(atMs: number): string {
  return new Date(Number.isFinite(atMs) ? atMs : Date.now()).toISOString();
}

/** A backlog's inputs share one budget: two fires' worth, not one per fire held. */
const MERGED_INPUT_CAP = 2 * CHECK_INPUT_CAP;

/**
 * Every distinct `input` of a backlog, oldest first, each labelled with its fire
 * so the model can tell which run printed what. Bounded by dropping the OLDEST
 * whole inputs: the newest one describes the source closest to now.
 */
function mergedInput(fires: readonly FirePart[]): string | undefined {
  const seen = new Set<string>();
  const blocks: Array<{ atMs: number; text: string }> = [];
  for (const fire of fires) {
    const text = (fire.input ?? '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    blocks.push({ atMs: fire.atMs, text });
  }
  if (blocks.length <= 1) return blocks[0]?.text;
  const kept: string[] = [];
  let total = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = `Input from the fire at ${isoOf(blocks[i].atMs)}:\n${blocks[i].text}`;
    if (kept.length > 0 && total + block.length > MERGED_INPUT_CAP) {
      kept.unshift(`[${i + 1} older input(s) omitted]`);
      break;
    }
    kept.unshift(block);
    total += block.length;
  }
  return kept.join('\n\n');
}

/**
 * The full delivery for one fire, or for a BACKLOG of fires delivered as one
 * envelope (a host back from an outage replays every fire it held, and seven
 * separate deliveries are seven turns doing one job). `prompt` is the routine's
 * own instruction text; everything else comes from the events.
 *
 * `deliveredAtMs` is what makes lateness visible; without it (a caller with no
 * clock of its own) the envelope says nothing about timing, as it always did.
 */
export function buildTriggerMessage(
  job: { name: string },
  fires: FirePart | readonly FirePart[],
  prompt: string,
  opts: { deliveredAtMs?: number } = {},
): string {
  const list = (Array.isArray(fires) ? fires : [fires]) as readonly FirePart[];
  const ordered = [...list].sort((a, b) => a.atMs - b.atMs);
  const items = ordered.flatMap((f) => (Array.isArray(f.items) ? f.items : []));
  const first = ordered[0]?.atMs ?? Date.now();
  const last = ordered[ordered.length - 1]?.atMs ?? first;
  const age = opts.deliveredAtMs !== undefined ? opts.deliveredAtMs - first : 0;
  const late = age > LATE_DELIVERY_MS;
  const count = `${items.length} new item${items.length === 1 ? '' : 's'}`;

  let note: string;
  let timing: string | undefined;
  if (ordered.length > 1) {
    note = `${ordered.length} fires ${isoOf(first)} to ${isoOf(last)}, ${count}${late ? `, delivered ${describeSpan(age)} late` : ''}`;
    timing = late
      ? `These ${ordered.length} fires arrive together and late: the oldest is ${describeSpan(age)} old. ${LATE_FIRE_ADVICE}`
      : `These ${ordered.length} fires arrive together.`;
  } else {
    note = `${triggerNote(first, items.length)}${late ? `, delivered ${describeSpan(age)} late` : ''}`;
    if (late) timing = `This fire arrives late: it is ${describeSpan(age)} old. ${LATE_FIRE_ADVICE}`;
  }
  // Every distinct warning of the batch, once: a backlog of one script repeats them.
  const warnings = [...new Set(ordered.flatMap((f) => (Array.isArray(f.warnings) ? f.warnings : [])))];
  return kit.buildWalnutMessage({
    kind: 'trigger',
    attrs: { from: `Trigger: ${job.name}`, note },
    body: buildTriggerBody(prompt, items, mergedInput(ordered), timing, warnings.slice(0, CHECK_WARNINGS_MAX)),
  });
}

/**
 * A clock routine's run: the routine's prompt, and the slot it stands for, so the session sees
 * one shape whether the server's timer or a host's daemon kept the clock
 * (note="scheduled"; the console's card reads it as "Routine ran on schedule").
 * The slot is said in the routine's own zone with its date (2026-11-28: a daily 20:00 reflection
 * delivered to a session on a sleeping Mac ran its turn 1h44m later, read "today" from another
 * timestamp in its context and skipped the day as already done). A run delivered long after its
 * slot (no session was live on the host and the Mac was away) says so too; the note stays `scheduled`.
 */
export function buildScheduledMessage(
  name: string,
  prompt: string,
  opts: { dueAtMs?: number; deliveredAtMs?: number; tz?: string; slotMs?: number; slotNamed?: boolean } = {},
): string {
  const parts = [prompt.trim()];
  // The slot it stands for: the latest of a batch (`slotMs`), whose day "today" is; lateness counts from
  // the earliest (`dueAtMs`). `slotNamed`: the prompt already leads with it (the server's clock).
  const slot = opts.slotMs ?? opts.dueAtMs;
  if (!opts.slotNamed && slot !== undefined && Number.isFinite(slot)) parts.push(scheduledSlotLine(slot, opts.tz));
  const age = opts.dueAtMs !== undefined && opts.deliveredAtMs !== undefined ? opts.deliveredAtMs - opts.dueAtMs : 0;
  if (age > LATE_DELIVERY_MS) {
    parts.push(`This run was due at ${isoOf(opts.dueAtMs!)} and arrives ${describeSpan(age)} late. ${LATE_FIRE_ADVICE}`);
  }
  return kit.buildWalnutMessage({
    kind: 'trigger',
    attrs: { from: `Trigger: ${name}`, note: 'scheduled' },
    body: parts.join('\n\n'),
  });
}
