//! The running connector: one iroh endpoint for this host, the member check on every incoming
//! daemon connection, the join protocol (join.rs), phones on Walnut Connect (web.rs), and local
//! forwards (127.0.0.1 listeners) to other members' daemons.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use iroh::endpoint::{BindOpts, ConnectOptions, Connection, QuicTransportConfig, presets};
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl, Watcher};
use noq_proto::congestion::{Bbr3Config, ControllerFactory, CubicConfig};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, RwLock};

use crate::config::{Config, Member, RelayChoice, load_or_make_key};
use crate::join::{ALPN_JOIN, Joins};
use crate::log;
use crate::web::{ALPN_WEB, Web};

/// A stream to the peer's Walnut daemon (members only). The other protocol is ALPN_JOIN.
pub const ALPN_DAEMON: &[u8] = b"walnut/daemon/1";
/// Close code for a peer that is not a member allowed here (before any stream).
pub const CLOSE_NOT_MEMBER: u32 = 403;
/// Close code for a member that was removed while connected.
pub const CLOSE_REMOVED: u32 = 410;
/// Close code for a connection replaced by a fresh one after this machine slept (refresh_outgoing),
/// once no stream this host opened on it is left (retire).
pub const CLOSE_SUPERSEDED: u32 = 409;
/// How often a replaced connection is looked at for streams still open on it (retire).
pub(crate) const RETIRE_EVERY: Duration = Duration::from_secs(1);
const DIAL_TIMEOUT: Duration = Duration::from_secs(20);
/// How often the connector looks for a sleep (watch_sleep).
const WATCH_EVERY: Duration = Duration::from_secs(2);
/// The clock that runs while asleep ran this much further than std's Instant, which stops then,
/// in one look: the machine slept (iroh's own timers, on Instant, never see it).
const SLEEP_GAP: Duration = Duration::from_secs(5);
/// The relay-first dial (see `Node::connection`); after it, the known addresses get DIAL_TIMEOUT.
const RELAY_DIAL_TIMEOUT: Duration = Duration::from_secs(10);
/// Network changes closer together than this dial the members fresh once (`network_changed`).
pub(crate) const NETWORK_CHANGE_EVERY: Duration = Duration::from_secs(5);

pub struct Node {
    pub ep: Endpoint,
    pub choice: RelayChoice,
    relays: Vec<RelayUrl>,
    /// Pending invites and the join rate limits.
    pub joins: Joins,
    /// The phones on Walnut Connect and their connections.
    pub web: Arc<Web>,
    daemon_port_file: PathBuf,
    members: RwLock<HashMap<EndpointId, Member>>,
    /// Connections members opened to this host, so a removed member is cut at once.
    incoming: Mutex<HashMap<EndpointId, Vec<Connection>>>,
    /// The connection this host keeps to each member it dialled.
    outgoing: Mutex<HashMap<EndpointId, Connection>>,
    /// One dial at a time per peer.
    dialing: Mutex<HashMap<EndpointId, Arc<Mutex<()>>>>,
    /// Streams this host opened on each connection it dialled and still pipes, by its stable id
    /// (a replaced connection is closed only once none is left: retire).
    open_streams: std::sync::Mutex<HashMap<usize, usize>>,
    /// Local forwards: peer -> (port, accept task).
    forwards: Mutex<HashMap<EndpointId, (u16, tokio::task::JoinHandle<()>)>>,
    /// When the last network change dialled the members fresh (`network_changed`).
    last_network_change: std::sync::Mutex<Option<std::time::Instant>>,
}

/// Which iroh preset the endpoint starts from, and the relay mode set over it.
#[derive(Debug, PartialEq)]
pub struct Plan {
    /// presets::N0 (public relays, pkarr publishing and pkarr + DNS lookup), else presets::Minimal.
    pub n0: bool,
    /// None: the preset's own relays.
    pub relay: Option<RelayMode>,
}

pub fn plan(cfg: &Config) -> Result<Plan> {
    Ok(match cfg.relay_choice() {
        RelayChoice::Public => Plan { n0: true, relay: None },
        RelayChoice::Custom => {
            let relays = cfg.relay_urls()?;
            Plan { n0: false, relay: Some(if relays.is_empty() { RelayMode::Disabled } else { RelayMode::custom(relays) }) }
        }
        RelayChoice::None => Plan { n0: false, relay: Some(RelayMode::Disabled) },
    })
}

/// How each path's congestion controller is made: Cubic, QUIC's default, unless
/// `WALNUT_NET_CC=bbr` is in walnut-net's environment (the Walnut server that starts it passes
/// `cubic` unless its own environment names one: net-config-core.ts netChildEnv).
///
/// 0.3.1 made BBR the default (2026-12-09: on a slow public network Cubic filled the Mac's relay
/// socket with 1.2 MB, since a relayed path is QUIC inside one TCP connection that hides every
/// loss). BBR caps what it has in flight near twice its bandwidth estimate times the least round
/// trip it saw, and a relayed path's round trip grows with whatever waits in the TCP queues on
/// the way, the reverse direction's too: the window runs out, what it delivers falls, the
/// estimate follows it down and the window shrinks again. On 12-10 the Mac's reads of a dev
/// host's history fell from 0.35 to 3.2 MB/s to 130 to 290 KB/s over the same relay. In the
/// network simulator (scripts/net-sim/cc-ab; relay at 50 ms, the leader's uplink shared with a
/// plain TCP upload) a BBR sender read 77 KB/s and uploaded 30 KB/s where Cubic moved 374 and
/// 326 KB/s. BBR does keep small calls quick when walnut-net's own traffic is all that fills
/// the link (143 ms against 1.5 s at the median there), which is why it stays one variable away.
pub(crate) fn congestion() -> Arc<dyn ControllerFactory + Send + Sync> {
    congestion_for(std::env::var("WALNUT_NET_CC").ok().as_deref())
}

