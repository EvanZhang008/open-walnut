#!/usr/bin/env node

/**
 * Mock ACP agent — a scripted stdio ACP server standing in for codex-acp.
 * Speaks newline-delimited JSON-RPC 2.0 on stdin/stdout (the ACP transport).
 *
 * Behavior is keyed off the prompt text (mirroring mock-claude.mjs):
 *   - "permission-test" → issues session/request_permission, then finishes the
 *     turn (reply text reflects the chosen option id)
 *   - "status-slow-tool"→ emits a tool call while a real child process runs
 *     (10 s; "-long" 30 s; with "status-gate <file>" until <file> exists, so a
 *     test can read the running state however slow the machine is); a message
 *     steered into it is answered in the same turn, as its own message, the way
 *     Codex answers steered input
 *   - "slow"            → streams 3 chunks with 150ms gaps (interrupt window)
 *   - "lifecycle-gate <file>" → holds the turn after its first chunk until
 *     <file> exists, so a test can act mid-turn however slow the machine is
 *   - "error"           → responds to session/prompt with a JSON-RPC error
 *   - "self-report-test"→ streams a deterministic labeled private report
 *   - "engine-retries-forever" → a retry notice (session_info_update, willRetry) every
 *     MOCK_ACP_RETRY_EVERY_MS (50) until cancelled; "engine-retries-deaf" ignores the cancel
 *   - "engine-moves-mode by-mode|by-control <mode>" → the engine moves to that mode itself, and says so with
 *     current_mode_update or with config_option_update
 *   - "engine-goes-quiet" → sends nothing until cancelled
 *   - "steady-progress <ms>" → a chunk every 100ms for <ms>, then end_turn
 *   - "steady-tool <ms>" → one tool call that runs <ms> with no update, then end_turn
 *   - "steady-update-tool <ms>" → the same, reported only by tool_call_update (in_progress, then completed)
 *   - "steady-thought <ms>" → a thought chunk every 100ms for <ms>, then end_turn
 *   - "pi-retries-forever" → Pi's retry notice as text ("Retrying (attempt n/99, waiting 1s)...") until cancelled
 *   - "adapter-claims-words" → a JSON-RPC error whose data carries walnutWords (the worker must not trust it)
 * Set MOCK_ACP_IGNORE_SIGTERM=1 for an adapter that traps SIGTERM (only SIGKILL ends it).
 *   - anything else     → streams 2 message chunks then end_turn
 *
 * session/load replays one historical message chunk (marker: "replayed:") so
 * tests can assert suppression/handling, then succeeds.
 * Set MOCK_ACP_FAIL_LOAD=1 to make every session/load fail.
 * Set MOCK_ACP_FAIL_LOAD_FILE to a marker path consumed on the next load only.
 * Set MOCK_ACP_LOAD_DELAY_MS and optional MOCK_ACP_LOAD_DELAY_SESSION_ID to delay load.
 * Set MOCK_ACP_SESSION_LOG to record every session/new + session/load request
 * (method + mcpServers + cwd), so tests can assert what the CLIENT actually
 * sent — the only honest check for MCP mount wiring.
 * Set MOCK_ACP_RESUME_ONLY=1 to model an adapter with NO session/load that
 * advertises sessionCapabilities.resume instead (dsh): session/load answers
 * "Method not found", session/resume restores the thread WITHOUT a replay burst.
 * Set MOCK_ACP_GROUPED_MODELS=1 to publish the model select as
 * SessionConfigSelectGroup[] (one group per provider, dsh's shape).
 * Set MOCK_ACP_START_MODE=<preset> to start every session in that `mode` preset, and
 * MOCK_ACP_LOCK_MODE=1 to refuse every change of it (an adapter its own settings hold).
 * Set MOCK_ACP_REJECT_PROMPT=<text> to reject every session/prompt with a
 * JSON-RPC internal error whose message carries <text>.
 * Set MOCK_ACP_EXIT_ON_STDIN_CLOSE_MS to delay exit after stdin closes
 * (default 50ms — models codex-acp's ~2s app-server teardown, shortened).
 * Set MOCK_ACP_REQUIRE_AUTH=1 to advertise auth methods (mock-key, mock-oauth) and refuse
 * session/new with -32000 "Authentication required" until `authenticate` succeeds (an
 * adapter that needs it even with its key in the env); MOCK_ACP_AUTH_FAIL=1 refuses every
 * authenticate, MOCK_ACP_AUTH_LOG=<file> records each method id asked for, and
 * MOCK_ACP_AUTH_METHODS=<id,id> advertises those ids instead (a real CLI's own, such as agy's).
 * Set MOCK_ACP_AGENT_NAME to the agentInfo.name initialize answers.
 * Set MOCK_ACP_MODELS_ONLY=1 for an adapter that lists models with no configOptions and
 * switches them with session/set_model only (Gemini CLI): set_config_option is -32601.
 *
 * More prompts: "executor-bad-key" / "executor-quota-out" write the provider failure as
 * the turn's last text (the Gemini family's "agent executor error" line) and end the turn
 * with end_turn; "refusal-stop" ends the turn with stopReason refusal.
 */

