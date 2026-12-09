/**
 * The sub-thread controls the new Threads screen hands its cards (threads_layers on;
 * request-view-tree-model.ts): each thread's parent and branches, where a link goes (a reply a
 * "started from" link names is followed to the thread its request is in now), and the request's
 * Branch out (the split door's `request`, core/org/thread-branch-out.ts), whose sub-thread page
 * opens once the node's threads hold it. Built at module level: it keeps no render alive.
 */
import type { OrgThread } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';
import type { RequestTreeActs } from './request-view-parts';
import type { ParentLine } from '@open-walnut/thread-groups';
import { branchesOf, isBranchStored, parentsHere, requestHome } from './request-view-tree-model';
import { branchOutRefusal } from '@/utils/server-sends';

export interface TreeActsInput {
  all: readonly OrgThread[];
  walnutOn: boolean;
  state: OrgThreadsState;
  /** Open a thread's page (at a request; at one of its replies, unfolded and focused). */
  go: (id: string, no?: number, name?: string) => void;
  showTree: () => void;
}

export function treeActs({ all, walnutOn, state, go, showTree }: TreeActsInput): RequestTreeActs {
  const parents = parentsHere(all, walnutOn);
  const under = new Map<string, OrgThread[]>();
  // With Walnut's placing off its parents are not drawn: read once, only when a page asks.
  let walnuts: Map<string, ParentLine> | null = null;
  return {
    parents,
    placedHidden: (id) => {
      if (walnutOn || parents.has(id) || !isBranchStored(all, id)) return undefined;
      const line = (walnuts ??= parentsHere(all, true)).get(id);
      return line?.walnut ? line : undefined;
    },
    branches: (id) => under.get(id) ?? under.set(id, branchesOf(all, id, walnutOn)).get(id)!,
    // By the stored parent, as the server refuses (never by what the screen draws: threads_layers_auto off hides Walnut's).
    isBranch: (id) => isBranchStored(all, id),
    threads: () => all,
    // A request named by number may have moved since (a later Branch out, a merge): its page is where it is now.
    nav: { open: (id, no, name) => go(no === undefined ? id : requestHome(all, id, no), no, name), tree: showTree },
    branchOut: async (e) => {
      const head = e.r.messageIds[0];
      if (!head) return false;
      // Only to a server that makes the whole request a sub-thread now; never a one-message split.
      const why = await branchOutRefusal();
      if (why) return why;
      return state.split(e.t.id, head, { request: true, made: (t) => go(t.id) });
    },
  };
}