pub(crate) fn congestion_for(choice: Option<&str>) -> Arc<dyn ControllerFactory + Send + Sync> {
    match choice.map(str::trim) {
        Some(c) if c.eq_ignore_ascii_case("bbr") => Arc::new(Bbr3Config::default()),
        _ => Arc::new(CubicConfig::default()),
    }
}

/// iroh's QUIC defaults (keep-alives, multipath, NAT traversal), with `congestion()`. The
/// endpoint gives it to every connection, the ones it dials and the ones it accepts.
pub fn transport_config() -> QuicTransportConfig {
    QuicTransportConfig::builder().congestion_controller_factory(congestion()).build()
}

/// `transport_config()` for the daemon connections this host dials: a keep-alive after
/// DAEMON_KEEP_ALIVE of silence, so a peer gone quiet is seen in seconds (liveness.rs). Only these:
/// a phone's connection keeps iroh's 5 s, so its radio is not woken every second.
pub fn daemon_transport_config() -> QuicTransportConfig {
    QuicTransportConfig::builder().congestion_controller_factory(congestion()).keep_alive_interval(crate::liveness::DAEMON_KEEP_ALIVE).build()
}

/// One of iroh's public relays (n0's, production or staging). An endpoint on the user's own
/// relays (custom) never dials one, whatever a member was last seen on or a ticket names.
pub(crate) fn is_public_relay(u: &RelayUrl) -> bool {
    u.host_str().is_some_and(|h| {
        let h = h.trim_end_matches('.').to_ascii_lowercase();
        h == "n0.iroh.link" || h.ends_with(".n0.iroh.link")
    })
}

/// The relays a dial to a member names beyond this host's own: where it was last seen. On the
/// user's own relays (custom) never a public one, so his machines are reached only through his
/// relays; on public, any; with no relay, none.
pub(crate) fn seen_relays(choice: RelayChoice, own: &[RelayUrl], seen: &[String]) -> Vec<RelayUrl> {
    if choice == RelayChoice::None {
        return vec![];
    }
    seen.iter()
        .filter_map(|r| crate::config::parse_relay_url(r).ok())
        .filter(|u| relay_allowed(choice, own, u))
        .collect()
}

/// Whether a relay may be dialled beside this host's own: on the user's own relays (custom) a
/// public one only when he listed it himself; on public, any.
pub(crate) fn relay_allowed(choice: RelayChoice, own: &[RelayUrl], u: &RelayUrl) -> bool {
    choice != RelayChoice::Custom || !is_public_relay(u) || own.contains(u)
}

/// One look of watch_sleep saw a sleep: the clock that runs while asleep ran SLEEP_GAP or more
/// past the one that stops then.
pub(crate) fn slept(with_sleep_ran: Duration, awake_ran: Duration) -> bool {
    with_sleep_ran.saturating_sub(awake_ran) >= SLEEP_GAP
}

/// A clock that runs while the machine sleeps: Linux CLOCK_BOOTTIME, macOS CLOCK_MONOTONIC. std's
/// Instant stops then (CLOCK_MONOTONIC on Linux, CLOCK_UPTIME_RAW on macOS). Neither moves when the
/// wall clock is set, so a time step (NTP, by hand) is never read as a sleep, except on the
/// SystemTime fallback (other systems, or a failed clock_gettime): there a forward step of 5 s or more
/// reads as one sleep (watch_sleep redials once; a lease run-out then gets one more length).
pub(crate) fn clock_with_sleep() -> Duration {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        #[cfg(target_os = "linux")]
        let id = libc::CLOCK_BOOTTIME;
        #[cfg(target_os = "macos")]
        let id = libc::CLOCK_MONOTONIC;
        let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        // SAFETY: clock_gettime writes one timespec through a pointer to a live local.
        if unsafe { libc::clock_gettime(id, &mut ts) } == 0 {
            return Duration::new(ts.tv_sec as u64, ts.tv_nsec as u32);
        }
    }
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default()
}

/// A stream this host opened on a connection it dialled, counted while it is piped (retire).
pub(crate) struct Held {
    node: Arc<Node>,
    conn: Connection,
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut open = self.node.open_streams.lock().unwrap_or_else(|e| e.into_inner());
        let id = self.conn.stable_id();
        if let Some(n) = open.get_mut(&id) {
            *n -= 1;
            if *n == 0 {
                open.remove(&id);
            }
        }
    }
}

/// The file keeping the UDP port this host listened on last (next to its key).
pub fn port_file(cfg: &Config) -> PathBuf {
    PathBuf::from(format!("{}.port", cfg.key.display()))
}

fn remembered_port(file: &PathBuf) -> Option<u16> {
    std::fs::read_to_string(file).ok()?.trim().parse::<u16>().ok().filter(|p| *p >= 1024)
}

/// The endpoint on `port` (None: any free one).
async fn endpoint(cfg: &Config, port: Option<u16>) -> Result<Endpoint> {
    let key = load_or_make_key(&cfg.key)?;
    let plan = plan(cfg)?;
    // custom and none: Minimal is the crypto provider only, so no n0 address lookup or
    // publishing is added and only the user's relays (or none) are contacted. public: N0, whose
    // pkarr publisher keeps its default relay-only filter (no IP address is published).
    // Router port mapping (UPnP/PCP/NAT-PMP) is off in every mode.
    let mut b = if plan.n0 { Endpoint::builder(presets::N0) } else { Endpoint::builder(presets::Minimal) };
    if let Some(mode) = plan.relay {
        b = b.relay_mode(mode);
    }
    let mut b = b
        .transport_config(transport_config())
        .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
        .secret_key(key)
        .alpns(vec![ALPN_DAEMON.to_vec(), ALPN_JOIN.to_vec(), ALPN_WEB.to_vec()]);
    let roots = cfg.root_certs()?;
    if !roots.is_empty() {
        b = b.ca_tls_config(iroh::tls::CaTlsConfig::embedded().with_extra_roots(roots));
    }
    if let Some(port) = port {
        b = b.bind_addr(SocketAddr::from(([0, 0, 0, 0], port)))?;
        // IPv6 on the same port when it is free; without it the endpoint still binds.
        b = b.bind_addr_with_opts(SocketAddr::from((std::net::Ipv6Addr::UNSPECIFIED, port)), BindOpts::default().set_is_required(false))?;
    }
    b.bind().await.context("bind the endpoint")
}

