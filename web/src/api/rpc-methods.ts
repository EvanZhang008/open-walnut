/**
 * The socket methods the page's own code calls, by name: an over-budget line names an answer by its
 * method only from here (utils/frame-work.ts); a plugin's method is `other`. A method called and not
 * listed fails tests/web/frame-work.test.ts.
 */
export const RPC_METHODS: ReadonlySet<string> = new Set([
  'browser:logs',
  'chat', 'chat:stop',
  'session:delete-queued', 'session:edit-queued', 'session:editing-queued', 'session:get-queue', 'session:interrupt', 'session:send',
  'session:stream-subscribe', 'session:team-agent-subscribe', 'session:team-agent-unsubscribe', 'session:team-info', 'session:team-send',
  'set-interest',
  'terminal:attach', 'terminal:close', 'terminal:cwd', 'terminal:input', 'terminal:kill', 'terminal:list', 'terminal:open',
  'terminal:prewarm', 'terminal:reserve', 'terminal:resize',
  'window-state',
]);
