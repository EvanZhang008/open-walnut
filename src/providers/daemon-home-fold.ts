/**
 * Every map daemon-standalone.ts keeps at module level, and what foldAliasedHome does with it when
 * a declared move makes a home `from` an alias of `to` (walnut-scope-core.ts): `fold`, it is keyed
 * by a home (or holds one) and foldAliasedHome or a fold it calls moves it to `to`; else why it
 * stays. The offline host's and the journal store's own lists are OFFLINE_HOST_STATE
 * (offline-host-core.ts) and JOURNAL_STORE_STATE (offline-journal-core.ts). Constants (upper-case
 * names) are left out. Ratchet: tests/providers/offline-host-fold-ratchet.test.ts reads the maps
 * from the source, so a new one says what a fold does with it.
 */
export const DAEMON_HOME_FOLD_STATE: Readonly<Record<string, { fold: string } | { stays: string }>> = {
  gatewayClientHomes: { fold: 'a socket bound to from is bound to to (bindGatewayClientHome)' },
  followerSockets: { fold: 'the follower seat: moved to to unless to holds one' },
  followerSaidOnline: { fold: 'what the follower said: moved to to unless to holds one' },
  followerWaitMissed: { fold: 'dropped: a call waits for to\'s follower from now on' },
  handingTaskWrites: { fold: 'the round that hands from\'s task writes to the companion is let go: its answer names seqs the fold moved, and to\'s next round offers them' },
  keptTaskWrites: { fold: 'dropped: seqs of from\'s journal, whose records move under new ones' },
  unansweredTaskWrites: { stays: 'keyed by call id' },
  laneClosedAt: { fold: 'when the follower\'s lane closed: to keeps the later time' },
  heldLaneOpens: { stays: 'streams held at most LANE_HOLD_MS (3 s); each one\'s own timer opens it under the name it was held by' },
  followerTakenBy: { stays: 'keyed by a home with a leader record, which never becomes an alias (declareMove refuses one)' },
  spokenHomes: { stays: 'the home a socket\'s server spelled, kept as spelled: the moved-home refusal judges it' },
  moveNotTaken: { stays: 'keyed by one command object, for its own answer' },
  homeNamedAs: { stays: 'keyed by one command object, for its own answer' },
  sessionStopVersions: { stays: 'keyed by session id' },
  retryCheckVersions: { stays: 'keyed by session id' },
  sessions: { stays: 'keyed by session id' },
  agentSubs: { stays: 'keyed by subscription' },
  gatewaySidAliases: { stays: 'keyed by session id' },
  gatewayRelayPending: { stays: 'keyed by relay request id' },
  gatewayCallerLeft: { stays: 'keyed by a caller\'s answer function' },
  gatewayWaiting: { stays: 'calls parked until a server says hello: a set with no home key' },
  sessionCallersOutside: { stays: 'session ids' },
  jobCallersOutside: { stays: 'session ids' },
  featureSockets: { stays: 'keyed by socket' },
  cutReplyIds: { stays: 'keyed by socket: the request ids a shutdown already answered, so their late answers are dropped' },
  socketGone: { stays: 'keyed by socket: its close as a signal, which ends the host_exec waits it asked for' },
  namedReadOps: { stays: 'op names: the last server\'s own list of reads, the same for every home' },
  readsAsked: { stays: 'keyed by socket: its open exec.read calls by request id, so a cut one ends its wait' },
  linkRoomByWs: { stays: 'keyed by socket: the link window of its port-forward and terminal streams, dropped when the socket closes' },
  wsClients: { stays: 'the sockets; their per-home fields are folded by foldAliasedHome' },
  inProcessClients: { stays: 'in-process clients' },
  __wsIds: { stays: 'keyed by socket' },
}
