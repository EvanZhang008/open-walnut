/**
 * Open a file from a component: beside the chat it is drawn in or next to (utils/file-open-host.ts),
 * else in the app's own viewer. Components call this, never `openFileAnywhere`, which covers the
 * chat (tests/web/file-opens-beside-chat.test.ts). The host is read when the file opens: a lookup
 * that takes a while still lands in the chat as it is by then.
 */
import { useContext } from 'react';
import { useLeanCallback } from './useLeanCallback';
import { FileOpenHostContext } from '@/utils/file-open-host';
import { openFileAnywhere, type OpenFileRequest } from '@/utils/open-anywhere';

export function useOpenFile(): (req: OpenFileRequest) => void {
  const host = useContext(FileOpenHostContext);
  return useLeanCallback((req: OpenFileRequest) => { openFileAnywhere(host?.(req) ? { ...req, beside: true } : req); }, []);
}
