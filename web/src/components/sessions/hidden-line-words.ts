/**
 * Who wrote a hidden line and what it is, in one plain sentence each (hidden-asides-model.ts draws
 * them; experiment chat_hidden_parts). 2026-12-09, the user, on a fold labelled "Engine" that
 * counted 59 state lines: "is this the walnut one or the claude code one, can we make it clear there, also what is
 * this?". So every hidden line names its writer (the session's engine by its own name, or Walnut)
 * and every kind of line has a sentence; a kind met later still gets both (the last entries).
 *
 * `{engine}` is the session's engine as the chat names it ("Claude Code"). The sentences were
 * written against real transcripts (150 session files, 2026-12-09): each says only what the line
 * holds there. tests/web/hidden-line-words.test.ts keeps the list whole.
 */

import type { SentBackKind } from '../../../../src/lib/hidden-from-chat';
import { stateLineReach, type ModelReach } from './hidden-line-reach';

/** The writer every hidden line of Walnut's own names. */
export const WALNUT_NAME = 'Walnut';

// The name goes in as text (a function, so a `$` in an engine's name is never read as a pattern).
const say = (words: string, engine: string): string => words.replace(/\{engine\}/g, () => engine);
/** A table's own entry: a line named `constructor` has none. */
const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/** The engine's bookkeeping lines (a `lines` aside), by the engine's own name for each. */
const STATE_LINE_WORDS: Record<string, string> = {
  'api-request': 'One request {engine} sent to the model: its settings (model, limits), not the messages.',
  'api-request-blob': "{engine}'s copy of one message exactly as it went to the model. The model got the message, not this copy.",
  'api-request-shape': "The system prompt and tool list that {engine}'s requests share, saved once.",
  'last-prompt': "{engine}'s bookmark of where the conversation ends now: the id of its newest line, sometimes with the last prompt's first words.",
  mode: 'Which mode {engine} is working in, noted again each turn (for example normal).',
  'permission-mode': 'The permission mode {engine} runs in, for example bypassPermissions.',
  'atis-latch': 'An internal marker {engine} writes for itself after a turn. It is not documented, and it was empty in every transcript read so far.',
  'cost-state': "{engine}'s running totals for the session: cost, time, lines changed, tokens per model.",
  'tools-used': 'The names of the tools {engine} used in the turn.',
  'file-history-snapshot': "{engine}'s list of file backups at this message, kept so edits can be undone.",
  'file-history-delta': 'One file {engine} backed up before changing it, kept so the edit can be undone.',
  'queue-operation:enqueue': "A message put in {engine}'s queue to wait for the model: one sent while it was working (by you or by Walnut), or a background task's notice.",
  'queue-operation:dequeue': '{engine} took the next waiting message from its queue to start a turn with it.',
  'queue-operation:remove': '{engine} took a waiting message out of its queue: handed to the model in the middle of a turn, or dropped. The message is in "content" when it has text. This line is only the record of it.',
  'queue-operation': "A change to {engine}'s queue of messages waiting for the model.",
  attachment: 'Something {engine} attached here.',
  summary: 'A short summary {engine} keeps of the conversation.',
  progress: 'A progress update {engine} recorded from a running tool or subagent.',
  'ai-title': 'The session title {engine} generated.',
  'custom-title': 'A session title set by hand, as {engine} recorded it.',
  'agent-name': "The name {engine} recorded for this session's agent.",
  'pr-link': 'A pull request {engine} linked to this session.',
  // The live output {engine} prints while it runs (read when the session file itself is missing).
  result: "The end of a turn in {engine}'s live output: its result, cost and duration.",
  stream_event: "A piece of a reply as it streamed, in {engine}'s live output.",
  tool_progress: "A running tool's progress, in {engine}'s live output.",
  command_lifecycle: "Where a sent message stands (queued, started, done), in {engine}'s live output.",
  control_request: "A control message between {engine} and the program running it (Walnut's session runner), for example a permission question.",
  control_response: 'The answer to a control message between {engine} and the program running it.',
  control_cancel_request: 'A control message between {engine} and the program running it, taken back.',
  rate_limit_event: "{engine}'s notice of the account's rate limit state.",
  keep_alive: "A heartbeat in {engine}'s live output: nothing happened.",
  system: 'A system line {engine} wrote for itself.',
  untyped: 'A line with no type: an older format of the session file.',
};