impl Node {
    /// This host's own relays (custom; none otherwise).
    pub(crate) fn own_relays(&self) -> &[RelayUrl] {
        &self.relays
    }

    pub async fn bind(cfg: &Config) -> Result<Arc<Self>> {
        let relays = cfg.relay_urls()?;
        // The port from last time, when the config names none: a machine that knows this host's
        // address finds it again after a restart (with no relay, nothing else would).
        let fixed = cfg.bind_port.filter(|p| *p != 0);
        let file = port_file(cfg);
        let last = if fixed.is_none() { remembered_port(&file) } else { None };
        let ep = match endpoint(cfg, fixed.or(last)).await {
            Err(e) if last.is_some() => {
                log::warn("the port from last time is taken; using another", json!({"port": last, "error": format!("{e:#}")}));
                endpoint(cfg, None).await?
            }
            r => r?,
        };
        let bound = ep.bound_sockets().iter().find(|a| a.is_ipv4()).map(|a| a.port());
        if fixed.is_none()
            && let Some(port) = bound
            && Some(port) != last
            && let Err(e) = std::fs::write(&file, format!("{port}\n"))
        {
            log::warn("could not keep the port", json!({"file": file.display().to_string(), "error": e.to_string()}));
        }
        Ok(Arc::new(Self {
            ep,
            choice: cfg.relay_choice(),
            relays,
            joins: Joins::default(),
            web: Arc::new(Web::new(cfg)),
            daemon_port_file: cfg.daemon_port_file.clone(),
            members: RwLock::new(cfg.member_map()),
            incoming: Mutex::new(HashMap::new()),
            outgoing: Mutex::new(HashMap::new()),
            dialing: Mutex::new(HashMap::new()),
            open_streams: std::sync::Mutex::new(HashMap::new()),
            forwards: Mutex::new(HashMap::new()),
            last_network_change: std::sync::Mutex::new(None),
        }))
    }

    /// New members and phones: the ones no longer allowed in are cut, forwards to non-members stop.
    pub async fn set_members(&self, cfg: &Config) -> Result<()> {
        self.web.set(cfg).await;
        let next = cfg.member_map();
        *self.members.write().await = next.clone();
        let mut incoming = self.incoming.lock().await;
        incoming.retain(|id, conns| {
            let keep = next.get(id).is_some_and(|m| m.accept);
            if !keep {
                for c in conns.iter() {
                    c.close(CLOSE_REMOVED.into(), b"no longer a member");
                }
                log::info("member removed: incoming connections closed", json!({"peer": id.to_string()}));
            }
            keep
        });
        drop(incoming);
        self.outgoing.lock().await.retain(|id, c| {
            let keep = next.contains_key(id);
            if !keep {
                c.close(CLOSE_REMOVED.into(), b"no longer a member");
            }
            keep
        });
        self.forwards.lock().await.retain(|id, (_, task)| {
            let keep = next.contains_key(id);
            if !keep {
                task.abort();
            }
            keep
        });
        Ok(())
    }

    /// Accept loop: the member check runs on the peer's id, which the TLS handshake proved is
    /// its key, before the peer can open any stream.
    pub async fn serve(self: Arc<Self>) {
        while let Some(incoming) = self.ep.accept().await {
            let node = self.clone();
            tokio::spawn(async move {
                let conn = match incoming.await {
                    Ok(c) => c,
                    Err(e) => {
                        log::debug("incoming handshake failed", json!({"error": e.to_string()}));
                        return;
                    }
                };
                // Any peer may try a join, but only while an invite is pending (join.rs).
                if conn.alpn() == ALPN_JOIN {
                    crate::join::accept(&node.joins, conn).await;
                    return;
                }
                // A phone reaches only the Walnut server's connect door, and only when listed (web.rs).
                if conn.alpn() == ALPN_WEB {
                    node.web.accept(conn).await;
                    return;
                }
                let peer = conn.remote_id();
                // The check and the record happen under the incoming lock, which set_members takes
                // after it swaps the list: a removal either is seen here, or finds this connection
                // recorded and closes it.
                {
                    let mut incoming = node.incoming.lock().await;
                    let allowed = node.members.read().await.get(&peer).is_some_and(|m| m.accept);
                    if !allowed {
                        drop(incoming);
                        log::warn("refused a connection from an endpoint that is not a member allowed here", json!({"peer": peer.to_string()}));
                        conn.close(CLOSE_NOT_MEMBER.into(), b"not a member");
                        return;
                    }
                    incoming.entry(peer).or_default().push(conn.clone());
                }
                log::info("member connected", json!({"peer": peer.to_string(), "path": selected_kind(&conn), "conn": conn.stable_id()}));
                log_paths(conn.clone(), peer, "server");
                crate::liveness::watch(conn.clone(), peer, "server");
                while let Ok((send, recv)) = conn.accept_bi().await {
                    let port_file = node.daemon_port_file.clone();
                    tokio::spawn(async move {
                        match daemon_port(&port_file).await {
                            Ok(port) => match TcpStream::connect(("127.0.0.1", port)).await {
                                Ok(tcp) => pipe(tcp, send, recv).await,
                                Err(e) => log::warn("daemon not reachable", json!({"port": port, "error": e.to_string()})),
                            },
                            Err(e) => log::warn("daemon port unknown", json!({"error": e.to_string()})),
                        }
                    });
                }
                let mut incoming = node.incoming.lock().await;
                if let Some(list) = incoming.get_mut(&peer) {
                    list.retain(|c| c.stable_id() != conn.stable_id());
                    if list.is_empty() {
                        incoming.remove(&peer);
                    }
                }
                log::info("member disconnected", json!({"peer": peer.to_string(), "reason": conn.close_reason().map(|r| r.to_string()), "conn": conn.stable_id()}));
            });
        }
    }