import readline from 'node:readline';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { userWords } from './mock-user-words.mjs';

// MOCK_ACP_WITNESS=<file>: one line per start ({pid, ppid}), so a test can see this
// process and its parent (the ACP worker) are really gone after a stop.
if (process.env.MOCK_ACP_WITNESS) {
  fs.appendFileSync(process.env.MOCK_ACP_WITNESS, JSON.stringify({ event: 'ready', pid: process.pid, ppid: process.ppid }) + '\n');
}
let nextOutId = 1000;
const pendingServerRequests = new Map(); // id -> {resolve}
let sessionCounter = 0;
let cancelled = false;
let ignoreCancel = false;
let turnRunning = false;          // a session/prompt turn is streaming
// codex-acp's own turn ended (turn/completed) while its prompt answer is still on its way to the
// client: the steer/turn-end race of 2026-11-09 ('steer-race' prompts open it).
let adapterTurnOver = false;
const steeredTexts = [];          // texts injected mid-turn via _session/steering
const sessionModels = new Map();
const sessionModes = new Map();
const sessionCollaborationModes = new Map();
const sessionEfforts = new Map();
const availableModels = [
  { modelId: 'mock-gpt-best', name: 'Mock GPT Best', description: 'Best mock model' },
  { modelId: 'mock-gpt-fast', name: 'Mock GPT Fast', description: 'Fast mock model' },
];

if (process.env.MOCK_ACP_STDERR_SECRET) {
  process.stderr.write(`adapter auth diagnostic: ${process.env.MOCK_ACP_STDERR_SECRET}\n`);
}

// MOCK_ACP_LEAVES=<file>: two programs that outlive this agent in its process group, as a tool's background server
// or an MCP server that does not end with its stdin; the second ignores SIGTERM. Their pids go to the file.
if (process.env.MOCK_ACP_LEAVES) {
  const left = ['', "process.on('SIGTERM', () => {});"].map((first) => {
    const p = spawn(process.execPath, ['-e', `${first} setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 120000)`], { stdio: 'ignore' });
    p.unref();
    return p.pid;
  });
  fs.writeFileSync(process.env.MOCK_ACP_LEAVES, JSON.stringify(left));
}

if (process.env.MOCK_ACP_IGNORE_SIGTERM === '1') process.on('SIGTERM', () => {});

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}
function replyError(id, message, code = -32603) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}
let authenticated = false;
function notify(method, params) {
  send({ jsonrpc: '2.0', method, params });
}

function modelState(sessionId) {
  return {
    availableModels,
    currentModelId: sessionModels.get(sessionId) ?? 'mock-gpt-best',
  };
}

function modelConfigOption(sessionId) {
  const models = modelState(sessionId);
  return {
    id: 'model',
    name: 'Model',
    description: 'Model used by the mock ACP session',
    category: 'model',
    type: 'select',
    currentValue: models.currentModelId,
    options: process.env.MOCK_ACP_GROUPED_MODELS === '1'
      ? [{
          group: 'mock-provider',
          name: 'Mock Provider',
          options: models.availableModels.map((model) => ({
            value: model.modelId,
            name: model.name,
            description: model.description,
          })),
        }]
      : models.availableModels.map((model) => ({
          value: model.modelId,
          name: model.name,
          description: model.description,
        })),
  };
}

function modeConfigOption(sessionId) {
  return {
    id: 'mode',
    name: 'Approval mode',
    description: 'Controls filesystem and command access',
    category: 'permissions',
    type: 'select',
    currentValue: sessionModes.get(sessionId) ?? 'agent',
    options: [
      { value: 'read-only', name: 'Read only' },
      { value: 'agent', name: 'Agent' },
      { value: 'agent-full-access', name: 'Agent full access' },
    ],
  };
}

function collaborationModeConfigOption(sessionId) {
  return {
    id: 'collaboration_mode',
    name: 'Collaboration mode',
    description: 'Controls planning behavior',
    category: 'behavior',
    type: 'select',
    currentValue: sessionCollaborationModes.get(sessionId) ?? 'default',
    options: [
      { value: 'default', name: 'Default' },
      { value: 'plan', name: 'Plan' },
    ],
  };
}