/**
 * How an `attachment:<type>` line's sentence opens, by whether the model sees it
 * (hidden-line-reach.ts): the engine keeps some attachments for itself, and the sentence of one
 * of those must not say it was attached for the model.
 */
const ATTACHMENT_OPENS: Record<ModelReach, string> = {
  seen: 'Something {engine} attached for the model here',
  unseen: 'Something {engine} noted here for itself, not for the model',
  unknown: 'Something {engine} attached here',
};

/** What {engine} attached (an `attachment:<type>` line), by its type. */
const ATTACHMENT_WORDS: Record<string, string> = {
  output_style: 'the reply style in effect, repeated to the model each turn.',
  output_style_instructions: 'the full instructions of the reply style in effect.',
  total_tokens_reminder: 'how many tokens are left.',
  silent_turn_reminder: 'a nudge to update you after a long quiet stretch.',
  environment: 'a snapshot of the working directory and its git state.',
  session_context: "the git status and other context from the session's start.",
  queued_command: 'a queued message, handed over in the middle of a turn.',
  hook_success: 'a hook that ran and passed, with its output.',
  hook_additional_context: 'text a hook added.',
  hook_blocking_error: 'a hook that refused the step, with its reason.',
  hook_non_blocking_error: 'a hook that failed without stopping the step.',
  hook_cancelled: 'a hook that was cancelled.',
  file: "a file's content.",
  edited_text_file: 'a note that a file the model had read has changed.',
  compact_file_reference: 'a file the model had read before a compaction, by its path.',
  deferred_tools_record: 'the tools listed by name only, loaded on demand.',
  deferred_tools_delta: 'a change to the tools listed by name only.',
  skill_listing: 'the list of skills the model may use.',
  invoked_skills: 'the skills used earlier, carried across a compaction.',
  agent_listing_delta: 'a change to the list of subagent types.',
  mcp_instructions_delta: 'instructions of connected MCP servers, added or removed.',
  prompt_snapshot: 'a copy of the system prompt.',
  instructions: 'the instruction and memory files loaded for the model.',
  nested_memory: 'an instruction file of a folder the model started working in.',
  date: "today's date.",
  date_change: 'the date changed.',
  model: 'which model is answering.',
  language: 'the language set for replies.',
  auto_mode: "auto mode's settings.",
  auto_mode_exit: 'auto mode ended.',
  plan_mode: "plan mode's reminder.",
  plan_mode_exit: 'plan mode ended.',
  plan_file_reference: 'the plan file, by its path and content.',
  task_status: 'the state of a background task.',
  task_reminder: "a reminder about the model's to-do list.",
  command_permissions: 'the tools a slash command may use.',
  batching_reminder_sent: 'a reminder to ask for independent things in one step.',
  read_truncation_notice: 'a notice that a file was shown only in part.',
};

/**
 * A system line Walnut's own session runner wrote into its copy of the session's output (the
 * process it started, a timer it carries over, a retry it made), told by its subtype. It is read
 * only where the engine's own session file is missing, among the engine's lines.
 */
const RUNNER_LINE = /"subtype":"(walnut|turn_retry)/;
/** The same, of a system line's subtype. */
export const isRunnerSubtype = (subtype: string): boolean => /^(walnut|turn_retry)/.test(subtype);
/** Whether a bookkeeping line, by its name and its own fields, is one Walnut's session runner wrote. */
export const isRunnerLine = (name: string, text: string): boolean => name === 'system' && RUNNER_LINE.test(text);