    /// After a sleep, each member's cached connection is replaced by a fresh one. A connection
    /// cached across a wake still reads as open (QUIC opens a stream without a round trip) while
    /// its path may be stale, and a stream on it hung until the idle timeout (2026-12-09, a
    /// bad-network simulation: 24 s, where a fresh dial took 0.6 s). The dial runs outside the
    /// member's dial gate, so a stream asked for meanwhile goes on the old connection at once; the
    /// swap is under it. Streams already open on the old connection finish there: it is closed
    /// only once none is left (retire), or by QUIC's idle timeout if its path is gone. A member
    /// the fresh dial does not reach keeps the connection it had.
    pub async fn refresh_outgoing(self: &Arc<Self>, why: &'static str) -> usize {
        let had: Vec<(EndpointId, Connection)> = self.outgoing.lock().await.iter().map(|(p, c)| (*p, c.clone())).collect();
        let n = had.len();
        for (peer, old) in had {
            let node = self.clone();
            tokio::spawn(async move {
                let Some(member) = node.members.read().await.get(&peer).cloned() else { return };
                let fresh = match node.dial(peer, &member).await {
                    Ok(c) => c,
                    Err(e) => {
                        log::warn("a fresh dial to a member failed; it keeps the connection it had", json!({"peer": peer.to_string(), "why": why, "error": format!("{e:#}")}));
                        return;
                    }
                };
                let gate = node.dialing.lock().await.entry(peer).or_default().clone();
                let _one = gate.lock().await;
                let mut out = node.outgoing.lock().await;
                // Looked at with the cache held, so a member removed meanwhile (set_members clears
                // the cache after the member list) never gets this connection stored.
                if !node.members.read().await.contains_key(&peer) {
                    drop(out);
                    fresh.close(CLOSE_REMOVED.into(), b"no longer a member");
                    return;
                }
                let live = out.get(&peer).filter(|c| c.close_reason().is_none()).map(|c| c.stable_id());
                if live.is_some_and(|id| id != old.stable_id()) {
                    // Another connection was dialled meanwhile (the old one closed): this one is not needed.
                    drop(out);
                    fresh.close(CLOSE_SUPERSEDED.into(), b"another connection was dialled meanwhile");
                    return;
                }
                out.insert(peer, fresh.clone());
                drop(out);
                node.retire(peer, old);
                log::info("connection to a member dialled fresh", json!({"peer": peer.to_string(), "why": why, "conn": fresh.stable_id(), "path": selected_kind(&fresh)}));
            });
        }
        n
    }

    /// A connection replaced by a fresh one is closed with CLOSE_SUPERSEDED once no stream this
    /// host opened on it is left (QUIC's close would cut them), looked at every RETIRE_EVERY; at
    /// once with CLOSE_REMOVED when its member was removed meanwhile (it is no longer in the cache
    /// set_members clears).
    fn retire(self: &Arc<Self>, peer: EndpointId, old: Connection) {
        let node = self.clone();
        tokio::spawn(async move {
            while old.close_reason().is_none() {
                if !node.members.read().await.contains_key(&peer) {
                    old.close(CLOSE_REMOVED.into(), b"no longer a member");
                    return;
                }
                if node.streams_on(&old) == 0 {
                    old.close(CLOSE_SUPERSEDED.into(), b"replaced by a fresh connection");
                    log::info("a replaced connection closed: no stream was left on it", json!({"conn": old.stable_id()}));
                    return;
                }
                tokio::time::sleep(RETIRE_EVERY).await;
            }
        });
    }

    /// Counts a stream about to be opened on `conn` until the guard drops (retire).
    pub(crate) fn hold(self: &Arc<Self>, conn: &Connection) -> Held {
        *self.open_streams.lock().unwrap_or_else(|e| e.into_inner()).entry(conn.stable_id()).or_insert(0) += 1;
        Held { node: self.clone(), conn: conn.clone() }
    }

    /// How many streams this host still pipes on `conn`.
    pub(crate) fn streams_on(&self, conn: &Connection) -> usize {
        self.open_streams.lock().unwrap_or_else(|e| e.into_inner()).get(&conn.stable_id()).copied().unwrap_or(0)
    }

    /// Drops the cached connection to a member only if it is still `dead` (under the member's dial
    /// gate), so a stream that failed on an old connection never throws away a fresh one.
    pub(crate) async fn forget(&self, peer: EndpointId, dead: &Connection) {
        let gate = self.dialing.lock().await.entry(peer).or_default().clone();
        let _one = gate.lock().await;
        let mut out = self.outgoing.lock().await;
        if out.get(&peer).is_some_and(|c| c.stable_id() == dead.stable_id()) {
            out.remove(&peer);
        }
    }

    /// The connection cached for a member (tests).
    #[cfg(test)]
    pub(crate) async fn cached(&self, peer: EndpointId) -> Option<Connection> {
        self.outgoing.lock().await.get(&peer).cloned()
    }

