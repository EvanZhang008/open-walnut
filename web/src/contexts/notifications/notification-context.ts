/**
 * The notifications context alone (NotificationProvider.tsx provides it): a component reads it
 * through here without loading the provider and everything it imports (a menu's unit test runs
 * without a DOM, where the provider's markdown renderer cannot load).
 */
import { createContext, useContext } from 'react';
import type { NotificationContextValue } from './NotificationProvider';

export const NotificationContext = createContext<NotificationContextValue | null>(null);

/** What a component does to the notifications, apart from what they hold now. */
export type NotificationActions = Pick<NotificationContextValue,
  'notify' | 'dismissToast' | 'pinToast' | 'markAllRead' | 'markLocalRead' | 'dismissFeed' | 'markReadByKey'>;

/**
 * The actions alone: one value for the provider's life. NotificationContext's value is new on every
 * toast raised or dismissed and every change of the feed, and React draws every reader of it: a
 * component that only raises a notice (`notify`) drew again for each of them, the body of every
 * open chat panel among them (2026-12-17). Such a component reads this one (useNotificationActions).
 * tests/web/notification-actions-readers.test.ts fails on a reader of the whole value that takes
 * only actions from it.
 */
export const NotificationActionsContext = createContext<NotificationActions | null>(null);

/** The notifications' actions, for a component that shows none of their state: it never draws for them. */
export function useNotificationActions(): NotificationActions {
  const actions = useContext(NotificationActionsContext);
  if (!actions) throw new Error('useNotificationActions must be used within a NotificationProvider');
  return actions;
}

/** The notifications, or null outside a provider (a menu that may render where none is mounted). */
export function useOptionalNotifications(): NotificationContextValue | null {
  return useContext(NotificationContext);
}

/** The actions, or null outside a provider: for a menu that only raises a notice and may render where none is mounted. */
export function useOptionalNotificationActions(): NotificationActions | null {
  return useContext(NotificationActionsContext);
}
