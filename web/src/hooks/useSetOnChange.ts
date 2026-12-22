import { useHeldState } from './held-state';

/**
 * State whose setter does nothing when handed the value it holds.
 *
 * React starts no render for a setter called with the value held, but it keeps the call in the
 * hook's queue, with the priority it was made at. The component's next render at another priority
 * passes over the call, and React then runs the component once more for that call alone (react-dom:
 * dispatchSetStateInternal queues an equal update all the same, and updateReducerImpl marks the
 * fiber with the lane of every update it passes over). So a call that changes nothing costs one
 * run of the component later, at a moment that has nothing to do with it.
 *
 * 2026-12-22, Home > Org in both engines: the home page's function (683 hooks) ran again in the
 * task that mounts Org, for calls of its keyboard hook that set "no column is current" on "no
 * column is current": two at the press on the Org link, one made when Home last came on show
 * (web/src/pages/useHomeKeyboard.ts). Test: tests/web/home-keyboard-current.test.ts.
 *
 * The value held is the one last handed to the setter, whether or not React has rendered it yet.
 * `initial` is a value or, as for React's own state, a function that works it out once. Not for a
 * state that holds a function. The same state as useHeldState (held-state.ts), for a
 * caller that has no use for the ref.
 */
export function useSetOnChange<T>(initial: T | (() => T)): [T, (next: T) => void] {
  const [value, , set] = useHeldState<T>(initial);
  return [value, set];
}