    /// Looks every WATCH_EVERY for a sleep (clock_with_sleep ran SLEEP_GAP past std's Instant,
    /// which stops while asleep, so iroh's own timers never see it): then iroh is told the
    /// network may have changed and every member's connection is dialled fresh
    /// (refresh_outgoing). A change of address while awake is iroh's own network monitor's.
    pub async fn watch_sleep(self: Arc<Self>) {
        let mut with_sleep = clock_with_sleep();
        let mut awake = std::time::Instant::now();
        let mut tick = tokio::time::interval(WATCH_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let (w, m) = (clock_with_sleep(), std::time::Instant::now());
            let with_sleep_ran = w.saturating_sub(with_sleep);
            let awake_ran = m.duration_since(awake);
            (with_sleep, awake) = (w, m);
            if slept(with_sleep_ran, awake_ran) {
                log::info("this machine slept: the network is looked at again and members are dialled fresh", json!({"secs": with_sleep_ran.saturating_sub(awake_ran).as_secs()}));
                self.ep.network_change().await;
                self.refresh_outgoing("this machine slept").await;
            }
        }
    }

    /// The live connection to a member, dialled when there is none. A cached one that has heard
    /// nothing from its peer for its quiet bound (liveness.rs) is not handed out: a stream put on
    /// it waited for QUIC's 30 s idle timeout (2026-12-11, a shuttle's Wi-Fi). A fresh one is
    /// dialled instead and the quiet one retired, so its open streams finish where they are; when
    /// the fresh dial fails and the quiet one was heard meanwhile, that one is used after all.
    pub async fn connection(self: &Arc<Self>, peer: EndpointId) -> Result<Connection> {
        let gate = self.dialing.lock().await.entry(peer).or_default().clone();
        let _one = gate.lock().await;
        let cached = self.outgoing.lock().await.get(&peer).filter(|c| c.close_reason().is_none()).cloned();
        let quiet = match cached {
            Some(c) => match crate::liveness::look(&c) {
                Some(q) if !q.live() => {
                    log::warn("the connection to a member is quiet: dialling a fresh one for a new stream", json!({"peer": peer.to_string(), "conn": c.stable_id(), "quietMs": q.quiet.as_millis() as u64, "boundMs": q.bound.as_millis() as u64}));
                    Some(c)
                }
                _ => return Ok(c),
            },
            None => None,
        };
        let member = self.members.read().await.get(&peer).cloned().ok_or_else(|| anyhow!("{peer} is not a member"))?;
        let conn = match self.dial(peer, &member).await {
            Ok(conn) => conn,
            Err(e) => {
                return match quiet {
                    Some(old) if old.close_reason().is_none() && !crate::liveness::is_quiet(&old) => Ok(old),
                    _ => Err(e),
                };
            }
        };
        self.outgoing.lock().await.insert(peer, conn.clone());
        if let Some(old) = quiet {
            self.retire(peer, old);
        }
        Ok(conn)
    }

    /// This machine's network changed (the Walnut server saw its addresses change, control op
    /// `network-change`): iroh looks at the interfaces again, and every member's connection is
    /// dialled fresh (refresh_outgoing) unless a change came less than NETWORK_CHANGE_EVERY ago.
    /// Answers how many were dialled fresh.
    pub async fn network_changed(self: &Arc<Self>) -> usize {
        {
            let mut last = self.last_network_change.lock().unwrap_or_else(|e| e.into_inner());
            let now = std::time::Instant::now();
            if last.is_some_and(|t| now.saturating_duration_since(t) < NETWORK_CHANGE_EVERY) {
                return 0;
            }
            *last = Some(now);
        }
        self.ep.network_change().await;
        let n = self.refresh_outgoing("the network changed").await;
        log::info("the network changed: members are dialled fresh", json!({"members": n}));
        n
    }

    /// One dial to a member (its caller holds the member's dial gate): through the relay first,
    /// then the known addresses.
    async fn dial(&self, peer: EndpointId, member: &Member) -> Result<Connection> {
        // custom: through the user's relays; public: the lookup finds the relay by id; none: addrs only.
        let mut addr = EndpointAddr::new(peer);
        if self.choice == RelayChoice::Custom {
            for r in &self.relays {
                addr = addr.with_relay_url(r.clone());
            }
        }
        // Where it was last seen, in any mode with a relay: a machine that has not moved to
        // this host's relay choice yet (it was away) is still on the relay it had. On the user's
        // own relays never a public one (seen_relays): nothing of his goes through a relay he did
        // not choose, so a machine last seen only on a public relay is reached once it is on his
        // relays too (its own config, or a join again).
        for u in seen_relays(self.choice, &self.relays, &member.relays) {
            addr = addr.with_relay_url(u);
        }
        // With a relay, the handshake goes through it first, with no direct address: the first
        // Initial to arrive pins the handshake to its path, so a direct path whose answers a
        // firewall drops (or that the peer answers from another address) stalls the whole dial.
        // Holepunching adds direct paths once connected, and only a path that answers both
        // ways is validated and used. The known addresses are the fallback when the relay does
        // not get through.
        if self.choice == RelayChoice::Public || (self.choice == RelayChoice::Custom && addr.relay_urls().next().is_some()) {
            match tokio::time::timeout(RELAY_DIAL_TIMEOUT, self.connect_daemon(addr.clone())).await {
                Ok(Ok(conn)) => {
                    log::info("connected to member", json!({"peer": peer.to_string(), "name": member.name, "path": selected_kind(&conn), "conn": conn.stable_id(), "dial": "relay-first"}));
                    log_paths(conn.clone(), peer, "client");
                    crate::liveness::watch(conn.clone(), peer, "client");
                    return Ok(conn);
                }
                Ok(Err(e)) => log::warn("dial through the relay failed; trying the known addresses", json!({"peer": peer.to_string(), "error": format!("{e:#}")})),
                Err(_) => log::warn("dial through the relay did not answer; trying the known addresses", json!({"peer": peer.to_string(), "secs": RELAY_DIAL_TIMEOUT.as_secs()})),
            }
        }
        for a in &member.addrs {
            if let Ok(sa) = a.parse::<SocketAddr>() {
                addr = addr.with_ip_addr(sa);
            }
        }
        let conn = tokio::time::timeout(DIAL_TIMEOUT, self.connect_daemon(addr))
            .await
            .map_err(|_| anyhow!("{} did not answer in {}s", label(member, peer), DIAL_TIMEOUT.as_secs()))?
            .with_context(|| format!("connect to {}", label(member, peer)))?;
        log::info("connected to member", json!({"peer": peer.to_string(), "name": member.name, "path": selected_kind(&conn), "conn": conn.stable_id()}));
        log_paths(conn.clone(), peer, "client");
        crate::liveness::watch(conn.clone(), peer, "client");
        Ok(conn)
    }

