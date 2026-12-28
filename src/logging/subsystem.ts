/**
 * Subsystem-scoped loggers — the main API callers use.
 *
 * Each method writes to:
 *   1. File  — JSON line via writeLogEntry()
 *   2. stderr — colored human-readable via writeTerminalLine() (terminal-sink.ts: a direct
 *      process.stderr.write, or queued off the event loop in the long-running server)
 *
 * Usage:
 *   const log = createSubsystemLogger('bus');
 *   log.info('event dispatched', { name: 'task:created' });
 *   const child = log.child('coalesce');   // tag = 'bus/coalesce'
 */

import chalk from 'chalk';
import type { LogLevel } from './levels.js';
import { shouldLog } from './levels.js';
import { writeLogEntry } from './logger.js';
import { redactSensitiveText } from './redact.js';
import { outageRepeatOf } from './outage-repeat.js';
import { writeTerminalLine } from './terminal-sink.js';

// ── Types ──

export interface SubsystemLogger {
  trace(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  fatal(message: string, meta?: Record<string, unknown>): void;
  child(subName: string): SubsystemLogger;
}

// ── Chalk formatters per level ──

type ChalkFn = (text: string) => string;

export const levelColor: Record<LogLevel, ChalkFn> = {
  trace: chalk.gray,
  debug: chalk.cyan,
  info: chalk.green,
  warn: chalk.yellow,
  error: chalk.red,
  fatal: chalk.bgRed.white,
};

const levelLabel: Record<LogLevel, string> = {
  trace: 'TRC',
  debug: 'DBG',
  info: 'INF',
  warn: 'WRN',
  error: 'ERR',
  fatal: 'FTL',
};

// ── Helpers ──

function timeStamp(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatMeta(meta: Record<string, unknown> | undefined): string {
  if (!meta || Object.keys(meta).length === 0) return '';
  // Compact single-line JSON for terminal readability
  return ' ' + chalk.dim(JSON.stringify(meta));
}

// ── Error → notification bridge ──
// A single chokepoint so EVERY log.error()/fatal() anywhere in the server can
// land in the notification center, instead of each producer hand-wiring
// addNotification. The sink is injected by server.ts at startup (dependency
// direction: logging must not import notifications/store — everything imports
// logging, so that edge would be a cycle). CLI commands / daemons / tests that
// never set a sink are unaffected.

export interface ErrorNotifyPayload {
  subsystem: string;
  message: string;
  meta?: Record<string, unknown>;
}

// The sink lives on globalThis, NOT in module state: external plugins are
// esbuild-bundled with their own COPY of this module (integration-loader
// rebases + inlines src/ imports), so a module-level variable would be a
// different instance per bundle and plugin errors (the biggest producer —
// external plugin sync) would silently miss the sink.
const ERROR_SINK_KEY = Symbol.for('open-walnut.errorNotificationSink');
type GlobalWithSink = { [ERROR_SINK_KEY]?: ((payload: ErrorNotifyPayload) => void) | null };

let inErrorSink = false;

/** Install (or clear, with null) the error→notification sink. */
export function setErrorNotificationSink(
  sink: ((payload: ErrorNotifyPayload) => void) | null,
): void {
  (globalThis as GlobalWithSink)[ERROR_SINK_KEY] = sink;
}

function forwardToErrorSink(
  subsystem: string,
  message: string,
  meta?: Record<string, unknown>,
): void {
  const sink = (globalThis as GlobalWithSink)[ERROR_SINK_KEY];
  // Reentrancy guard: if the sink itself logs an error (e.g. the notification
  // store failing to write), don't loop back into the sink.
  if (!sink || inErrorSink) return;
  // The notification store's own logger — a store write failure logged at
  // error level must never try to write another notification.
  if (subsystem.startsWith('notif')) return;
  inErrorSink = true;
  try {
    sink({ subsystem, message, meta });
  } catch {
    // The sink must never break logging.
  } finally {
    inErrorSink = false;
  }
}

// ── Warn/error tap ──
// The health monitor counts every warn and error line by its kind
// (src/core/health-monitor/signature.ts). On globalThis for the same reason as
// the sink above: a plugin bundle has its own copy of this module.
const LEVEL_TAP_KEY = Symbol.for('open-walnut.logLevelTap');
export type LogLevelTap = (level: 'warn' | 'error' | 'fatal', subsystem: string, message: string) => void;
type GlobalWithTap = { [LEVEL_TAP_KEY]?: LogLevelTap | null };
let inLevelTap = false;

/** Install (or clear, with null) the warn/error tap. */
export function setLogLevelTap(tap: LogLevelTap | null): void {
  (globalThis as GlobalWithTap)[LEVEL_TAP_KEY] = tap;
}

function forwardToLevelTap(level: 'warn' | 'error' | 'fatal', subsystem: string, message: string): void {
  const tap = (globalThis as GlobalWithTap)[LEVEL_TAP_KEY];
  if (!tap || inLevelTap) return;
  inLevelTap = true;
  try { tap(level, subsystem, message); } catch { /* the tap must never break logging */ } finally { inLevelTap = false; }
}

// ── Problem tap ──
// Every warn and error line with its meta, for a watcher that recognizes one kind of failure
// whichever catch logged it (core/task-cache-rows.ts: a write to the frozen task store, caught by
// any of dozens of timer ticks). On globalThis for the same reason as the sink above.
const PROBLEM_TAP_KEY = Symbol.for('open-walnut.loggedProblemTap');
export type LoggedProblemTap = (subsystem: string, message: string, meta: Record<string, unknown> | undefined) => void;
type GlobalWithProblemTap = { [PROBLEM_TAP_KEY]?: LoggedProblemTap | null };
let inProblemTap = false;

/** Install (or clear, with null) the problem tap. */
export function setLoggedProblemTap(tap: LoggedProblemTap | null): void {
  (globalThis as GlobalWithProblemTap)[PROBLEM_TAP_KEY] = tap;
}

function forwardToProblemTap(subsystem: string, message: string, meta: Record<string, unknown> | undefined): void {
  const tap = (globalThis as GlobalWithProblemTap)[PROBLEM_TAP_KEY];
  // The tap may log a line of its own: that one is not looked at again.
  if (!tap || inProblemTap) return;
  inProblemTap = true;
  try { tap(subsystem, message, meta); } catch { /* the tap must never break logging */ } finally { inProblemTap = false; }
}

/** The fields every file line starts with; a meta field of the same name never replaces one. */
const ENTRY_FIELDS = ['time', 'level', 'subsystem', 'message'] as const;

/**
 * A line's meta as written to the file: a field named like one of the line's own (ENTRY_FIELDS)
 * goes under `meta<Name>` (`message` -> `metaMessage`). 2026-11-21: `{ message: err.message }`
 * replaced the line's own words in the file, so "gateway-result send failed" (a log-spike alarm
 * named it) was nowhere to be found there; only the error it carried was.
 */
export function entryMeta(meta?: Record<string, unknown>): Record<string, unknown> {
  if (!meta) return {};
  const keys = Object.keys(meta);
  if (keys.length === 0) return {};
  if (!ENTRY_FIELDS.some((k) => k in meta)) return meta;
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const own = (ENTRY_FIELDS as readonly string[]).includes(k);
    out[own ? `meta${k[0]!.toUpperCase()}${k.slice(1)}` : k] = meta[k];
  }
  return out;
}

let unnamed: readonly string[] = [];
const withoutNames = (text: string): string => unnamed.reduce((s, name) => s.replaceAll(name, 'a task kept unnamed'), text);
/** Ids no log line of this server says from now on, whoever writes it: of tasks the user keeps from every agent. */
export const keepUnnamed = (ids: readonly string[]): void => { unnamed = [...new Set([...unnamed, ...ids])]; };

function emit(
  level: LogLevel,
  subsystem: string,
  message: string,
  meta?: Record<string, unknown>,
): void {
  // Level gate — FIRST thing, before any work. On the streaming hot path a
  // single live session emits tens of thousands of `debug` text-delta lines;
  // below the configured threshold we must do ZERO work (no JSON.stringify, no
  // synchronous stderr write, no redaction regex) or the event loop starves and
  // unrelated HTTP requests stall for 15 s. Default threshold is `info`.
  // A warn/error that only repeats a host's link outage already told in its window
  // goes at info, saying so (outage-repeat.ts): one outage, not one error per session.
  let repeatOf: string | null = null;
  if (level === 'warn' || level === 'error') {
    repeatOf = outageRepeatOf(level, subsystem, message, meta);
    if (repeatOf) level = 'info';
  }
  if (!shouldLog(level)) return;
  if (repeatOf) meta = { ...meta, outageRepeat: repeatOf };

  if (unnamed.length) { message = withoutNames(message); if (meta) meta = JSON.parse(withoutNames(JSON.stringify(meta, (_k, v) => (v instanceof Error ? String(v) : v)))) as Record<string, unknown>; }

  const now = new Date();

  // 1. File — structured JSON line (redaction happens inside writeLogEntry)
  writeLogEntry({
    time: now.toISOString(),
    level,
    subsystem,
    message,
    ...entryMeta(meta),
  });

  // 2. Error/fatal → notification center (sink injected by server.ts; no-op elsewhere)
  if (level === 'error' || level === 'fatal') {
    forwardToErrorSink(subsystem, message, meta);
  }
  if (level === 'warn' || level === 'error' || level === 'fatal') {
    forwardToLevelTap(level, subsystem, message);
    forwardToProblemTap(subsystem, message, meta);
  }

  // 3. Terminal (stderr) — colored human-readable. Queued in the server (terminal-sink.ts): a
  // synchronous write per line held the loop 1.4 s after a wake on 2026-12-15.
  try {
    const colorFn = levelColor[level];
    const tag = chalk.bold(`[${subsystem}]`);
    const lbl = colorFn(levelLabel[level]);
    const ts = chalk.dim(timeStamp(now));
    const metaStr = formatMeta(meta);
    const line = redactSensitiveText(`${ts} ${lbl} ${tag} ${message}${metaStr}\n`);
    writeTerminalLine(line);
  } catch {
    // Never let stderr failures propagate — pipe may be broken.
  }
}

// ── Factory ──

export function createSubsystemLogger(subsystem: string): SubsystemLogger {
  const logger: SubsystemLogger = {
    trace: (msg, meta) => emit('trace', subsystem, msg, meta),
    debug: (msg, meta) => emit('debug', subsystem, msg, meta),
    info: (msg, meta) => emit('info', subsystem, msg, meta),
    warn: (msg, meta) => emit('warn', subsystem, msg, meta),
    error: (msg, meta) => emit('error', subsystem, msg, meta),
    fatal: (msg, meta) => emit('fatal', subsystem, msg, meta),
    child(subName: string): SubsystemLogger {
      return createSubsystemLogger(`${subsystem}/${subName}`);
    },
  };
  return logger;
}