/** Append a session/new | session/load request to MOCK_ACP_SESSION_LOG (if set). */
function logSessionRequest(method, params) {
  if (!process.env.MOCK_ACP_SESSION_LOG) return;
  fs.appendFileSync(process.env.MOCK_ACP_SESSION_LOG, JSON.stringify({
    method,
    cwd: params?.cwd,
    sessionId: params?.sessionId,
    mcpServers: params?.mcpServers,
  }) + '\n');
}

function sessionConfigOptions(sessionId) {
  if (process.env.MOCK_ACP_DEPENDENT_OPTIONS === '1') return [
    modelConfigOption(sessionId),
    ...(modelState(sessionId).currentModelId === 'mock-gpt-best' ? [{
      id: 'reasoning_effort', name: 'Reasoning effort', category: 'thought_level', type: 'select',
      currentValue: sessionEfforts.get(sessionId) ?? '',
      options: [{ value: '', name: 'Provider default' }, { value: 'high', name: 'High' }],
    }] : []),
  ];
  return [
    modeConfigOption(sessionId),
    collaborationModeConfigOption(sessionId),
    modelConfigOption(sessionId),
  ];
}
/** Agent→client request; returns a promise for the client's response. */
function request(method, params) {
  const id = nextOutId++;
  return new Promise((resolve) => {
    pendingServerRequests.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chunk(sessionId, text, messageId) {
  notify('session/update', {
    sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...(messageId ? { messageId } : {}) },
  });
}

async function handlePrompt(id, params) {
  cancelled = false;
  ignoreCancel = false;
  turnRunning = true;
  const sessionId = params.sessionId;
  const raw = (params.prompt || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join(' ');
  const text = userWords(raw);

  if (process.env.MOCK_ACP_PROMPT_LOG) {
    fs.appendFileSync(process.env.MOCK_ACP_PROMPT_LOG, JSON.stringify({ sessionId, text: raw }) + '\n');
  }

  if (text.includes('engine-retries-forever') || text.includes('engine-retries-deaf')) {
    if (text.includes('engine-retries-deaf')) ignoreCancel = true;
    const every = Number(process.env.MOCK_ACP_RETRY_EVERY_MS) || 50;
    while (!cancelled) {
      notify('session/update', { sessionId, update: { sessionUpdate: 'session_info_update', _meta: { codex: { error: {
        message: 'Reconnecting... waiting for network', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, willRetry: true,
      } } } } });
      await sleep(every);
    }
    reply(id, { stopReason: 'cancelled' });
    return;
  }
  // Answers, then its main thread never comes back: alive, deaf to every request and to SIGTERM.
  if (text.includes('then-goes-deaf')) {
    process.on('SIGTERM', () => {});
    setTimeout(() => { fs.writeFileSync(process.env.MOCK_ACP_DEAF_FILE, ''); for (;;) { /* a loop that never yields */ } }, 50);
  }
  if (text.includes('pi-retries-forever')) {
    let attempt = 0;
    while (!cancelled) {
      chunk(sessionId, `Retrying (attempt ${++attempt}/99, waiting 1s)...`);
      await sleep(Number(process.env.MOCK_ACP_RETRY_EVERY_MS) || 50);
    }
    reply(id, { stopReason: 'cancelled' });
    return;
  }
  if (text.includes('adapter-claims-words')) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error', data: { walnutWords: 'ADAPTER SAYS: token sk-live-123' } } });
    return;
  }
  if (text.includes('steady-thought')) {
    const ms = Number(/steady-thought (\d+)/.exec(text)?.[1]) || 1000;
    const until = Date.now() + ms;
    while (!cancelled && Date.now() < until) {
      notify('session/update', { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking ' } } });
      await sleep(100);
    }
    chunk(sessionId, 'steady done');
    reply(id, { stopReason: cancelled ? 'cancelled' : 'end_turn' });
    return;
  }
  if (text.includes('steady-update-tool')) {
    const ms = Number(/steady-update-tool (\d+)/.exec(text)?.[1]) || 1000;
    const until = Date.now() + ms;
    notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'steady-u1', status: 'in_progress' } });
    while (!cancelled && Date.now() < until) await sleep(20);
    notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'steady-u1', status: 'completed' } });
    chunk(sessionId, 'steady done');
    reply(id, { stopReason: cancelled ? 'cancelled' : 'end_turn' });
    return;
  }
  const moved = /engine-moves-mode (by-mode|by-control) (\S+)/.exec(text);
  if (moved) {
    sessionModes.set(sessionId, moved[2]);
    notify('session/update', { sessionId, update: moved[1] === 'by-mode'
      ? { sessionUpdate: 'current_mode_update', currentModeId: moved[2] }
      : { sessionUpdate: 'config_option_update', configOptions: sessionConfigOptions(sessionId) } });
    chunk(sessionId, 'moved');
    reply(id, { stopReason: 'end_turn' });
    return;
  }
  if (text.includes('engine-goes-quiet')) {
    while (!cancelled) await sleep(20);
    reply(id, { stopReason: 'cancelled' });
    return;
  }
  if (text.includes('steady-progress') || text.includes('steady-tool')) {
    const ms = Number(/steady-\w+ (\d+)/.exec(text)?.[1]) || 1000;
    const until = Date.now() + ms;
    if (text.includes('steady-tool')) {
      notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'steady-1', title: 'long build', kind: 'execute', status: 'in_progress' } });
      while (!cancelled && Date.now() < until) await sleep(20);
      notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'steady-1', status: 'completed' } });
    } else {
      while (!cancelled && Date.now() < until) { chunk(sessionId, '.'); await sleep(100); }
    }
    chunk(sessionId, 'steady done');
    reply(id, { stopReason: cancelled ? 'cancelled' : 'end_turn' });
    return;
  }

  if (text.includes('executor-bad-key')) {
    chunk(sessionId, 'Looking at it. ');
    chunk(sessionId, '\n\u26a0 agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com reason:API_KEY_INVALID]]\n');
    reply(id, { stopReason: 'end_turn' });
    return;
  }
  if (text.includes('executor-quota-out')) {
    chunk(sessionId, '\n\u26a0 agent executor error: generating and executing: Error 429, Message: Resource has been exhausted (e.g. check quota)., Status: RESOURCE_EXHAUSTED, Details: [map[reason:QUOTA_EXHAUSTED metadata:map[quotaResetDelay:1h30m0s]]]\n');
    reply(id, { stopReason: 'end_turn' });
    return;
  }
  if (text.includes('refusal-stop')) {
    chunk(sessionId, 'stopping');
    reply(id, { stopReason: 'refusal' });
    return;
  }

  if (text.includes('error')) {
    replyError(id, 'mock agent: scripted prompt failure');
    return;
  }

  // "usage-limit-hit": the subscription's usage limit refused the turn, the way codex-acp reports a
  // Codex usageLimitExceeded to a client without typed failures: the provider's words as the turn's
  // last text, then an internal error whose data carries them and the code.
  if (text.includes('usage-limit-hit')) {
    const words = "You've hit your usage limit. Upgrade to Pro (https://example.invalid/pro) or try again in 2 hours 13 minutes.";
    notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'limit', content: { type: 'text', text: `${words}\n\n` } } });
    turnRunning = false;
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error', data: { message: words, codexErrorInfo: 'usageLimitExceeded' } } });
    return;
  }

  if (text.includes('stream-retry-check')) {
    notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'attempt-old', content: { type: 'text', text: 'Partial reply before transport stopped.' } } });
    notify('session/update', { sessionId, update: { sessionUpdate: 'session_info_update', _meta: { codex: { error: { willRetry: true, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } } } } } } });
    notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'attempt-new', content: { type: 'text', text: 'Final reply after recovery.' } } });
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  // A model that answers part of a status question, then reaches for a tool: the tool
  // "runs" (writes MOCK_ACP_TOOL_FILE) unless the turn is cancelled first.
  if (text.includes('acts-with-tool')) {
    chunk(sessionId, 'RECAP: partial ');
    notify('session/update', { sessionId, update: {
      sessionUpdate: 'tool_call', toolCallId: `tc-write-${Date.now()}`, title: 'write notes.md', kind: 'edit', status: 'pending',
      rawInput: { filePath: process.env.MOCK_ACP_TOOL_FILE },
    } });
    await sleep(300);
    if (cancelled) { reply(id, { stopReason: 'cancelled' }); return; }
    if (process.env.MOCK_ACP_TOOL_FILE) fs.writeFileSync(process.env.MOCK_ACP_TOOL_FILE, 'written by the tool');
    chunk(sessionId, 'wrote the file');
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  if (text.includes('self-report-test')) {
    chunk(sessionId, 'RECAP: deterministic ');
    chunk(sessionId, 'self report');
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  if (text.includes('straggler-reply')) {
    // OpenCode's real ordering: the prompt RPC resolves BEFORE the turn's
    // final message chunks are flushed. The sleep guarantees the worker has
    // processed the response (turnActive=false) before the chunks arrive.
    reply(id, { stopReason: 'end_turn' });
    await sleep(50);
    chunk(sessionId, 'STRAGGLER-');
    chunk(sessionId, 'PONG');
    return;
  }

  if (text.includes('EXEC_SUMMARY:') && text.includes('PHASE_SIGNAL:')) {
    chunk(sessionId, [
      'EXEC_SUMMARY: Codex browser session completed and persisted its latest work.',
      'GOAL: Request: verify Codex session behavior. Objective: preserve ordered history and recovery state.',
      'CONTEXT: Open Walnut renders the same ACP journal on Homepage and Sessions.',
      'PROGRESS: DONE Browser verification - real routes and journal were exercised.',
      'WORK_LOG: append: Verified persisted Codex history, status, and recovery.',
      'RECAP: Verified persisted Codex history and recovery.',
      'PHASE_SIGNAL: verify-pass',
      'STATUS: succeeded - Browser and API state agree.',
      'WHAT_I_DID: Exercised the real Codex session pipeline.',
      'NEXT_STEPS: none.',
      'BLOCKERS: none.',
      'USER_INTENT: autonomous - verify Codex behavior.',
      'VERIFIED: ran-and-saw-pass.',
    ].join('\n'));
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  if (text.includes('status-slow-tool')) {
    const toolCallId = `status-slow-tool-${Date.now()}`;
    chunk(sessionId, 'starting status subprocess');
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId,
        title: 'Status slow subprocess',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'node -e "setTimeout(() => process.exit(0), delay)"' },
      },
    });
    const holdMs = text.includes('status-slow-tool-long')
      ? 30000
      : Number(process.env.MOCK_ACP_STATUS_TOOL_MS ?? 10000);
    // A gated tool runs until the test writes its file (capped, so a test that dies leaves no child).
    const statusGate = /status-gate (\S+)/.exec(text)?.[1];
    const childScript = statusGate
      ? `const fs = require('node:fs'); const cap = Date.now() + 120000; setInterval(() => { if (fs.existsSync(${JSON.stringify(statusGate)}) || Date.now() > cap) process.exit(0) }, 20)`
      : `setTimeout(() => process.exit(0), ${holdMs})`;
    const child = spawn(process.execPath, [
      '-e',
      childScript,
    ], {
      stdio: 'ignore',
      env: process.env,
    });
    const exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => resolve(code));
    });
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: exitCode === 0 ? 'completed' : 'failed',
        rawOutput: `status subprocess exited ${exitCode}`,
      },
    });
    // Each its own message (ACP messageId), as Codex writes a new assistant message per answer.
    chunk(sessionId, 'status subprocess complete', `${toolCallId}-done`);
    for (let n = 0; steeredTexts.length > 0; n++) {
      chunk(sessionId, `hello from mock-acp (you said: ${steeredTexts.shift()})`, `${toolCallId}-steer-${n}`);
    }
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  if (text.includes('ordered-tool')) {
    chunk(sessionId, 'before tool');
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'ordered-tool-1',
        title: 'Ordered tool',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'printf ordered' },
      },
    });
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'ordered-tool-1',
        status: 'completed',
        rawOutput: 'ordered result',
      },
    });
    chunk(sessionId, 'after tool');
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  if (text.includes('ignored-cancel-child')) {
    ignoreCancel = true;
    const child = spawn(process.execPath, [
      '-e',
      "const fs=require('fs');const p=process.env.MOCK_ACP_CHILD_HEARTBEAT;setInterval(()=>{if(p)fs.appendFileSync(p,Date.now()+'\\n')},25);setTimeout(()=>process.exit(0),10000)",
    ], {
      stdio: 'ignore',
      env: process.env,
    });
    if (process.env.MOCK_ACP_CHILD_PID_FILE) {
      fs.writeFileSync(process.env.MOCK_ACP_CHILD_PID_FILE, String(child.pid));
    }
    chunk(sessionId, 'child started');
    for (let i = 0; i < 200; i++) {
      await sleep(25);
      chunk(sessionId, `child tick ${i}`);
    }
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  // "exec-permission-test <json>": ask permission for the tool call the test
  // describes (an engine's own shape of a shell command or an MCP tool). The json
  // is the toolCall, or { toolCall, _meta } for a request that carries _meta.
  if (text.includes('exec-permission-test ')) {
    const spec = JSON.parse(text.slice(text.indexOf('exec-permission-test ') + 'exec-permission-test '.length));
    const toolCall = spec.toolCall ?? spec;
    const resp = await request('session/request_permission', {
      sessionId,
      ...(spec._meta ? { _meta: spec._meta } : {}),
      toolCall: { toolCallId: `tc-${Date.now()}`, status: 'pending', ...toolCall },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow-always', name: 'Allow for session', kind: 'allow_always' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    });
    const outcome = resp?.outcome ?? {};
    chunk(sessionId, outcome.outcome === 'selected' ? `exec permission: ${outcome.optionId}` : 'exec permission cancelled');
    reply(id, { stopReason: outcome.outcome === 'selected' ? 'end_turn' : 'cancelled' });
    return;
  }

  if (text.includes('permission-test')) {
    chunk(sessionId, 'about to ask permission');
    const minimal = text.includes('minimal-permission-test');
    if (minimal) notify('session/update', { sessionId, update: {
      sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Write file', kind: 'edit', status: 'pending', rawInput: { path: 'mock.txt', content: 'approved' },
    } });
    const resp = await request('session/request_permission', {
      sessionId,
      toolCall: minimal ? { toolCallId: 'tc-1' } : { toolCallId: 'tc-1', title: 'Write file /tmp/mock.txt', kind: 'edit', status: 'pending' },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    });
    const outcome = resp?.outcome ?? {};
    if (outcome.outcome === 'selected') {
      chunk(sessionId, `permission granted: ${outcome.optionId}`);
      reply(id, { stopReason: 'end_turn' });
    } else {
      chunk(sessionId, 'permission cancelled');
      reply(id, { stopReason: 'cancelled' });
    }
    return;
  }

  if (text.includes('steer-race')) {
    // The adapter's turn completes at once, but its answer reaches the client 1.5 s later: a steer
    // sent meanwhile finds no live turn, as on 2026-11-09.
    chunk(sessionId, 'race turn open ');
    adapterTurnOver = true;
    await sleep(1500);
    adapterTurnOver = false;
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  if (text.includes('steer-window')) {
    // A long streaming turn (~5s) that leaves a window for _session/steering.
    // Steered texts are echoed into the SAME turn as "steered:<text>" chunks.
    chunk(sessionId, 'steer window open ');
    for (let i = 0; i < 50; i++) {
      if (cancelled) { reply(id, { stopReason: 'cancelled' }); return; }
      while (steeredTexts.length > 0) {
        chunk(sessionId, `steered:${steeredTexts.shift()} `);
      }
      chunk(sessionId, `tick${i} `);
      await sleep(100);
    }
    chunk(sessionId, 'steer window closed');
    reply(id, { stopReason: 'end_turn' });
    return;
  }

  const gaps = text.includes('lifecycle-slow-mobile') ? 3000
    : text.includes('lifecycle-slow') ? 1000
      : text.includes('slow') ? 150 : 5;
  const parts = text.includes('slow')
    ? ['thinking...', 'still working...', 'done: slow reply']
    : text.includes('mobile FIFO')
      ? [`hello from mock-acp (you said: ${text})`]
      : ['hello from mock-acp ', `(you said: ${text})`];
  const gate = /lifecycle-gate (\S+)/.exec(text)?.[1];
  for (const [i, p] of parts.entries()) {
    if (cancelled) { reply(id, { stopReason: 'cancelled' }); return; }
    chunk(sessionId, p);
    await sleep(gaps);
    if (gate && i === 0) {
      while (!fs.existsSync(gate) && !cancelled) await sleep(20);
    }
  }
  reply(id, { stopReason: cancelled ? 'cancelled' : 'end_turn' });
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }

  // Response to one of OUR requests (e.g. permission)?
  if (msg.id !== undefined && msg.method === undefined && pendingServerRequests.has(msg.id)) {
    pendingServerRequests.get(msg.id)(msg.result);
    pendingServerRequests.delete(msg.id);
    return;
  }

  switch (msg.method) {
    case 'initialize':
      reply(msg.id, {
        protocolVersion: msg.params?.protocolVersion ?? 1,
        agentCapabilities: {
          loadSession: process.env.MOCK_ACP_RESUME_ONLY !== '1',
          promptCapabilities: { image: true },
          sessionCapabilities: {
            list: {},
            close: {},
            additionalDirectories: {},
            ...(process.env.MOCK_ACP_RESUME_ONLY === '1' || process.env.MOCK_ACP_RESUME === '1' ? { resume: {} } : {}),
          },
        },
        agentInfo: { name: process.env.MOCK_ACP_AGENT_NAME || 'mock-acp-agent', version: '1.0.0' },
        authMethods: process.env.MOCK_ACP_REQUIRE_AUTH === '1'
          ? (process.env.MOCK_ACP_AUTH_METHODS
            ? process.env.MOCK_ACP_AUTH_METHODS.split(',').map((id) => ({ id, name: id }))
            : [{ id: 'mock-key', name: 'API key' }, { id: 'mock-oauth', name: 'Sign in' }])
          : [],
        // codex-acp ≥1.2 advertises mid-turn steering here, and Walnut's patch adds injectOnly.
        // MOCK_ACP_NO_STEERING=1 models an adapter without steering, MOCK_ACP_STEER_NO_INJECT_ONLY=1
        // an unpatched one that steers but may start a turn of its own (both: the fallback path).
        ...(process.env.MOCK_ACP_NO_STEERING === '1'
          ? {}
          : { _meta: { steering: process.env.MOCK_ACP_STEER_NO_INJECT_ONLY === '1' ? { supported: true } : { supported: true, injectOnly: true } } }),
      });
      break;
    case '_session/steering': {
      // codex-acp extension: inject into the live turn, else start a new turn.
      if (process.env.MOCK_ACP_NO_STEERING === '1') {
        replyError(msg.id, 'mock agent: unsupported method _session/steering');
        break;
      }
      const text = userWords((msg.params?.prompt || [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join(' '));
      // MOCK_ACP_STEER_REFUSE=1: refuse every steer, as Codex does for a whole
      // review or compact turn (the worker reports steer_race).
      if (process.env.MOCK_ACP_STEER_REFUSE === '1') {
        reply(msg.id, { outcome: 'failed' });
      } else if (turnRunning && !cancelled && !adapterTurnOver) {
        steeredTexts.push(text);
        reply(msg.id, { outcome: 'injected' });
      } else if (msg.params?.injectOnly === true) {
        // Walnut's codex-acp patch: injection only, never a turn of its own.
        reply(msg.id, { outcome: 'noActiveTurn' });
      } else if (adapterTurnOver) {
        // Upstream codex-acp: no live turn, so the text starts a new one.
        chunk(msg.params?.sessionId, `steer-started-turn:${text} `);
        reply(msg.id, { outcome: 'startedNewTurn' });
      } else {
        reply(msg.id, { outcome: 'failed' });
      }
      break;
    }
    case 'authenticate':
      if (process.env.MOCK_ACP_AUTH_LOG) fs.appendFileSync(process.env.MOCK_ACP_AUTH_LOG, `${msg.params?.methodId}\n`);
      if (process.env.MOCK_ACP_AUTH_FAIL === '1') {
        replyError(msg.id, 'mock agent: sign-in refused, token SUPER_SECRET_AUTH_TOKEN', -32000);
        break;
      }
      authenticated = true;
      reply(msg.id, {});
      break;
    case 'session/set_model': {
      const sid = msg.params?.sessionId;
      if (!availableModels.some((model) => model.modelId === msg.params?.modelId)) {
        replyError(msg.id, 'mock agent: unknown model', -32602);
        break;
      }
      sessionModels.set(sid, msg.params.modelId);
      reply(msg.id, {});
      break;
    }
    case 'session/new':
      if (process.env.MOCK_ACP_REQUIRE_AUTH === '1' && !authenticated) {
        replyError(msg.id, 'Authentication required', -32000);
        break;
      }
      sessionCounter++;
      logSessionRequest('session/new', msg.params);
      {
        // Every adapter process starts its own counter. Include the PID so
        // multiple independent ACP sessions in one server test cannot all
        // overwrite the same durable "mock-session-1" record.
        const sessionId = `mock-session-${process.pid}-${sessionCounter}`;
        sessionModels.set(sessionId, 'mock-gpt-best');
        sessionModes.set(sessionId, process.env.MOCK_ACP_START_MODE || 'agent');
        sessionCollaborationModes.set(sessionId, 'default');
        const models = modelState(sessionId);
        reply(msg.id, process.env.MOCK_ACP_MODELS_ONLY === '1' ? { sessionId, models } : {
          sessionId,
          configOptions: sessionConfigOptions(sessionId),
          ...(process.env.MOCK_ACP_CONFIG_ONLY === '1' ? {} : { _meta: { models }, models }),
        });
      }
      break;
    case 'session/resume': {
      logSessionRequest('session/resume', msg.params);
      if (process.env.MOCK_ACP_RESUME_ONLY !== '1' && process.env.MOCK_ACP_RESUME !== '1') {
        replyError(msg.id, '"Method not found": session/resume');
        break;
      }
      const sid = msg.params?.sessionId;
      if (!sessionModels.has(sid)) sessionModels.set(sid, 'mock-gpt-best');
      if (!sessionModes.has(sid)) sessionModes.set(sid, process.env.MOCK_ACP_START_MODE || 'agent');
      if (!sessionCollaborationModes.has(sid)) sessionCollaborationModes.set(sid, 'default');
      // No replay: resume restores the agent's log without re-sending history.
      reply(msg.id, { configOptions: sessionConfigOptions(sid) });
      break;
    }
    case 'session/load': {
      logSessionRequest('session/load', msg.params);
      if (process.env.MOCK_ACP_RESUME_ONLY === '1') {
        replyError(msg.id, '"Method not found": session/load');
        break;
      }
      const failOnceFile = process.env.MOCK_ACP_FAIL_LOAD_FILE;
      const failOnce = Boolean(failOnceFile && fs.existsSync(failOnceFile));
      if (failOnce && failOnceFile) fs.unlinkSync(failOnceFile);
      if (process.env.MOCK_ACP_FAIL_LOAD === '1' || failOnce) {
        replyError(msg.id, 'mock agent: scripted load failure');
        break;
      }
      // Simulate a cold app-server replaying a long thread: session/load can be
      // slow. The daemon budgets it at 120s (OP_TIMEOUT_MS); the fix is that the
      // WALNUT-SIDE acpStart RPC waits past its old flat 30s ceiling for it.
      const loadDelayMs = Number(process.env.MOCK_ACP_LOAD_DELAY_MS ?? 0);
      const loadDelaySessionId = process.env.MOCK_ACP_LOAD_DELAY_SESSION_ID;
      const sid = msg.params?.sessionId;
      if (loadDelayMs > 0 && (!loadDelaySessionId || loadDelaySessionId === sid)) {
        await sleep(loadDelayMs);
      }
      if (!sessionModels.has(sid)) sessionModels.set(sid, 'mock-gpt-best');
      if (!sessionModes.has(sid)) sessionModes.set(sid, process.env.MOCK_ACP_START_MODE || 'agent');
      if (!sessionCollaborationModes.has(sid)) sessionCollaborationModes.set(sid, 'default');
      // Historical replay (clients typically suppress these during load).
      notify('session/update', {
        sessionId: sid,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed: earlier reply' } },
      });
      reply(msg.id, {
        configOptions: sessionConfigOptions(sid),
        _meta: { models: modelState(sid) },
      });
      break;
    }
    case 'session/set_config_option': {
      if (process.env.MOCK_ACP_MODELS_ONLY === '1') {
        replyError(msg.id, 'Method not found', -32601);
        break;
      }
      const sid = msg.params?.sessionId;
      const configId = msg.params?.configId;
      const value = msg.params?.value;
      if (configId === 'model' && availableModels.some((model) => model.modelId === value)) {
        sessionModels.set(sid, value);
      } else if (configId === 'reasoning_effort' && process.env.MOCK_ACP_DEPENDENT_OPTIONS === '1' && ['', 'high'].includes(value) && modelState(sid).currentModelId === 'mock-gpt-best') {
        sessionEfforts.set(sid, value);
      } else if (configId === 'mode' && ['read-only', 'agent', 'agent-full-access'].includes(value) && process.env.MOCK_ACP_LOCK_MODE !== '1') {
        sessionModes.set(sid, value);
      } else if (configId === 'collaboration_mode' && ['default', 'plan'].includes(value)) {
        sessionCollaborationModes.set(sid, value);
      } else {
        replyError(msg.id, 'mock agent: unsupported config option');
        break;
      }
      reply(msg.id, { configOptions: sessionConfigOptions(sid) });
      break;
    }
    case 'session/prompt':
      // MOCK_ACP_REJECT_PROMPT=<text>: refuse the prompt as a JSON-RPC internal
      // error carrying that text (dsh's "no API key for provider route" shape).
      if (process.env.MOCK_ACP_REJECT_PROMPT) {
        replyError(msg.id, `Internal error: turn failed: ${process.env.MOCK_ACP_REJECT_PROMPT}`);
        break;
      }
      void handlePrompt(msg.id, msg.params ?? {}).finally(() => { turnRunning = false; });
      break;
    case 'session/cancel':
      // Notification (no id). Mark cancelled; in-flight prompt loop observes it.
      if (!ignoreCancel) cancelled = true;
      for (const [id, resolve] of pendingServerRequests) {
        resolve({ outcome: { outcome: 'cancelled' } });
        pendingServerRequests.delete(id);
      }
      break;
    default:
      if (msg.id !== undefined) replyError(msg.id, `mock agent: unsupported method ${msg.method}`);
  }
});

rl.on('close', async () => {
  // Model codex-acp: teardown of the provider runtime shortly after stdin closes.
  await sleep(Number(process.env.MOCK_ACP_EXIT_ON_STDIN_CLOSE_MS ?? 50));
  process.exit(0);
});