    /// One daemon connection on `daemon_transport_config()` (its keep-alive).
    async fn connect_daemon(&self, addr: EndpointAddr) -> Result<Connection> {
        let opts = ConnectOptions::new().with_transport_config(daemon_transport_config());
        Ok(self.ep.connect_with_opts(addr, ALPN_DAEMON, opts).await?.await?)
    }

    /// A 127.0.0.1 port whose every connection is a stream to that member's daemon. One per member.
    pub async fn forward(self: &Arc<Self>, peer: EndpointId) -> Result<u16> {
        if !self.members.read().await.contains_key(&peer) {
            return Err(anyhow!("{peer} is not a member"));
        }
        let mut forwards = self.forwards.lock().await;
        if let Some((port, task)) = forwards.get(&peer)
            && !task.is_finished()
        {
            return Ok(*port);
        }
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = listener.local_addr()?.port();
        let node = self.clone();
        let task = tokio::spawn(async move {
            loop {
                let Ok((tcp, _)) = listener.accept().await else { break };
                let node = node.clone();
                tokio::spawn(async move {
                    // Each stream is counted on its connection while it is piped (Held: a
                    // replaced connection closes only once none is left, retire).
                    let opened = async {
                        let conn = node.connection(peer).await?;
                        let held = node.hold(&conn);
                        match conn.open_bi().await {
                            Ok(s) => Ok((held, s)),
                            Err(_) => {
                                // A connection that died since it was cached: dial once more. Only
                                // that one is forgotten, never a fresh one stored meanwhile.
                                drop(held);
                                node.forget(peer, &conn).await;
                                let conn = node.connection(peer).await?;
                                let held = node.hold(&conn);
                                Ok::<_, anyhow::Error>((held, conn.open_bi().await?))
                            }
                        }
                    };
                    match opened.await {
                        Ok((_held, (send, recv))) => pipe(tcp, send, recv).await,
                        Err(e) => log::warn("forward: no stream to the member", json!({"peer": peer.to_string(), "error": format!("{e:#}")})),
                    }
                });
            }
        });
        forwards.insert(peer, (port, task));
        log::info("forward opened", json!({"peer": peer.to_string(), "port": port}));
        Ok(port)
    }

    /// Dial (if needed) and say how the link to a member goes.
    pub async fn probe(self: &Arc<Self>, peer: EndpointId) -> Result<Value> {
        let conn = self.connection(peer).await?;
        // Give hole punching a moment when the link is only on the relay.
        if selected_kind(&conn) != "direct" {
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
        Ok(link_json(&conn))
    }

    pub async fn status(&self) -> Value {
        let relays: Vec<Value> = self
            .ep
            .home_relay_status()
            .get()
            .iter()
            .map(|r| json!({"url": r.url().to_string(), "connected": r.is_connected(), "error": r.last_error().map(|e| e.to_string())}))
            .collect();
        let members = self.members.read().await.clone();
        let incoming = self.incoming.lock().await;
        let outgoing = self.outgoing.lock().await;
        let forwards = self.forwards.lock().await;
        let mut peers = vec![];
        for (id, m) in &members {
            let out = outgoing.get(id).filter(|c| c.close_reason().is_none());
            let inc = incoming.get(id).map(|v| v.len()).unwrap_or(0);
            let mut p = json!({
                "id": id.to_string(), "name": m.name, "accept": m.accept, "incoming": inc,
                "forwardPort": forwards.get(id).filter(|(_, t)| !t.is_finished()).map(|(p, _)| *p),
            });
            // The newest live one: while a link flaps, the oldest entry is often a connection
            // that is about to time out, and its paths say nothing about the current one. One
            // that still hears its peer comes before a quiet one (liveness.rs), whichever side
            // dialled it.
            let open_in = |c: &&Connection| c.close_reason().is_none();
            let heard_in = incoming.get(id).and_then(|v| v.iter().rev().find(|c| open_in(c) && !crate::liveness::is_quiet(c)));
            let conn = out
                .filter(|c| !crate::liveness::is_quiet(c))
                .or(heard_in)
                .or(out)
                .or_else(|| incoming.get(id).and_then(|v| v.iter().rev().find(open_in).or(v.last())));
            if let Some(c) = conn {
                p["link"] = link_json(c);
            }
            peers.push(p);
        }
        let addr = self.ep.addr();
        json!({
            "id": self.ep.id().to_string(),
            "relayMode": self.choice.as_str(),
            "homeRelay": addr.relay_urls().next().map(|u| u.to_string()),
            "relays": relays,
            "addrs": addr.ip_addrs().map(|a| a.to_string()).collect::<Vec<_>>(),
            "peers": peers,
            "invites": self.joins.status(),
            "web": self.web.status().await,
            "runtime": crate::runtime::status(),
        })
    }
}

fn label(m: &Member, id: EndpointId) -> String {
    if m.name.is_empty() { id.fmt_short().to_string() } else { m.name.clone() }
}

pub fn selected_kind(conn: &Connection) -> &'static str {
    conn.paths().iter().find(|p| p.is_selected()).map(|p| if p.is_relay() { "relay" } else { "direct" }).unwrap_or("none")
}

fn ms(d: Duration) -> f64 {
    (d.as_secs_f64() * 10_000.0).round() / 10.0
}