/**
 * One bookkeeping line at a place, by the name the parse gave it and its own fields: what it is
 * (and, for the one kind the engine did not write, that Walnut did). Never empty.
 */
export function stateLineWords(name: string, engine: string, text = ''): string {
  if (isRunnerLine(name, text)) return say(RUNNER_LINE_WORDS, engine);
  const known = own(STATE_LINE_WORDS, name);
  if (known) return say(known, engine);
  if (name.startsWith('attachment:')) {
    const what = own(ATTACHMENT_WORDS, name.slice('attachment:'.length));
    return say(`${ATTACHMENT_OPENS[stateLineReach(name, text)]}${what ? `: ${what}` : '. Walnut has no description of this kind yet.'}`, engine);
  }
  const family = own(STATE_LINE_WORDS, name.split(':')[0]!);
  if (family) return say(family, engine);
  return say('A line {engine} wrote into its own session file. Walnut has no description of this kind yet.', engine);
}

/** The lines the engine wrote into the conversation itself (a `cli-line` aside), by their tag: a name and what it is. */
const CLI_LINES: Record<string, { name: string; about: string }> = {
  'task-notification': { name: 'background task notice', about: '{engine} wrote this to the model about one of its background tasks (it ended, or printed something). No one typed it.' },
  'local-command-stdout': { name: 'command output', about: 'The output of a slash command, as {engine} gave it to the model.' },
  'local-command-stderr': { name: 'command output', about: 'The error output of a slash command, as {engine} gave it to the model.' },
  'bash-input': { name: 'shell command', about: 'A shell command you ran from the prompt with "!", as {engine} gave it to the model.' },
  'bash-stdout': { name: 'shell output', about: 'The output of a shell command you ran from the prompt with "!", as {engine} gave it to the model.' },
  'bash-stderr': { name: 'shell output', about: 'The error output of a shell command you ran from the prompt with "!", as {engine} gave it to the model.' },
  'local-command-caveat': { name: 'command caveat', about: "{engine}'s note to the model that the lines after it came from a command you ran, not from a request." },
  'command-name': { name: 'command', about: 'The slash command that was run, as {engine} recorded it.' },
  'system-reminder': { name: 'system reminder', about: 'A reminder {engine} wrote to the model. No one typed it.' },
};

/** A `cli-line` aside by the tag it opens with: its name on the line and what it is. */
export function cliLineWords(tag: string | undefined, engine: string): { name: string; about: string } {
  const known = tag ? own(CLI_LINES, tag) : undefined;
  if (known) return { name: known.name, about: say(known.about, engine) };
  return { name: tag ? `<${tag.slice(0, 40)}> line` : 'line', about: say('{engine} wrote this line into the conversation for the model. No one typed it.', engine) };
}

/** The engine's own system lines (a `system:<subtype>` aside), by subtype. */
const SYSTEM_LINE_WORDS: Record<string, string> = {
  stop_hook_summary: 'The Stop hooks {engine} ran when the turn ended: each command and how long it took.',
  turn_duration: 'How long the turn took, as {engine} measured it.',
  local_command: 'The output of a slash command run in {engine}.',
  away_summary: 'A summary {engine} wrote of what happened while you were away.',
  model_refusal_no_fallback: 'The model refused a request, and {engine} had no other model to try.',
};

/** Walnut's own hidden lines, by kind. */
const WALNUT_ASIDE_WORDS: Record<string, string> = {
  note: 'Walnut wrote this into the conversation for the model alone, for example why a reply was sent back. No chat shows it.',
  'digest-request': 'Walnut asked the session for a digest of a side chat. No chat shows the request.',
  'cache-warm-up': 'A request an older Walnut sent to keep the prompt cache warm.',
  'cache-warm-up-reply': "The model's reply to Walnut's cache warm-up request: hidden with the request, so it counts as Walnut's.",
};
const RUNNER_LINE_WORDS = "Written by Walnut's session runner, not by {engine}: a note in its own copy of the session's output (the process it started, a timer it carries over, a retry).";

