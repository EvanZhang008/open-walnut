/**
 * claude-cli protocol adapter — spawns `claude -p` as an inference engine, so a
 * machine with Claude Code on it needs no key of its own: whatever the user's
 * `claude` signs in with (subscription, Bedrock, Vertex, an API key) is what
 * Walnut's background work uses. This is the default provider when the binary
 * is installed (see default-provider.ts).
 *
 * TOOLS work via the PSEUDO-TOOL PROTOCOL (claude-cli-protocol.ts): the CLI
 * never returns un-executed tool_use blocks, so instead the system prompt
 * embeds Walnut's tool schemas + a strict JSON output contract, and this
 * adapter parses the text back into synthetic tool_use ContentBlocks. loop.ts
 * then executes tools exactly as with a native provider. Consecutive turns of
 * one conversation ride ONE CLI session via --session-id/--resume, which also
 * gives prefix-cache hits (subscription limits burn slower).
 *
 * HARD CONSTRAINTS (verified against the Claude Code fork v2.1.88):
 *  - `--tools ""` disables EVERY built-in CLI tool (the fork turns an empty
 *    base-tool set into a deny-all — Bash/Edit/Write/… never run). We rely on
 *    this rather than `--disallowedTools "*"` (a `*` wildcard matches nothing).
 *  - Auth is left EXACTLY as the user's own `claude` has it: the spawn inherits
 *    the environment untouched and reads ~/.claude/settings.json like any other
 *    Claude Code process (Bedrock users keep CLAUDE_CODE_USE_BEDROCK + AWS creds
 *    there; subscription users have the OAuth store). An earlier version stripped
 *    every AWS/Anthropic variable and forced the subscription via --settings,
 *    which made the provider unusable for everyone whose Claude Code runs on
 *    Bedrock. Only CLAUDECODE (the nested-session marker) is removed.
 *  - The caller's prompt is all the model reads: no CLAUDE.md or memory file, MCP server or hook joins it
 *    (NO_INSTRUCTION_FILES_ENV, buildArgs).
 *  - NEVER `--bare` (that forces API-key-only and never reads the subscription).
 *  - We never read a credential VALUE anywhere — auth is entirely the CLI's job.
 *  - At most MAX_CONCURRENT_CLI turns run at once: each is a whole `claude`
 *    process (seconds to start, hundreds of MB), and background callers can
 *    fan out (titles, summaries, subagents) faster than a laptop can absorb.
 *
 * The CLI runs its OWN agent loop and executes its own tools; it never returns
 * un-executed tool_use blocks. With tools disabled it simply emits text. We
 * serialize Walnut's Anthropic-shaped messages into one text prompt, stream the
 * reply back via onTextDelta, and read the final `result` line for real usage.
 */
import { refusalOfStreamLine } from '../../core/sessions/safeguard-stop.js';
import { RefusedCallError } from '../refusal-fallback.js';
import type {
  ApiProtocol, ProtocolAdapter, AdapterCallOptions, ModelResult, ContentBlock,
  MessageParam, TextBlockParam, UsageStats,
} from './types.js';
import { parseClaudeJsonlLine, type ClaudeStreamResult } from '../../providers/claude-stream-parser.js';
import { WALNUT_UTILITY_ENTRYPOINT } from '../../providers/inline-subagent.js';
import { startOneShot, type OneShotHandle } from '../../providers/oneshot-client.js';
import { streamJsonUserLine } from '../../providers/stream-json-input.js';
import { abortedResult } from './retry.js';
import { log } from '../../logging/index.js';
import { walnutApiEnvForSession } from '../../lib/self-api-root.js';
import { resolveClaudeCliExecutable } from '../../core/claude-cli-detect.js';
import { claudeFallbackCommand } from '../../core/test-claude-guard.js';
import {
  ClaudeCliOutdatedError, clearCliVersionRefusal, noteCliVersionRefusal, readCliVersionRefusal, standingCliVersionRefusal,
} from '../../core/hosts/claude-cli-outdated.js';
import { withUtilityQosClamp } from '../../lib/background-qos.js';
import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { accountDoorsClosedWhy } from '../../core/leader/switch/doors.js';
import {
  buildToolProtocolSection, parseProtocolReply, synthesizeToolUseBlocks,
  serializeToolResults, isToolResultTurn, conversationKey, PROTOCOL_RETRY_PROMPT,
} from './claude-cli-protocol.js';

/** The one env var the spawn must not inherit: the nested-session marker, which
 *  would make the child think it runs inside another Claude session
 *  (inline-subagent strips it for the same reason). Auth vars pass through. */
const ENV_TO_STRIP = ['CLAUDECODE'] as const;

/** Concurrent `claude` processes this adapter will run (WALNUT_CLAUDE_CLI_CONCURRENCY overrides). */
export const MAX_CONCURRENT_CLI = (() => {
  const n = Number(process.env.WALNUT_CLAUDE_CLI_CONCURRENCY);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 3;
})();