/// Each path with both of its ends: the remote address and the local one it is sent from.
fn path_json(p: &iroh::endpoint::Path<'_>) -> Value {
    json!({
        "kind": if p.is_relay() { "relay" } else { "direct" },
        "addr": format!("{:?}", p.remote_addr()),
        "local": format!("{:?}", p.local_addr()),
        "selected": p.is_selected(),
        "rttMs": ms(p.rtt()),
        "cc": cc_json(&p.stats()),
    })
}

/// What this end's congestion controller holds on a path and what it lost: the window, its bandwidth
/// estimate (BBR only), the packets it declared lost and its congestion events, and the bytes each
/// way. A link that is slow on the wire shows here which end holds the bytes back.
fn cc_json(s: &iroh::endpoint::PathStats) -> Value {
    json!({
        "cwnd": s.cwnd,
        "bwKbps": s.bandwidth_estimate.map(|b| b / 1000),
        "lost": s.lost_packets,
        "congestionEvents": s.congestion_events,
        "sentPackets": s.sent_packets,
        "txBytes": s.udp_tx.bytes,
        "rxBytes": s.udp_rx.bytes,
    })
}

/// How a connection goes. A daemon connection also says whether it still hears its peer
/// (liveness.rs): `live`, and `quietMs` since it last did; a quiet one is not linked.
pub(crate) fn link_json(conn: &Connection) -> Value {
    let paths = conn.paths();
    let sel = paths.iter().find(|p| p.is_selected());
    let mut v = json!({
        "path": selected_kind(conn),
        "rttMs": sel.map(|p| ms(p.rtt())),
        "side": if conn.side().is_client() { "client" } else { "server" },
        "conn": conn.stable_id(),
        "paths": paths.iter().map(|p| path_json(&p)).collect::<Vec<_>>(),
    });
    if let Some(q) = crate::liveness::look(conn) {
        v["live"] = json!(q.live());
        v["quietMs"] = json!(q.quiet.as_millis() as u64);
        v["quietBoundMs"] = json!(q.bound.as_millis() as u64);
    }
    v
}

/// One log line each time a connection's open paths or its selected path change, on both
/// sides: what is needed to see from the two machines' logs which path each end sends on.
fn log_paths(conn: Connection, peer: EndpointId, side: &'static str) {
    log_stats(conn.clone(), peer, side);
    tokio::spawn(async move {
        use n0_future::StreamExt;
        let id = conn.stable_id();
        let mut stream = conn.paths_stream();
        let mut last = String::new();
        while let Some(list) = stream.next().await {
            let v: Vec<Value> = list.iter().map(|p| json!({
                "kind": if p.is_relay() { "relay" } else { "direct" },
                "addr": format!("{:?}", p.remote_addr()),
                "local": format!("{:?}", p.local_addr()),
                "selected": p.is_selected(),
            })).collect();
            let s = serde_json::to_string(&v).unwrap_or_default();
            if s != last {
                log::info("paths", json!({"peer": peer.to_string(), "side": side, "conn": id, "paths": v}));
                last = s;
            }
        }
    });
}

/// With `WALNUT_NET_STATS_SECS=<n>`, one line every n seconds per connection with its selected
/// path's congestion state (cc_json), while it is open: for a network simulation or a slow link.
fn log_stats(conn: Connection, peer: EndpointId, side: &'static str) {
    let Some(every) = std::env::var("WALNUT_NET_STATS_SECS").ok().and_then(|s| s.trim().parse::<u64>().ok()).filter(|n| *n > 0) else { return };
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(every));
        while conn.close_reason().is_none() {
            tick.tick().await;
            if let Some(p) = conn.paths().iter().find(|p| p.is_selected()) {
                log::info("path stats", json!({"peer": peer.to_string(), "side": side, "conn": conn.stable_id(), "kind": if p.is_relay() { "relay" } else { "direct" }, "rttMs": ms(p.rtt()), "cc": cc_json(&p.stats())}));
            }
        }
    });
}

async fn daemon_port(file: &PathBuf) -> Result<u16> {
    let s = tokio::fs::read_to_string(file).await.with_context(|| format!("read {}", file.display()))?;
    let port: u16 = s.trim().parse().with_context(|| format!("{}: not a port", file.display()))?;
    if port == 0 {
        return Err(anyhow!("{}: port 0", file.display()));
    }
    Ok(port)
}

/// Bytes both ways until each side ends; an end on one side finishes the other.
pub async fn pipe(tcp: TcpStream, send: iroh::endpoint::SendStream, recv: iroh::endpoint::RecvStream) {
    let _ = tcp.set_nodelay(true);
    pipe_io(tcp, send, recv).await
}

