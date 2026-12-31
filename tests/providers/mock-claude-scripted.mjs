/**
 * Replies a fixture writes for the mock CLI's next turns, for a walk whose messages are read on a
 * screen (the `stream-partial-say:` directive would stand in them).
 *
 * MOCK_CLAUDE_SCRIPT_DIR=<dir>: every turn of a session with `<dir>/<session>/` is answered from there.
 * `<n>.json` is one reply, `{ when?, say, gate? }`: the first one left (by name) whose `when` stands in
 * what the CLI was handed is said, once, and renamed `<n>.json.said`. `gate`: the turn runs until
 * `<gate>-done` exists (mock-claude-turn-gates.mjs). A turn no reply is for ends on the agent-ack line,
 * as one on a note that needs nothing. What the CLI was handed goes to `<dir>/<session>/heard.jsonl`.
 */
import fs from 'node:fs';
import path from 'node:path';

export const NOTHING_TO_SAY = '<walnut-turn status="agent-ack"/>';

/** The reply to `message`, or null for a session with no script. */
export function scriptedReply(session, message, root = process.env.MOCK_CLAUDE_SCRIPT_DIR) {
  const dir = root && session ? path.join(root, session) : null;
  if (!dir || !fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  let reply = { say: NOTHING_TO_SAY };
  for (const f of files) {
    const one = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (one.when && !message.includes(one.when)) continue;
    fs.renameSync(path.join(dir, f), path.join(dir, `${f}.said`));
    reply = one;
    break;
  }
  fs.appendFileSync(path.join(dir, 'heard.jsonl'), JSON.stringify({ message, said: reply.say }) + '\n');
  return reply;
}
