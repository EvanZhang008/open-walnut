/**
 * The thread `{thread}` stands for in the words the mock CLI is told to say (mock-claude.mjs
 * `stream-partial-say:`, `sayfile:`, `saymulti:`), as a real session comes to know it:
 *  - his message was typed on a card: the thread its hint names;
 *  - his message is chat: Walnut holds it, opens no card and names no id, so the session opens the
 *    thread itself with thread_create {from: "chat"} (src/core/org/thread-explicit-open.ts), a tool
 *    call of its turn, and writes its reply on the thread the call answers.
 * The one place a stand-in session opens a card: a spec says `{thread}` and never expects Walnut to
 * have made one. A call that fails, or takes none of his messages, is said in the reply in place of
 * the words, so the spec that waits for a card shows why there is none.
 * The call waits until Walnut's queue says the CLI took his line, as a real session's thinking time does:
 * a create before that takes none of his messages and answers 201 all the same (2026-12-23,
 * card-stream-stays-open.spec.ts: made 1 ms before Walnut read the `started` line, in 5 runs of 17).
 */
import { randomUUID } from 'node:crypto';

/** How long the call waits for Walnut to know the CLI took his line (a held message is taken only then). */
const TAKEN_MS = 30_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The thread `message` was typed on, if any: named by its own hint (`Walnut (threads):`). Walnut's other
 * notes name threads too (threads-held, the list of the node's open ones): the answer to a chat message
 * that carried that list was written on the first card of it (2026-12-23, card-stream-stays-open.spec.ts).
 */
export const namedThread = (message) => /\bth-[0-9a-f]{6,32}\b/.exec(
  message.replace(/<system-reminder>\s*Walnut \((?!threads(?: [^)]*)?\))[^)]*\):[\s\S]*?<\/system-reminder>/g, ''),
)?.[0];

/** The open's fields: the title its own card line gives, else his words cut, as a session names a subject. */
export function openInput(said) {
  const title = /<walnut-card\b[^>]*\btitle="([^"]+)"/.exec(said)?.[1] ?? 'His question';
  return { title, tldr: `${title}: not answered yet.`, description: `He asked about: ${title}.` };
}

async function call(base, sid, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    // A read with no caller is the page's own: it lists his held chat, which a session's read leaves out.
    headers: { 'content-type': 'application/json', ...(method === 'POST' ? { 'x-walnut-caller-sid': sid } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, text, json: res.ok ? JSON.parse(text) : undefined };
}

/** Whether his message's queue row (`key`) is one the CLI has not taken yet, as Walnut's queue says (`stage`). */
async function waitsInQueue(base, sid, key) {
  if (!key) return false;
  const rows = (await call(base, sid, 'GET', `/api/v1/sessions/${sid}/queue`)).json?.messages ?? [];
  return rows.some((r) => r.id === key && r.stage !== 'taken');
}

/** thread_create {from: "chat"} for the held message `message` carries. Throws with the server's words. */
async function openForChat(said, message, sid) {
  const base = process.env.OPEN_WALNUT_API_URL?.replace(/\/+$/, '');
  if (!base) throw new Error('no OPEN_WALNUT_API_URL in this session: it cannot open a thread');
  const session = await call(base, sid, 'GET', `/api/v1/sessions/${sid}`);
  const task = session.json?.session?.task_id ?? session.json?.task_id ?? session.json?.session?.taskId;
  if (!task) throw new Error(`session ${sid} has no task: ${session.text.slice(0, 300)}`);
  const until = Date.now() + TAKEN_MS;
  for (;;) {
    // His held message by its number, so a call made before Walnut knows the line was taken is refused
    // (409) and made again, and never opens a thread that holds nothing of his.
    const list = (await call(base, sid, 'GET', `/api/v1/tasks/${task}/threads`)).json?.threads ?? [];
    const held = list.filter((t) => t.chatOnly).flatMap((t) => t.messages ?? []).filter((m) => m.text && message.includes(m.text.trim())).at(-1);
    let why = 'Walnut holds no message of his with these words';
    if (held && await waitsInQueue(base, sid, held.key)) why = `his message ${held.key} still waits in the session's queue`;
    else if (held) {
      const r = await call(base, sid, 'POST', `/api/v1/tasks/${task}/threads/open`, { from: 'chat', ...openInput(said), ...(held.req !== undefined ? { messages: [`#${held.req}`] } : {}) });
      if (r.status === 201 && r.json.took?.length) return r.json;
      why = r.status === 201 ? `it took none of his messages: ${r.text.slice(0, 300)}` : `${r.status} ${r.text.slice(0, 300)}`;
      if (r.status !== 409) throw new Error(why);
    }
    if (Date.now() > until) throw new Error(why);
    await sleep(150);
  }
}

/** `said` with `{thread}` as the thread the session writes on, opened first when his message is on none. */
export async function onItsThread(said, { message, sid, emit }) {
  if (!said.includes('{thread}')) return said;
  const named = namedThread(message);
  if (named) return said.replaceAll('{thread}', named);
  const id = `toolu_mock_thread_${randomUUID().slice(0, 8)}`;
  const line = (type, content, extra = {}) => emit({ type, session_id: sid, parent_tool_use_id: null, message: { role: type, content, ...extra } });
  line('assistant', [{ type: 'tool_use', id, name: 'mcp__walnut__thread_create', input: { from: 'chat', ...openInput(said) } }],
    { id: `msg_${id}`, type: 'message', model: 'mock-model', stop_reason: 'tool_use', usage: { input_tokens: 20, output_tokens: 8 } });
  try {
    const opened = await openForChat(said, message, sid);
    line('user', [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify({ thread: opened.thread.id, words: opened.words }) }]);
    return said.replaceAll('{thread}', opened.thread.id);
  } catch (err) {
    const why = `MOCK SESSION: thread_create from chat failed: ${err instanceof Error ? err.message : String(err)}`;
    line('user', [{ type: 'tool_result', tool_use_id: id, is_error: true, content: why }]);
    return why;
  }
}