/// `pipe` for any byte stream (a unix socket too).
pub async fn pipe_io<S>(io: S, mut send: iroh::endpoint::SendStream, mut recv: iroh::endpoint::RecvStream)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let (mut tr, mut tw) = tokio::io::split(io);
    let up = async {
        let _ = tokio::io::copy(&mut tr, &mut send).await;
        let _ = send.finish();
        // Until the peer acknowledged every byte: a connection closed once its last stream ends
        // (retire) would drop data still in flight on a slow path.
        let _ = send.stopped().await;
    };
    let down = async {
        let _ = tokio::io::copy(&mut recv, &mut tw).await;
        let _ = tokio::io::AsyncWriteExt::shutdown(&mut tw).await;
    };
    tokio::join!(up, down);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(extra: Value) -> Config {
        let mut v = json!({"version": 1, "key": "k", "daemonPortFile": "p", "control": "c"});
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn each_relay_mode_picks_its_preset_and_relays() {
        let url: RelayUrl = "https://relay.example.test".parse().unwrap();
        let custom = Plan { n0: false, relay: Some(RelayMode::custom([url.clone()])) };
        assert_eq!(plan(&cfg(json!({"relays": [url.to_string()]}))).unwrap(), custom);
        assert_eq!(plan(&cfg(json!({"relayMode": "custom", "relays": [url.to_string()]}))).unwrap(), custom);
        let off = Plan { n0: false, relay: Some(RelayMode::Disabled) };
        assert_eq!(plan(&cfg(json!({}))).unwrap(), off);
        assert_eq!(plan(&cfg(json!({"relayMode": "none"}))).unwrap(), off);
        assert_eq!(plan(&cfg(json!({"relayMode": "custom"}))).unwrap(), off);
        // public keeps the N0 preset's own relays: nothing is set over them.
        assert_eq!(plan(&cfg(json!({"relayMode": "public"}))).unwrap(), Plan { n0: true, relay: None });
    }

    /// 2026-12-10: with BBR on every path (0.3.1) the Mac's reads of a dev host over the relay fell
    /// from 0.35 to 3.2 MB/s to 130 to 290 KB/s. BBR's window follows its bandwidth estimate times the
    /// least round trip, and on a relayed path the round trip grows with the relay's TCP queues
    /// (the reverse direction's too), so the window runs out and the estimate falls with it. Cubic
    /// is the default; BBR only when asked for.
    #[test]
    fn a_path_runs_cubic_unless_bbr_is_asked_for() {
        // Built the way noq builds each path's controller.
        let is_cubic = |c: Option<&str>| congestion_for(c).build(std::time::Instant::now(), 1200).into_any().downcast::<noq_proto::congestion::Cubic>().is_ok();
        let is_bbr = |c: Option<&str>| congestion_for(c).build(std::time::Instant::now(), 1200).into_any().downcast::<noq_proto::congestion::Bbr3>().is_ok();
        assert!(is_cubic(None), "no choice is Cubic");
        for c in ["cubic", "", "bogus", "bbr2", "newreno"] {
            assert!(is_cubic(Some(c)), "WALNUT_NET_CC={c:?} is Cubic");
        }
        for c in ["bbr", " BBR ", "Bbr"] {
            assert!(is_bbr(Some(c)), "WALNUT_NET_CC={c:?} is BBR");
        }
        // And it is the one the endpoint runs: endpoint() gives transport_config() to the builder.
        let src = include_str!("node.rs");
        let body = &src[src.find("async fn endpoint(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains(".transport_config(transport_config())"), "endpoint() must use transport_config()");
    }

    /// 2026-12-09, a bad-network simulation: after a wake a stream on the connection cached from
    /// before it hung 24 s where a fresh dial took 0.6 s. A sleep is the clock that runs while
    /// asleep running ahead of std's Instant (which stops then); a slow tick is not, and neither
    /// clock moves when the wall clock is set. The swap itself: join_tests.rs.
    #[test]
    fn a_sleep_is_seen_and_every_member_is_dialled_fresh_after_it() {
        let s = Duration::from_secs;
        assert!(slept(s(900), s(2)), "a 15-minute sleep between two looks");
        assert!(slept(s(7), s(2)), "five seconds the monotonic clock did not see");
        assert!(!slept(s(2), s(2)), "an ordinary look");
        assert!(!slept(s(3), s(2)), "a second of jitter");
        assert!(!slept(s(0), s(30)), "a loop held up: no sleep");
        // Awake, the two clocks run together.
        let (w, m) = (clock_with_sleep(), std::time::Instant::now());
        std::thread::sleep(Duration::from_millis(200));
        assert!(!slept(clock_with_sleep().saturating_sub(w), m.elapsed()), "awake is no sleep");
        assert!(clock_with_sleep().saturating_sub(w) >= Duration::from_millis(150), "the clock with sleep runs while awake");
        // The node runs the watch, and a sleep both tells iroh and dials every member fresh.
        let main = include_str!("main.rs");
        assert!(main.contains("tokio::spawn(node.clone().watch_sleep())"), "main must spawn watch_sleep");
        let src = include_str!("node.rs");
        let body = &src[src.find("pub async fn watch_sleep(").unwrap()..];
        let body = &body[..body.find("\n    }\n").unwrap()];
        assert!(body.contains("network_change()") && body.contains("refresh_outgoing("), "a sleep must tell iroh and refresh the connections");
    }

    #[test]
    fn own_relays_never_dial_a_public_relay_a_member_was_last_seen_on() {
        let own = "https://relay.example.test/".to_string();
        let public = ["https://use1-1.relay.n0.iroh.link./", "https://euc1-1.relay.n0.iroh.link/", "https://use1-1.staging-relay.n0.iroh.link./", "https://USW1-1.RELAY.N0.IROH.LINK./"];
        let seen: Vec<String> = public.iter().map(|s| s.to_string()).chain([own.clone(), "not a url".into()]).collect();
        let custom = seen_relays(RelayChoice::Custom, &[], &seen);
        assert_eq!(custom.iter().map(|u| u.to_string()).collect::<Vec<_>>(), vec![own.clone()]);
        // A public relay the user listed as his own is his choice: it is dialled.
        let listed: RelayUrl = public[1].parse().unwrap();
        let with_listed = seen_relays(RelayChoice::Custom, std::slice::from_ref(&listed), &seen);
        assert_eq!(with_listed.iter().map(|u| u.to_string()).collect::<Vec<_>>(), vec![listed.to_string(), own.clone()]);
        for p in public {
            assert!(is_public_relay(&p.parse().unwrap()), "{p} is a public relay");
        }
        // Lookalikes are not iroh's.
        for other in ["https://n0.iroh.link.example.test/", "https://relay.example.test/n0.iroh.link", "https://xn0.iroh.links/"] {
            assert!(!is_public_relay(&other.parse().unwrap()), "{other} is not a public relay");
        }
        // Public relays: where it was seen, as before. No relay: none.
        assert_eq!(seen_relays(RelayChoice::Public, &[], &seen).len(), public.len() + 1);
        assert!(seen_relays(RelayChoice::None, &[], &seen).is_empty());
    }
}