/** A background turn queued this long may go ahead of queued interactive turns
 *  (one at a time, never with a single slot: see pump). Without it, four
 *  interactive loops keep one of them always queued, and a background turn
 *  waits until its caller gives up: the title or summary never comes. */
export const BACKGROUND_MAX_WAIT_MS = 10_000;

/** How long to wait for the CLI to finish one text turn before giving up. */
const CLI_TURN_TIMEOUT_MS = 120_000;

/** One tracked CLI session per live conversation (keyed by conversationKey). */
interface CliSession {
  sessionId: string;
  /** How many messages of the conversation the CLI has already seen. */
  seenMessages: number;
  lastUsedAt: number;
}

/** Sessions idle longer than this are dropped (CLI-side cache is long gone). */
const SESSION_REUSE_TTL_MS = 30 * 60 * 1000;
/** Bound the map — Personal AI conversations are few; this is a leak guard. */
const MAX_TRACKED_SESSIONS = 50;

export class ClaudeCliAdapter implements ProtocolAdapter {
  readonly protocol: ApiProtocol = 'claude-cli';

  /** conversationKey → CLI session for --resume chaining. In-process only. */
  private sessions = new Map<string, CliSession>();
  /** Claudes that refused --strict-mcp-config: their organization manages MCP, so they are started without it. */
  private readonly managedMcp = new Set<string>();

