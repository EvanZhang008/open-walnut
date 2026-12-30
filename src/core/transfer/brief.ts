/**
 * The handoff brief for a transfer in `brief` mode: what a fresh session on
 * another engine or host needs to pick the work up, written by the main model
 * from the source conversation. When the model is unavailable the brief is the
 * newest part of the transcript instead, so a transfer never fails on it.
 */
import type { SessionHistoryMessage } from '../session-history.js';
import { renderTranscriptSeed } from './transcript.js';
import { log } from '../../logging/index.js';
import { fastCallText } from '../cheap-model.js';
import { estimateTokens } from '../sessions/token-estimate.js';

const BRIEF_INPUT_CHARS = 160_000;
const BRIEF_TIMEOUT_MS = 120_000;
const BRIEF_MAX_TOKENS = 4_000;
/** A part of a conversation read whole: well within any main model's window. */
const PART_TOKENS = 100_000;
/** About 2M tokens: more than any one context holds. */
const PARTS_MAX = 20;

const BRIEF_SYSTEM = [
  'You write handoff briefs. A coding session is moving to a new agent that cannot see the old conversation.',
  'From the transcript, write a brief in markdown with these sections, each short and concrete:',
  '## Goal (what the user wants, in their words where possible)',
  '## Where it stands (what is done, what is in progress, what was verified)',
  '## Decisions (choices made and why, including what the user approved or rejected)',
  '## Files and commands (files changed or important, commands that build, test or run it)',
  '## Environment needs (languages, tools, packages, services, credentials the work depends on; say how they were set up if the transcript shows it)',
  '## Open questions and risks',
  '## Next steps (ordered)',
  'Never invent facts the transcript does not support; write "unknown" instead. No preamble.',
  'Describe only the transcript: your own environment (working directory, tools, machine) is not the session\'s, so never mention it.',
].join('\n');

/** `omittedTurns`: turns between the first message and the newest part that it was not written from. */
export interface HandoffBrief { text: string; byModel: boolean; omittedTurns: number }

/** One brief by the main model from `content`; null when it could not be written. */
async function askForBrief(content: string, ids: { taskId?: string; sessionId?: string }): Promise<string | null> {
  try {
    const { sendMessage } = await import('../../model/model.js');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BRIEF_TIMEOUT_MS);
    try {
      const result = await sendMessage({
        system: BRIEF_SYSTEM,
        messages: [{ role: 'user', content }],
        config: { maxTokens: BRIEF_MAX_TOKENS },
        signal: controller.signal,
        usage: { source: 'transfer', ...(ids.taskId ? { taskId: ids.taskId } : {}), ...(ids.sessionId ? { sessionId: ids.sessionId } : {}) },
      });
      return fastCallText(result) || null;
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    log.session.warn('transfer: the handoff brief model call failed', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** `para` as it is, or cut in half until no piece weighs over `tokens`: its parts are not equally dense. */
function halves(para: string, tokens: number): string[] {
  if (para.length < 2 || estimateTokens(para) <= tokens) return [para];
  const mid = Math.ceil(para.length / 2);
  return [...halves(para.slice(0, mid), tokens), ...halves(para.slice(mid), tokens)];
}

/** `text` in parts of at most about `tokens`, cut between messages where it can be. */
export function briefParts(text: string, tokens: number): string[] {
  const out: string[] = [];
  let part = '';
  let size = 0;
  for (const para of text.split('\n\n')) {
    for (const piece of halves(para, tokens)) {
      const add = estimateTokens(piece);
      if (part && size + add > tokens) { out.push(part); part = ''; size = 0; }
      part += part ? `\n\n${piece}` : piece;
      size += add;
    }
  }
  if (part) out.push(part);
  return out;
}

/**
 * A brief of the WHOLE conversation, read from its start in parts, each one bringing the brief so far up to
 * date (sessions/handoff-summary.ts, when the session itself could not write it). Null when any part could
 * not be read: a brief that lacks a part would read as if it knew everything.
 */
export async function writeWholeBrief(
  conversation: string, meta: { title: string; taskId?: string; sessionId?: string },
): Promise<string | null> {
  const parts = briefParts(conversation, PART_TOKENS);
  if (parts.length === 0 || parts.length > PARTS_MAX) return null;
  let brief: string | null = null;
  for (const [i, part] of parts.entries()) {
    brief = await askForBrief(parts.length === 1
      ? `Task: ${meta.title}\n\nTranscript:\n${part}\n\nWrite the brief.`
      : `Task: ${meta.title}\n\n${brief ? `The brief of the conversation up to here:\n${brief}\n\n` : ''}Part ${i + 1} of ${parts.length} of the transcript:\n${part}\n\n`
        + (brief ? 'Write the brief again, complete, brought up to date with this part: keep what still holds, change what this part changed.' : 'Write the brief of this part; the next ones follow.'), meta);
    if (!brief) return null;
  }
  return brief;
}

export async function writeHandoffBrief(
  messages: readonly SessionHistoryMessage[],
  meta: { title: string; sourceEngine: string; sourceHost: string; taskId?: string; sessionId?: string },
): Promise<HandoffBrief> {
  const seed = renderTranscriptSeed(messages, BRIEF_INPUT_CHARS);
  if (!seed.text) return { text: '_The source conversation was empty._', byModel: false, omittedTurns: 0 };
  const text = await askForBrief(`Task: ${meta.title}\nThe old session ran ${meta.sourceEngine} on ${meta.sourceHost}.\n\nTranscript:\n${seed.text}\n\nWrite the brief.`, meta);
  if (text) return { text, byModel: true, omittedTurns: seed.omittedTurns };
  const tail = renderTranscriptSeed(messages, 24_000);
  return { text: `_No summary could be written; the newest part of the conversation follows._\n\n${tail.text}`, byModel: false, omittedTurns: tail.omittedTurns };
}
