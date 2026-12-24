/**
 * A step that may lose its leave to go while its way opens (a host's stream waits up to 25 s for its
 * lane or its link, daemon-connection.ts openStream): the poster asks `stillMay` once the way is open,
 * right before it writes the payload, and on a no sends nothing and answers this error.
 */
export const SEND_WITHDRAWN = 'send_withdrawn'

export interface SendLeave {
  stillMay?: () => Promise<boolean>
}