/**
 * A sent-back reply's fold, by why it was sent back (src/lib/hidden-from-chat.ts SENT_BACK_WORDS): the
 * words after its name, and what it is, opened. 2026-12-16, the user asked "what is this" about a reply
 * the readback check held, labelled "not in your language" (its draft was in Chinese). A Record over the
 * kinds, so a new kind does not build without its words.
 */
const SENT_BACK_FOLD_WORDS: Record<SentBackKind, { after: string; why: string; about: string }> = {
  language: {
    after: 'not in your language',
    why: 'for its language',
    about: '{engine} wrote this reply. Walnut sent it back because it was not in your language, and shows the rewrite in its place.',
  },
  readback: {
    after: 'unchecked claim',
    why: 'by the readback check',
    about: "{engine} wrote this reply. Walnut's readback check held it: it told a cause, a number or a finished step that nothing in the turn had read at its source, or one more update before that looking was done. What {engine} wrote next stands in its place.",
  },
  threads: {
    after: 'on no thread',
    why: 'for being on no thread',
    about: "{engine} wrote this reply in a turn Walnut's thread reminder started, on none of your threads. Walnut kept it out of the chat.",
  },
  thread_list: {
    after: 'its own thread list',
    why: 'for its own thread list',
    about: '{engine} wrote this reply with its own list of thread ids and states. Walnut sent it back and shows the rewrite in its place.',
  },
};

/**
 * The words after a sent-back reply's fold name. Several replies sent back before one rewrite share its
 * fold and the last one's kind (history-parse.ts `sentBackFor`). No kind (none known): no reason is named.
 */
export const sentBackAfter = (kind: SentBackKind | undefined): string => (kind ? SENT_BACK_FOLD_WORDS[kind]?.after : undefined) ?? 'sent back';

/** Why it was sent back, as the raw view's tag says it ("sent back for its language"). */
export const sentBackWhy = (kind: SentBackKind | undefined): string => (kind ? SENT_BACK_FOLD_WORDS[kind]?.why : undefined) ?? '';

/** A sent-back reply's fold, opened: who hid it and why. */
export const sentBackAbout = (engine: string, kind?: SentBackKind): string =>
  say((kind ? SENT_BACK_FOLD_WORDS[kind]?.about : undefined) ?? '{engine} wrote this reply. Walnut took it out of the chat and shows what came next in its place.', engine);

/** A fold of bookkeeping lines that holds one of the session runner's: the sentence above it says so. */
export const linesAboutWithRunner = (engine: string): string =>
  say("Lines from the session's output at this place. {engine} wrote them for its own bookkeeping, except the ones that say Walnut's session runner wrote them. What each kind is stands under its name. They are grouped by whether the model sees the line itself.", engine);

/** What an aside that opens to its own text is, in one sentence: who wrote it and why it is there. */
export function asideAbout(who: 'walnut' | 'engine', kind: string, engine: string): string {
  if (who === 'walnut') {
    return say(own(WALNUT_ASIDE_WORDS, kind) ?? 'Walnut wrote this line. {engine} did not, and no chat shows it.', engine);
  }
  if (kind === 'lines') return say("Lines from {engine}'s own session file at this place: its bookkeeping, written by {engine}, not by Walnut. What each kind is stands under its name. Some carry text that came from elsewhere (a queued message, a hook's output). They are grouped by whether the model sees the line itself.", engine);
  if (kind === 'rewound') return say("A branch that was rewound: the conversation went on from an earlier point, so the model no longer reads these lines. {engine} keeps them in its session file.", engine);
  if (kind.startsWith('system:')) {
    const sub = kind.slice('system:'.length);
    return say(isRunnerSubtype(sub) ? RUNNER_LINE_WORDS : own(SYSTEM_LINE_WORDS, sub) ?? 'A system line {engine} wrote into its own session file.', engine);
  }
  return say('A line {engine} wrote into its own session file.', engine);
}
