/**
 * The first post of an older thread takes a title (step `posts_titled` of thread-one-shape-run.ts). A new thread names the Request its
 * first message starts, but one opened before that has none, and its card says a bare "Request 1". The title is an agent's, who read the
 * card: given one by one, never made here. Only that title and its line are written: no word, number, time or read mark moves, nothing
 * turns unread and nobody is told. Pure.
 *
 * Refused, and named with why: a thread with no first post, one whose first post has a title, and a title with nothing left of it once
 * a code or a password is out.
 */
import { aboutText, asksLine } from '../../lib/card-said-places.js';
import { writtenTitleWithoutCredentials } from '../credential-text.js';
import { isRaw, type Raw } from './thread-one-shape.js';

export interface PostTitle { thread: string; title: string; about?: string }
export const NOT_TITLED = ['no_first_post', 'has_title', 'no_title', 'given_twice'] as const;
export interface PostsTitled { made: Raw; done: number; refused: Array<{ why: (typeof NOT_TITLED)[number] }> }

export function postTitled(kept: Raw, items: ReadonlyArray<Omit<PostTitle, 'thread'>>): PostsTitled {
  const no = (why: (typeof NOT_TITLED)[number]): PostsTitled => ({ made: kept, done: 0, refused: [{ why }] });
  if (items.length !== 1) return no('given_twice');
  const post = kept.opener, asks = writtenTitleWithoutCredentials(asksLine(items[0]!.title)).trim(), about = items[0]!.about && writtenTitleWithoutCredentials(aboutText(items[0]!.about)).trim();
  if (!isRaw(post)) return no('no_first_post');
  if (typeof post.asks === 'string' && post.asks.trim()) return no('has_title');
  if (!asks) return no('no_title');
  return { made: { ...kept, opener: { ...post, asks, ...(about ? { asksAbout: about } : {}) } }, done: 1, refused: [] };
}