  /**
   * Process gate: MAX_CONCURRENT_CLI turns at once. A turn someone waits on
   * (purpose interactive, the default) goes ahead of every queued background
   * turn, and background turns hold at most all slots but one, so a person's
   * turn never waits behind titles and summaries. Since background turns run
   * in the utility band (withUtilityQosClamp), they also take longer: measured
   * 2026-10-04 at load ~375, an interactive turn queued behind three of them
   * took 5.7 s instead of 2.9 s, all of it waiting for a slot. A queued turn
   * whose signal aborts leaves the queue without spawning anything. A
   * background turn queued backgroundMaxWaitMs or longer may take a freed slot
   * ahead of queued interactive turns, so a steady stream of them delays it by
   * that much, not until its caller's budget runs out. Only one such turn runs
   * at a time, and never with a single slot: interactive turns always keep a
   * slot of their own (2026-10-05 gate: with one slot, aging handed every
   * freed slot to the backlog and interactive turns waited 65 s at the median).
   */
  private inFlight = 0;
  private backgroundInFlight = 0;
  private interactiveWaiters: Array<{ wake: () => void; queuedAt: number }> = [];
  private backgroundWaiters: Array<{ wake: () => void; queuedAt: number }> = [];
  private readonly backgroundMaxWaitMs: number;
  constructor(opts: { backgroundMaxWaitMs?: number } = {}) {
    this.backgroundMaxWaitMs = opts.backgroundMaxWaitMs ?? BACKGROUND_MAX_WAIT_MS;
  }
  private backgroundCap(): number {
    return MAX_CONCURRENT_CLI > 1 ? MAX_CONCURRENT_CLI - 1 : 1;
  }
  private slotFree(background: boolean): boolean {
    return this.inFlight < MAX_CONCURRENT_CLI && (!background || this.backgroundInFlight < this.backgroundCap());
  }
  private take(background: boolean): void {
    this.inFlight++;
    if (background) this.backgroundInFlight++;
  }
  /** Whether the oldest background turn may go ahead of queued interactive
   *  ones: it has waited backgroundMaxWaitMs, and the slot it takes is not one
   *  interactive turns need (more than one slot, no other background turn
   *  running, so they keep at least MAX_CONCURRENT_CLI - 1 slots). */
  private agedMayGoAhead(queuedAt: number): boolean {
    return MAX_CONCURRENT_CLI > 1 && this.backgroundInFlight === 0
      && Date.now() - queuedAt >= this.backgroundMaxWaitMs;
  }
  /** Hand free slots to waiters: queued interactive turns first, unless the
   *  oldest background turn may go ahead (agedMayGoAhead). */
  private pump(): void {
    for (;;) {
      const oldest = this.backgroundWaiters[0];
      if (oldest && this.slotFree(true) && (this.interactiveWaiters.length === 0
        || this.agedMayGoAhead(oldest.queuedAt))) {
        this.take(true);
        this.backgroundWaiters.shift()!.wake();
      } else if (this.interactiveWaiters.length > 0 && this.slotFree(false)) {
        this.take(false);
        this.interactiveWaiters.shift()!.wake();
      } else {
        return;
      }
    }
  }
  private async withSlot<T>(
    purpose: AdapterCallOptions['purpose'], signal: AbortSignal | undefined, fn: () => Promise<T>,
  ): Promise<T> {
    const background = purpose === 'background';
    const queue = background ? this.backgroundWaiters : this.interactiveWaiters;
    // Nobody queued ahead of this turn's kind (interactive outranks background).
    const ahead = background
      ? this.interactiveWaiters.length + this.backgroundWaiters.length
      : this.interactiveWaiters.length;
    if (ahead === 0 && this.slotFree(background)) {
      this.take(background);
    } else {
      // pump() takes the slot on this turn's behalf before it wakes it, so no
      // newcomer can slip in between the release and the wake-up.
      const got = await new Promise<boolean>((resolve) => {
        const entry = {
          queuedAt: Date.now(),
          wake: (): void => { signal?.removeEventListener('abort', onAbort); resolve(true); },
        };
        const onAbort = (): void => {
          const i = queue.indexOf(entry);
          if (i >= 0) queue.splice(i, 1);
          resolve(false);
        };
        queue.push(entry);
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
      // Aborted while queued: no slot, and fn sees the aborted signal and
      // answers at once without spawning.
      if (!got) return fn();
    }
    try {
      return await fn();
    } finally {
      this.inFlight--;
      if (background) this.backgroundInFlight--;
      this.pump();
    }
  }
  /** Test hook: how many turns are running / waiting right now. */
  _gateStateForTesting(): { inFlight: number; waiting: number; backgroundInFlight: number; backgroundWaiting: number } {
    return {
      inFlight: this.inFlight,
      waiting: this.interactiveWaiters.length + this.backgroundWaiters.length,
      backgroundInFlight: this.backgroundInFlight,
      backgroundWaiting: this.backgroundWaiters.length,
    };
  }
  /** Test hook: run `fn` through the process gate without spawning anything. */
  _withSlotForTesting<T>(purpose: AdapterCallOptions['purpose'], signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    return this.withSlot(purpose, signal, fn);
  }

  resetClient(): void {
    // Forget resume state — next calls start fresh CLI sessions.
    this.sessions.clear();
  }

  async sendMessage(opts: AdapterCallOptions): Promise<ModelResult> {
    return this.runProtocolTurn(opts);
  }

  async sendMessageStream(
    opts: AdapterCallOptions & { onTextDelta?: (delta: string) => void },
  ): Promise<ModelResult> {
    // The streaming path (the chat) has no model fallback: a refusal reads as it always did, Claude Code's
    // own error text as the reply, and a response the classifier stopped as what the model went on to write.
    return this.runProtocolTurn(opts, opts.onTextDelta).catch((err: unknown) => {
      const text = err instanceof RefusedCallError ? (err.said || err.answer) : undefined;
      if (text) return { content: [{ type: 'text', text } as ContentBlock], stopReason: 'end_turn' };
      throw err;
    });
  }

  /**
   * One protocol turn: spawn (or resume) the CLI, parse the text reply against
   * the pseudo-tool contract, retry once on malformed output, and return either
   * synthetic tool_use blocks or a plain text result.
   */
  private async runProtocolTurn(
    opts: AdapterCallOptions,
    onTextDelta?: (delta: string) => void,
  ): Promise<ModelResult> {
    const hasTools = !!opts.tools && opts.tools.length > 0;
    // Streaming deltas are held back in tools mode: the raw output is protocol
    // JSON, not user-facing prose. The parsed reply text is delivered once at
    // the end instead (loop callbacks still stream tool activity).
    const deltas = hasTools ? undefined : onTextDelta;

    let result = await this.spawnTurn(opts, deltas);
    if (!hasTools || result.aborted) return result;

    let raw = textOf(result);
    let parsed = parseProtocolReply(raw);
    if (parsed.kind === 'malformed') {
      log.agent.warn('claude-cli protocol violation — retrying once', { head: raw.slice(0, 120) });
      const firstUsage = result.usage;
      result = await this.spawnTurn(opts, undefined, PROTOCOL_RETRY_PROMPT);
      if (result.aborted) return result;
      // Both spawns burned real subscription quota — report the sum.
      result = { ...result, usage: sumUsage(firstUsage, result.usage) };
      raw = textOf(result);
      parsed = parseProtocolReply(raw);
    }

    if (parsed.kind === 'tool_calls') {
      return {
        content: synthesizeToolUseBlocks(parsed.calls, parsed.leadText),
        stopReason: 'tool_use',
        usage: result.usage,
      };
    }
    // reply (or still-malformed → surface the raw text rather than dropping it)
    const text = parsed.kind === 'reply' ? parsed.text : parsed.text;
    onTextDelta?.(text);
    return {
      content: text ? [{ type: 'text', text } as ContentBlock] : [],
      stopReason: 'end_turn',
      usage: result.usage,
    };
  }

  /**
   * Spawn one `claude -p` turn. Reuses a live CLI session via --resume when the
   * incoming messages extend a conversation we've seen (prefix grew), so only
   * the NEW tail is sent and the CLI's prefix cache does its job. Falls back to
   * a fresh session (full history replay) when resume isn't possible.
   */
  private async spawnTurn(
    opts: AdapterCallOptions,
    onTextDelta?: (delta: string) => void,
    overridePrompt?: string,
  ): Promise<ModelResult> {
    const command = opts.providerConfig.claude_cli_command
      || resolveClaudeCliExecutable()
      || claudeFallbackCommand();
    return this.startTurn({ command, binary: await binaryIdentity(command) }, opts, onTextDelta, overridePrompt);
  }

  /**
   * One CLI process in a slot of the gate. A background call this same claude already refused for its version
   * is not started: it can only fail the same way (a turn someone waits on always asks). Asked and noted while
   * the slot is held, so the calls queued behind the first refusal meet it instead of each starting a process.
   */
  private runInSlot(cli: { command: string; binary: string }, opts: AdapterCallOptions, args: string[], env: NodeJS.ProcessEnv, input: string, onTextDelta?: (delta: string) => void): Promise<ModelResult> {
    const asked = cliModelOf(opts);
    return this.withSlot(opts.purpose, opts.signal, async () => {
      const standing = opts.purpose === 'background' && !opts.signal?.aborted ? standingCliVersionRefusal(asked, cli.binary) : null;
      if (standing) throw new ClaudeCliOutdatedError(standing);
      try {
        const run = (argv: string[]) => this.execCli(cli.command, argv, env, input, opts.signal, onTextDelta, opts.purpose);
        const withoutStrict = () => run(args.filter((a) => a !== '--strict-mcp-config'));
        // On a copy of the person's data the flag stays whatever it costs: no server may reach their real accounts.
        const mayDrop = !accountDoorsClosedWhy();
        const result = mayDrop && this.managedMcp.has(cli.binary) ? await withoutStrict() : await run(args).catch((err: unknown) => {
          if (!mayDrop || !STRICT_MCP_REFUSED.test((err as Error)?.message ?? '')) throw err;
          this.managedMcp.add(cli.binary);
          return withoutStrict();
        });
        if (!result.aborted) clearCliVersionRefusal(asked);
        return result;
      } catch (err) {
        if (err instanceof ClaudeCliOutdatedError) noteCliVersionRefusal(asked, err.refusal, { binary: cli.binary, ran: err.ran });
        throw err;
      }
    });
  }

  private startTurn(
    cli: { command: string; binary: string },
    opts: AdapterCallOptions,
    onTextDelta?: (delta: string) => void,
    overridePrompt?: string,
  ): Promise<ModelResult> {
    const env = buildSpawnEnv();
    Object.assign(env, NO_INSTRUCTION_FILES_ENV);
    if (opts.uncached) env.DISABLE_PROMPT_CACHING = '1';

    const key = conversationKey(systemKeyOf(opts), opts.messages);
    const now = Date.now();
    const tracked = this.sessions.get(key);
    const canResume = !overridePrompt
      && tracked
      && now - tracked.lastUsedAt < SESSION_REUSE_TTL_MS
      && opts.messages.length > tracked.seenMessages;

    let prompt: string;
    /** The messages the prompt carries: their pictures go along when the call sends them (cliTurnInput). */
    let carried: MessageParam[] = opts.messages;
    let session: { flag: '--resume' | '--session-id'; id: string };
    if (overridePrompt && tracked) {
      // Corrective retry rides the same session — the broken turn is context.
      prompt = overridePrompt;
      carried = [];
      session = { flag: '--resume', id: tracked.sessionId };
    } else if (canResume && tracked) {
      // Send only the NEW tail. A tool_result tail uses the protocol envelope;
      // anything else is flattened the usual way. Leading assistant messages
      // are skipped: the CLI's transcript already contains the reply it just
      // produced — re-sending it as "Assistant: ..." text would both waste
      // tokens and invite role-confusion echo.
      let tail = opts.messages.slice(tracked.seenMessages);
      while (tail.length > 1 && tail[0].role === 'assistant') tail = tail.slice(1);
      const last = tail[tail.length - 1];
      prompt = isToolResultTurn(last)
        ? serializeToolResults(last.content)
        : serializePrompt(tail);
      carried = isToolResultTurn(last) ? [] : tail;
      session = { flag: '--resume', id: tracked.sessionId };
    } else {
      // Fresh session: replay full history, mint the id we'll resume later.
      // A corrective retry with no live session appends the nudge to the replay.
      prompt = serializePrompt(opts.messages)
        + (overridePrompt ? `\n\nUser: ${overridePrompt}` : '');
      session = { flag: '--session-id', id: randomUUID() };
    }
    if (!prompt.trim()) prompt = '(continue)';

    const turn = cliTurnInput(prompt, carried, opts.images);
    const args = [...buildArgs(opts), ...turn.args, session.flag, session.id];

    return this.runInSlot(cli, opts, args, env, turn.input, onTextDelta)
      .then((result) => {
        // Track AFTER a successful turn: the CLI now knows the whole history
        // plus the assistant turn it just produced.
        this.sessions.set(key, {
          sessionId: session.id,
          seenMessages: opts.messages.length,
          lastUsedAt: Date.now(),
        });
        this.pruneSessions();
        return result;
      })
      .catch((err) => {
        // A failed resume (dead session, evicted state) must not kill the turn:
        // drop the tracked session and retry once from scratch.
        // A refusal is the model's answer, not a broken resume: the model layer moves it on (review of the fallback).
        // Nor is a claude too old for its model: a fresh session meets the same answer.
        if (session.flag === '--resume' && !(err instanceof RefusedCallError) && !(err instanceof ClaudeCliOutdatedError)) {
          log.agent.warn('claude-cli resume failed — falling back to a fresh session', {
            error: (err as Error).message,
          });
          this.sessions.delete(key);
          // Fresh replay must carry the FULL history — an overridePrompt-only
          // prompt would strand a context-free session and then stick (it gets
          // registered below and resumed forever after).
          const freshPrompt = serializePrompt(opts.messages)
            + (overridePrompt ? `\n\nUser: ${overridePrompt}` : '');
          const freshId = randomUUID();
          const fresh = cliTurnInput(freshPrompt || '(continue)', opts.messages, opts.images);
          const freshArgs = [...buildArgs(opts), ...fresh.args, '--session-id', freshId];
          return this.runInSlot(cli, opts, freshArgs, env, fresh.input, onTextDelta)
            .then((result) => {
              this.sessions.set(key, {
                sessionId: freshId,
                seenMessages: opts.messages.length,
                lastUsedAt: Date.now(),
              });
              return result;
            });
        }
        throw err;
      });
  }

  /** Drop idle sessions; cap the map size (oldest first). */
  private pruneSessions(): void {
    const now = Date.now();
    for (const [k, s] of this.sessions) {
      if (now - s.lastUsedAt > SESSION_REUSE_TTL_MS) this.sessions.delete(k);
    }
    if (this.sessions.size > MAX_TRACKED_SESSIONS) {
      const oldest = [...this.sessions.entries()]
        .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)
        .slice(0, this.sessions.size - MAX_TRACKED_SESSIONS);
      for (const [k] of oldest) this.sessions.delete(k);
    }
  }

  /** Low-level: run one CLI subprocess and collect its stream-json output. */
  private execCli(
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    prompt: string,
    signal?: AbortSignal,
    onTextDelta?: (delta: string) => void,
    purpose?: AdapterCallOptions['purpose'],
  ): Promise<ModelResult> {
    // Aborted before it started (its caller's budget ran out in the queue):
    // nothing to spawn.
    if (signal?.aborted) return Promise.resolve(abortedResult());

    return new Promise<ModelResult>((resolve, reject) => {
      let settled = false;
      let accumulatedText = '';
      let finalResult: ClaudeStreamResult | undefined;
      let ranModel: string | undefined;
      // Claude Code's own error reply for a turn the model's safeguards refused, and a result line saying so
      // (safeguard-stop.ts). Its result line reads "success" with is_error set: the parser's isError misses it.
      let refusedReply = false;
      let refusedResult = false;
      // The model's own response the classifier stopped part way: what it writes after is not the answer.
      let classifierStopped = false;
      let stderrTail = '';
      let child: OneShotHandle | undefined;

      // A background turn (a title, a summary) is a whole `claude` process
      // nobody waits on: in the utility band when the deploy raised this server
      // above it. A turn someone waits on keeps the server's band.
      const [cmd, cmdArgs] = purpose === 'background'
        ? withUtilityQosClamp(command, args, { searchPath: env.PATH ?? '' })
        : [command, args];

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        child?.kill('SIGKILL');
        fn();
      };

      const timer = setTimeout(() => {
        finish(() => reject(new Error(`claude-cli turn timed out after ${CLI_TURN_TIMEOUT_MS}ms`)));
      }, CLI_TURN_TIMEOUT_MS);

      // Abort → kill the child and return whatever text we had. The listener
      // is removed in finish(): the signal is shared across every spawn of a
      // turn (tool rounds + retries), so leaking one listener per spawn would
      // pile up toward MaxListenersExceededWarning on long tool runs.
      let onAbort: (() => void) | undefined;
      if (signal) {
        onAbort = () => finish(() => resolve(abortedResult(accumulatedText)));
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const onExit = (code: number | null, error?: string) => {
        if (error) {
          finish(() => reject(new Error(`claude-cli spawn failed: ${error}`)));
          return;
        }
        finish(() => {
          // A refusal fails the call as before, marked so the model layer asks the next model
          // (refusal-fallback.ts); its error text is never handed on as the reply.
          // A result that ends well after a refused reply (the CLI recovered) is the answer.
          if (refusedResult || (refusedReply && !finalResult)) {
            const said = finalResult?.result || accumulatedText;
            reject(new RefusedCallError(`claude-cli reported an error: ${said || 'the model\'s safeguards refused this call'}`, ranModel, said));
            return;
          }
          // Stopped part way and went on by itself: the next family is asked; its answer stays the last resort.
          if (classifierStopped && finalResult && !finalResult.isError) {
            const answer = finalResult?.result || accumulatedText;
            reject(new RefusedCallError('claude-cli: the safety classifier stopped the model\'s response', ranModel, undefined, answer));
            return;
          }
          const failure = cliFailureOf(finalResult, accumulatedText, stderrTail, ranModel);
          if (failure) {
            reject(failure);
            return;
          }
          if (code !== 0 && !accumulatedText && !finalResult) {
            reject(new Error(`claude-cli exited ${code}: ${stderrTail || 'no output'}`));
            return;
          }
          // Prefer the canonical result text; fall back to streamed deltas.
          const text = finalResult?.result || accumulatedText;
          const content: ContentBlock[] = text
            ? [{ type: 'text', text } as ContentBlock]
            : [];
          resolve({
            content,
            stopReason: 'end_turn',
            usage: toUsageStats(finalResult, ranModel),
          });
        });
      };

      // Consume one parsed JSONL line.
      const consumeLine = (line: string) => {
        if (line.includes('"refusal"')) {
          const r = refusalOfLine(line);
          if (r === 'result') refusedResult = true;
          else if (r === 'reply') refusedReply = true;
          else if (r === 'classifier') classifierStopped = true;
        }
        const block = parseClaudeJsonlLine(line, {
          onInit: (init) => { if (init.model) ranModel = init.model; },
          onResult: (r) => { finalResult = r; },
        });
        if (!block) return;
        const blocks = Array.isArray(block) ? block : [block];
        for (const b of blocks) {
          if (b.type === 'text' && b.content) {
            accumulatedText += b.content;
            onTextDelta?.(b.content);
          }
          // tool_call / system blocks are ignored — tools are disabled, and the
          // CLI shouldn't emit them; if it does, we don't surface them.
        }
      };

      // The child is the local daemon's (oneshot-client.ts); the prompt rides
      // its stdin (text, or one stream-json user line when the call sends its
      // pictures: cliTurnInput), which closes after it. The server's cwd,
      // as when it spawned the child itself: the CLI files its transcript (and
      // so --resume finds it) under the cwd, and the daemon's own is its dir.
      startOneShot({ command: cmd, args: cmdArgs, cwd: process.cwd(), env, input: prompt, endInput: true, maxMs: CLI_TURN_TIMEOUT_MS + 30_000 }, {
        onLine: consumeLine,
        // Keep only the tail — CLI stderr can be chatty (--debug etc.).
        onStderr: (chunk) => { stderrTail = (stderrTail + chunk).slice(-2000); },
        onExit: (exit) => onExit(exit.code, exit.error),
      }).then((h) => {
        child = h;
        // Aborted or timed out while the run was starting.
        if (settled) h.kill('SIGKILL');
      }, (err: unknown) => {
        finish(() => reject(new Error(`claude-cli spawn failed: ${err instanceof Error ? err.message : String(err)}`)));
      });
    }).catch((err) => {
      log.agent.warn('claude-cli adapter turn failed', { error: (err as Error).message });
      throw err;
    });
  }
}

/** What claude says, starting nothing, on a machine whose organization manages its MCP servers (managed-mcp.json). */
const STRICT_MCP_REFUSED = /cannot use --strict-mcp-config/i;

/** Assemble the argv for a text-only `claude -p` turn on the CLI's own login. */
export function buildArgs(opts: AdapterCallOptions): string[] {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',                        // stream-json requires verbose for the full event stream
    '--include-partial-messages',       // stream text deltas as they arrive
    // Input stays default (text): we write the whole prompt to stdin and close.
    // A call that sends its pictures adds `--input-format stream-json` (cliTurnInput).
    '--tools', '',                      // disable ALL built-in tools (deny-all)
    // The caller's own prompt is all the model reads: no MCP server's tool list (every tool is off here),
    // and no hook, which may add text of its own at the start. The user's other settings, their auth
    // among them, apply as they are.
    '--strict-mcp-config',
    '--settings', '{"disableAllHooks":true}',
  ];
  // The Personal AI persona replaces the CLI's default coding-agent system prompt so
  // it answers as the Personal AI, not as a code assistant. --system-prompt (replace)
  // is verified to exist in the fork.
  let systemText = systemToText(opts.system).trim();
  // Pseudo-tool protocol: the CLI's own tools stay OFF (--tools "" above), but
  // Walnut's tools ride a strict JSON output contract appended here; the
  // adapter parses replies into synthetic tool_use blocks for loop.ts.
  if (opts.tools && opts.tools.length > 0) {
    const protocol = buildToolProtocolSection(opts.tools);
    systemText = systemText ? `${systemText}\n\n${protocol}` : protocol;
  }
  if (systemText) {
    args.push('--system-prompt', systemText);
  }
  // Only forward a model when it's a real Claude model id (subscription models
  // are Anthropic `claude-*`). Bedrock catalog ids (global.*, us.*) or the [1m]
  // context marker aren't valid CLI `--model` values → let the CLI use its default.
  // A row of the CLI's own menu (a call asked again after a refusal) goes as it is.
  const model = cliModelOf(opts);
  if (model) {
    args.push('--model', model);
  }
  return args;
}

