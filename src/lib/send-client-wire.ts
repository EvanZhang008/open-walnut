/**
 * How an app names itself to Walnut, shared by the server (src/core/sessions/sent-from.ts) and the
 * web app (web/src/api/send-client.ts): a header on each `/api/` call, a parameter on the socket.
 * Dependency-free: the web bundle imports it.
 */
export const SEND_CLIENT_HEADER = 'x-walnut-client';
/** The socket's query parameter: browsers cannot set a header on a WebSocket. */
export const SEND_CLIENT_PARAM = 'client';
