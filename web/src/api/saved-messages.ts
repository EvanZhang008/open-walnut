/**
 * Saved messages (Save for later): the words a person put aside in a session's composer, sent only
 * when they send them. The server keeps them (src/core/sessions/saved-messages.ts); these are the
 * /api/v1/sessions/:id/saved routes (src/web/routes/session-saved-v1.ts).
 */
import { apiDelete, apiGet, apiPatch, apiPost } from './client';
import type { ImageAttachment } from './chat';

export interface SavedImage { name: string; mediaType: string; url: string }

export interface SavedMessage {
  id: string;
  text: string;
  images?: SavedImage[];
  createdAt: number;
  updatedAt: number;
  version: number;
  /** Another device (or this one) is sending it right now. */
  sending?: true;
}

const base = (sessionId: string) => `/api/v1/sessions/${encodeURIComponent(sessionId)}/saved`;
const one = (sessionId: string, id: string) => `${base(sessionId)}/${encodeURIComponent(id)}`;

export async function listSavedMessages(sessionId: string): Promise<SavedMessage[]> {
  const r = await apiGet<{ items: SavedMessage[] }>(base(sessionId), undefined, { timeoutMs: 10_000 });
  return Array.isArray(r.items) ? r.items : [];
}

/** Only uploaded pictures can be saved (by their upload's URL). */
export function savableImages(images: readonly ImageAttachment[] | undefined): SavedImage[] | null {
  if (!images?.length) return [];
  const out: SavedImage[] = [];
  for (const img of images) {
    if (!img.url || !img.url.startsWith('/api/images/')) return null;
    out.push({ name: img.name, mediaType: img.mediaType, url: img.url });
  }
  return out;
}

/** The saved pictures, as the composer sends pictures. */
export function sendableImages(images: readonly SavedImage[] | undefined): ImageAttachment[] | undefined {
  return images?.length ? images.map((i) => ({ data: '', mediaType: i.mediaType, name: i.name, url: i.url })) : undefined;
}

export async function saveMessage(sessionId: string, text: string, images: SavedImage[], clientId: string): Promise<SavedMessage> {
  const r = await apiPost<{ item: SavedMessage }>(base(sessionId), { text, ...(images.length ? { images } : {}), clientId }, { timeoutMs: 15_000 });
  return r.item;
}

export async function editSavedMessage(sessionId: string, id: string, text: string, version: number): Promise<SavedMessage> {
  return (await apiPatch<{ item: SavedMessage }>(one(sessionId, id), { text, version }, { quietStatuses: [409] })).item;
}

export async function deleteSavedMessage(sessionId: string, id: string, token?: string): Promise<void> {
  await apiDelete(`${one(sessionId, id)}${token ? `?token=${encodeURIComponent(token)}` : ''}`, { quietStatuses: [409] });
}

export async function restoreSavedMessage(sessionId: string, id: string): Promise<SavedMessage> {
  return (await apiPost<{ item: SavedMessage }>(`${one(sessionId, id)}/restore`, {}, { quietStatuses: [409] })).item;
}

export async function claimSavedMessage(sessionId: string, id: string, version: number, token: string): Promise<SavedMessage> {
  return (await apiPost<{ item: SavedMessage }>(`${one(sessionId, id)}/claim`, { version, token }, { quietStatuses: [409] })).item;
}

export async function releaseSavedMessage(sessionId: string, id: string, token: string): Promise<void> {
  await apiPost(`${one(sessionId, id)}/release`, { token }, { quietStatuses: [409] });
}

/** A refusal's code (`changed`, `sending`, `gone`, `full`) and the item as it is now, from an API error. */
export function savedRefusal(err: unknown): { code: string; message: string; item?: SavedMessage } | null {
  const e = err as { status?: number; body?: { error?: { code?: string; message?: string }; item?: SavedMessage }; message?: string } | null;
  const code = e?.body?.error?.code;
  if (!code) return null;
  return { code, message: e?.body?.error?.message ?? e?.message ?? code, ...(e?.body?.item ? { item: e.body.item } : {}) };
}