/** The --model of a call; undefined = the CLI's own default. */
function cliModelOf(opts: AdapterCallOptions): string | undefined {
  return opts.modelVerbatim ? opts.model || undefined : normalizeCliModel(opts.model);
}

/** Which claude a command starts: the file behind its links and when it was written, so an update reads as another one. */
async function binaryIdentity(command: string): Promise<string> {
  try {
    const file = await realpath(command);
    return `${file}@${(await stat(file)).mtimeMs}`;
  } catch {
    return command;
  }
}

/**
 * The failure a finished turn reports, or null when its text is an answer. The CLI reports its own errors
 * as a SUCCESS result whose text is the error (seen live: "Failed to authenticate. API Error: 401 OAuth
 * access token has expired..."), and handing that on as the reply confuses every caller. Each is named for
 * what it is: only a sign-in error says to sign in (2026-12-22: "version 2.1.323 or newer is required", a
 * 400, read as "could not authenticate"). Anchored and length-bounded, so a real reply about one is kept.
 */
export function cliFailureOf(result: ClaudeStreamResult | undefined, streamed: string, stderrTail: string, ran?: string): Error | null {
  const text = result?.result || streamed;
  const isErrorText = !!text && text.length < 300 && /^\s*(?:failed to authenticate|api error: [45]\d\d\b|not logged in)|please run \/login/i.test(text);
  if (!result?.isError && !isErrorText) return null;
  const said = result?.isError ? result.result || stderrTail || 'unknown' : text;
  const outdated = readCliVersionRefusal(said);
  if (outdated) return new ClaudeCliOutdatedError(outdated, said, ran);
  if (/^\s*(?:failed to authenticate|api error: 40[13]\b|not logged in)|please run \/login/i.test(said)) {
    return new Error(`claude-cli could not authenticate — run \`claude\` once in a terminal to sign in (or check its Bedrock settings). CLI said: ${said.slice(0, 200)}`);
  }
  return new Error(`claude-cli reported an error: ${said}`);
}

