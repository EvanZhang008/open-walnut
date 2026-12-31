/**
 * The chat a file opens beside.
 *
 * A path clicked in a chat's own text always opened in that chat's Files split (the file on the
 * left, the live chat on the right). Everything else drawn in or beside a chat (a thread card, a
 * tool result, the node's Threads and Brief, its Board, a link in a file already open) went
 * straight to the app's full-page viewer, which covers the chat: nobody could read the file and
 * talk about it (2026-12-31, a video on a thread card).
 *
 * So a surface with a chat is a HOST: it offers to take a file (`FileOpenHostContext`), and every
 * opener asks the nearest host first (hooks/useOpenFile.ts). A host that cannot take it now answers
 * false and the file opens in the app's viewer, as it does where there is no chat at all.
 * Context, not the DOM, so a menu or a card a chat portals to the body still finds its chat. The
 * app-level click fallback has only the anchor, so a host marks its element too.
 */
import { createContext } from 'react';
import type { OpenFileRequest } from './open-anywhere';

/** True: the file opens here. False: not now, the caller opens it elsewhere. */
export type FileOpenHost = (req: OpenFileRequest) => boolean;

export const FileOpenHostContext = createContext<FileOpenHost | null>(null);

const hostsByElement = new WeakMap<Element, FileOpenHost>();

/** `el` is drawn by a chat (or beside one) that takes files; returns the undo. */
export function markFileOpenHost(el: Element, host: FileOpenHost): () => void {
  hostsByElement.set(el, host);
  return () => { if (hostsByElement.get(el) === host) hostsByElement.delete(el); };
}

/** The nearest host around `el`, for a click no component handled. */
export function fileOpenHostAt(el: Element | null): FileOpenHost | null {
  for (let at = el; at; at = at.parentElement) {
    const host = hostsByElement.get(at);
    if (host) return host;
  }
  return null;
}