/** All text content of a ModelResult, concatenated. */
function textOf(result: ModelResult): string {
  return result.content
    .map((b) => (b.type === 'text' ? (b as { text: string }).text : ''))
    .join('');
}

/** Conversation-stable system string for keying (protocol section excluded —
 *  it varies with the tool list, which can differ per call within one convo). */
function systemKeyOf(opts: AdapterCallOptions): string {
  return systemToText(opts.system).trim();
}

/** Flatten a system prompt (string | text blocks) into plain text. */
function systemToText(system: string | TextBlockParam[]): string {
  return typeof system === 'string'
    ? system
    : system.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
}

/**
 * No CLAUDE.md or memory file joins a call of this adapter. `claude -p` adds the user's and the folder's
 * to every prompt otherwise: about 75K tokens around a two-line one, and the model obeys them. A check
 * that asks "is this private?" then also judged by whatever a repository's rules forbid. With
 * the argv's --strict-mcp-config and hooks off, about 1K is left (measured 2026-12-30).
 */
export const NO_INSTRUCTION_FILES_ENV = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } as const;

/** Build the spawn env: inherit as-is (the CLI's auth lives in the env and in
 *  its settings file), drop only the nested-session marker. Never injects a credential. */
export function buildSpawnEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of ENV_TO_STRIP) {
    delete env[key];
  }
  // These children are the Personal AI's own turn engine, not user work
  // sessions — the marker keeps their transcripts out of the session-import
  // scan (which otherwise lists every sdk-cli transcript in a real cwd).
  env.CLAUDE_CODE_ENTRYPOINT = WALNUT_UTILITY_ENTRYPOINT;
  // The Walnut this child's `walnut` calls reach: this server's own (self-api-root.ts).
  Object.assign(env, walnutApiEnvForSession('__local__'));
  return env;
}

const CLI_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** The pictures of the user messages a prompt carries (top-level image blocks with a base64 source; a tool result's stay flattened). */
export function promptImages(messages: readonly MessageParam[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const msg of messages) {
    if (msg.role !== 'user' || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      const b = block as { type?: string; source?: { type?: string; media_type?: string; data?: unknown } };
      if (b.type !== 'image' || b.source?.type !== 'base64' || typeof b.source.data !== 'string' || !b.source.data) continue;
      if (!CLI_IMAGE_TYPES.has(b.source.media_type ?? '')) continue;
      out.push({ type: 'image', source: { type: 'base64', media_type: b.source.media_type, data: b.source.data } });
    }
  }
  return out;
}

/**
 * What one turn writes to the CLI's stdin. By default the text prompt itself in the default text
 * input mode, pictures or not (their text stays flattened by serializePrompt), as always. Only a
 * caller that asked for its pictures (`images: 'send'`, AdapterCallOptions) whose messages carry
 * some gets ONE stream-json user message (`--input-format stream-json`): the pictures as image
 * blocks, then the same text as one text block; stdin closes after it, so the CLI answers that one
 * message and exits.
 */
export function cliTurnInput(prompt: string, carried: readonly MessageParam[], send?: AdapterCallOptions['images']): { args: string[]; input: string } {
  const images = send === 'send' ? promptImages(carried) : [];
  if (images.length === 0) return { args: [], input: prompt };
  return { args: ['--input-format', 'stream-json'], input: streamJsonUserLine([...images, { type: 'text', text: prompt }]) };
}

/**
 * Serialize the Personal AI's message history into a single plain text prompt written
 * to stdin (default text input mode). The system/persona is passed separately via
 * --system-prompt. Prior turns are flattened as `User:` / `Assistant:` lines for
 * continuity; the final user turn ends the prompt so the CLI answers it.
 */
export function serializePrompt(messages: MessageParam[]): string {
  const parts: string[] = [];
  for (const msg of messages) {
    const text = messageToText(msg.content);
    if (!text.trim()) continue;
    parts.push(msg.role === 'assistant' ? `Assistant: ${text}` : `User: ${text}`);
  }
  return parts.join('\n\n');
}

/** Flatten Anthropic message content (string | blocks) into plain text.
 *  tool_use / tool_result blocks are rendered as compact tags — this provider
 *  is text-only, so we keep just enough for context continuity. */
function messageToText(content: MessageParam['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const out: string[] = [];
  for (const block of content) {
    const b = block as { type?: string; text?: string; content?: unknown; name?: string };
    if (b.type === 'text' && typeof b.text === 'string') {
      out.push(b.text);
    } else if (b.type === 'tool_use') {
      out.push(`[called tool: ${b.name ?? 'unknown'}]`);
    } else if (b.type === 'tool_result') {
      const c = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
      out.push(`[tool result: ${c}]`);
    }
  }
  return out.join('\n');
}

/** Sum usage across the two spawns of a corrective retry. */
function sumUsage(a?: UsageStats, b?: UsageStats): UsageStats | undefined {
  if (!a) return b;
  if (!b) return a;
  const add = (x?: number, y?: number) => (x ?? 0) + (y ?? 0);
  return {
    ...((b.model ?? a.model) ? { model: b.model ?? a.model } : {}),
    input_tokens: add(a.input_tokens, b.input_tokens),
    output_tokens: add(a.output_tokens, b.output_tokens),
    cache_creation_input_tokens: add(a.cache_creation_input_tokens, b.cache_creation_input_tokens),
    cache_read_input_tokens: add(a.cache_read_input_tokens, b.cache_read_input_tokens),
  };
}

/**
 * Map the CLI result line's usage into Walnut's UsageStats. `model` is the one
 * the CLI's init line says it ran, so a call asked for by alias ("haiku") is
 * recorded, and priced, as the model it resolved to.
 */
function toUsageStats(result?: ClaudeStreamResult, model?: string): UsageStats | undefined {
  const u = result?.usage;
  if (!u) return undefined;
  return {
    ...(model ? { model: model.replace(/\[1m\]$/, '') } : {}),
    input_tokens: u.input_tokens,
    output_tokens: u.output_tokens,
    cache_creation_input_tokens: u.cache_creation_input_tokens,
    cache_read_input_tokens: u.cache_read_input_tokens,
  };
}

/**
 * Return a CLI-valid `--model` value, or undefined to let the subscription pick
 * its default. Bedrock/catalog ids (`global.*`, `us.*`, `apac.*`) and the `[1m]`
 * context marker are NOT valid CLI model args, so we drop them.
 */
export function normalizeCliModel(model: string | undefined): string | undefined {
  if (!model) return undefined;
  // Strip the [1m] context-window marker the catalog / CLI init may carry.
  const stripped = model.replace(/\[1m\]$/, '');
  // Region/inference-profile prefixes are Bedrock-only; not valid for the CLI.
  if (/^(global|us|eu|apac|apne\d)\./.test(stripped)) return undefined;
  // Accept plain Anthropic ids (`claude-…`) or short aliases (`opus`, `sonnet`, `haiku`).
  if (/^claude[-.]/.test(stripped) || /^(opus|sonnet|haiku)\b/.test(stripped)) {
    return stripped;
  }
  // Anything else: safer to let the CLI use the subscription default.
  return undefined;
}

/** A stream-json line saying the safeguards refused or stopped the turn (safeguard-stop.ts refusalOfStreamLine). */
export const refusalOfLine = refusalOfStreamLine;
