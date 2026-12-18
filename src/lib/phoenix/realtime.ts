import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { EMERGENCY_TYPES, SOS_STATUSES } from "./constants";
import type { SosStatus } from "./constants";

/*
 * Live SOS over Supabase Realtime Broadcast, on private channels. Row-level
 * security on realtime.messages decides who may join (see
 * supabase/migrations/*_realtime_sos_broadcast.sql):
 *
 *   sos:<alertId>  "location" from the owner's phone; "status" from the database.
 *                  Only the owner and admins can listen. Only the owner can send.
 *   admin:sos      "raised" / "status" from the database. Only admins can listen;
 *                  nobody can send from a browser, so these can't be spoofed.
 *
 * Broadcasts aren't stored. The database stays the record of truth; these events
 * only make screens update the moment something happens. Every payload is
 * validated on arrival, since another client produced it.
 */

export const ADMIN_SOS_TOPIC = "admin:sos";
export const sosTopic = (alertId: string) => `sos:${alertId}`;

/** How often a phone sends its position while an SOS is live. */
export const LOCATION_INTERVAL_MS = 5000;
const TRAIL_LIMIT = 60;
/** Wait this long after the last user leaves before closing a channel. */
const LINGER_MS = 3000;
const JOIN_TIMEOUT_MS = 15000;

export interface LivePosition {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  /** When the phone sent it (phone clock). */
  at: string;
}

export interface SosStatusEvent {
  status: SosStatus;
  at: string;
}

export interface AdminSosEvent {
  id: string;
  status: SosStatus;
  emergency_type: string;
  at: string;
}

export type Connection = "connecting" | "live" | "reconnecting" | "failed";

/* -------------------------------- validation -------------------------------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Payload = Record<string, unknown>;

const isStatus = (value: unknown): value is SosStatus =>
  typeof value === "string" && (SOS_STATUSES as string[]).includes(value);

const isTime = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

const isCoordinate = (value: unknown, limit: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;

export function parseLocation(p: Payload): LivePosition | null {
  const { latitude, longitude, accuracy, at } = p;
  if (!isCoordinate(latitude, 90) || !isCoordinate(longitude, 180) || !isTime(at)) return null;
  return {
    latitude,
    longitude,
    accuracy:
      typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
    at,
  };
}

export function parseStatus(p: Payload): SosStatusEvent | null {
  const { status, at } = p;
  return isStatus(status) && isTime(at) ? { status, at } : null;
}

export function parseAdminSos(p: Payload): AdminSosEvent | null {
  const { id, status, emergency_type, at } = p;
  if (typeof id !== "string" || !UUID.test(id) || !isStatus(status) || !isTime(at)) return null;
  const known =
    typeof emergency_type === "string" &&
    (EMERGENCY_TYPES as readonly string[]).includes(emergency_type);
  return { id, status, emergency_type: known ? emergency_type : "GENERAL", at };
}

/* ------------------------------ channel manager ----------------------------- */

type Handler = (payload: Payload) => void;

interface SharedChannel {
  topic: string;
  channel: RealtimeChannel | null;
  handlers: Map<string, Set<Handler>>;
  users: number;
  connection: Connection;
  watchers: Set<(connection: Connection) => void>;
  /** Resolves true once joined, false if the first join fails. */
  ready: Promise<boolean>;
  lingerTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

/*
 * One channel per topic, shared by everyone in this tab. supabase.channel()
 * hands back an existing channel for the same topic, including one that is
 * still leaving, so a topic is only reopened after its previous channel has
 * fully closed (`leaving`).
 */
const channels = new Map<string, SharedChannel>();
const leaving = new Map<string, Promise<unknown>>();

function setConnection(shared: SharedChannel, connection: Connection) {
  if (shared.connection === connection) return;
  shared.connection = connection;
  shared.watchers.forEach((watch) => watch(connection));
}

function teardown(shared: SharedChannel) {
  shared.closed = true;
  const { channel, topic } = shared;
  shared.channel = null;
  if (!channel) return;
  const done = supabase.removeChannel(channel).catch(() => undefined);
  leaving.set(topic, done);
  void done.then(() => {
    if (leaving.get(topic) === done) leaving.delete(topic);
  });
}

async function open(shared: SharedChannel): Promise<boolean> {
  await leaving.get(shared.topic);
  // Everyone may have left while we waited (fast navigation, StrictMode).
  if (shared.closed) return false;

  const channel = supabase.channel(shared.topic, {
    config: { private: true, broadcast: { self: false, ack: false } },
  });
  shared.channel = channel;

  channel.on("broadcast", { event: "*" }, (message) => {
    const set = shared.handlers.get(message["event"] as string);
    const payload: unknown = message["payload"];
    if (!set || typeof payload !== "object" || payload === null) return;
    set.forEach((handler) => handler(payload as Payload));
  });

  return new Promise<boolean>((resolve) => {
    let joined = false;
    let settled = false;

    const fail = (reason: string, err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      console.warn(`[realtime] ${shared.topic}: ${reason}`, err?.message ?? "");
      setConnection(shared, "failed");
      // Drop it so the next user starts a fresh join instead of inheriting this one.
      if (channels.get(shared.topic) === shared) channels.delete(shared.topic);
      teardown(shared);
      resolve(false);
    };

    const timer = setTimeout(() => fail("TIMED_OUT"), JOIN_TIMEOUT_MS);

    // supabase-js hands the signed-in user's JWT to the socket itself (and keeps
    // it fresh), which is what private channels authorise against.
    channel.subscribe((status, err) => {
      if (shared.closed) return;
      if (status === "SUBSCRIBED") {
        joined = true;
        setConnection(shared, "live");
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        // Before the first join this means "not allowed" or "unreachable".
        // After it, the socket dropped and realtime-js rejoins on its own.
        if (!joined) fail(status, err);
        else setConnection(shared, "reconnecting");
      }
    });
  });
}

function acquire(topic: string): SharedChannel {
  const existing = channels.get(topic);
  if (existing) {
    existing.users += 1;
    if (existing.lingerTimer) {
      clearTimeout(existing.lingerTimer);
      existing.lingerTimer = null;
    }
    return existing;
  }

  const shared: SharedChannel = {
    topic,
    channel: null,
    handlers: new Map(),
    users: 1,
    connection: "connecting",
    watchers: new Set(),
    ready: Promise.resolve(false),
    lingerTimer: null,
    closed: false,
  };
  channels.set(topic, shared);
  shared.ready = open(shared).catch((err: unknown) => {
    console.warn(`[realtime] ${topic}: join failed`, err);
    setConnection(shared, "failed");
    if (channels.get(topic) === shared) channels.delete(topic);
    teardown(shared);
    return false;
  });
  return shared;
}

function release(shared: SharedChannel) {
  shared.users -= 1;
  if (shared.users > 0 || shared.closed) return;
  // Linger briefly: moving between two pages about the same SOS shouldn't
  // close the channel and immediately reopen it.
  shared.lingerTimer = setTimeout(() => {
    shared.lingerTimer = null;
    if (shared.users > 0) return;
    if (channels.get(shared.topic) === shared) channels.delete(shared.topic);
    teardown(shared);
  }, LINGER_MS);
}

/**
 * Listen for one event on a topic. `onConnection` reports the channel's state
 * now and whenever it changes. Returns an unsubscribe function.
 */
export function listen(
  topic: string,
  event: string,
  handler: (payload: Payload) => void,
  onConnection?: (connection: Connection) => void,
) {
  const shared = acquire(topic);
  const set = shared.handlers.get(event) ?? new Set<Handler>();
  set.add(handler);
  shared.handlers.set(event, set);
  if (onConnection) {
    shared.watchers.add(onConnection);
    onConnection(shared.connection);
  }
  return () => {
    set.delete(handler);
    if (onConnection) shared.watchers.delete(onConnection);
    release(shared);
  };
}

/** Admin feed of SOS raised / status changes, already validated. */
export function listenAdminSos(handler: (kind: "raised" | "status", event: AdminSosEvent) => void) {
  const offs = (["raised", "status"] as const).map((kind) =>
    listen(ADMIN_SOS_TOPIC, kind, (payload) => {
      const event = parseAdminSos(payload);
      if (event) handler(kind, event);
    }),
  );
  return () => offs.forEach((off) => off());
}

/* ----------------------------------- hooks ---------------------------------- */

/**
 * Follow one SOS live. Pass `{ location: false }` for status changes only.
 * `receivedAt` uses this device's clock, so staleness doesn't depend on the
 * sender's clock being right.
 */
export function useLiveSos(alertId: string | null, options: { location?: boolean } = {}) {
  const wantLocation = options.location ?? true;
  const [position, setPosition] = useState<LivePosition | null>(null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [trail, setTrail] = useState<LivePosition[]>([]);
  const [status, setStatus] = useState<SosStatusEvent | null>(null);
  const [connection, setConnectionState] = useState<Connection>("connecting");

  useEffect(() => {
    // A different SOS starts from a clean slate.
    setPosition(null);
    setReceivedAt(null);
    setTrail([]);
    setStatus(null);
    setConnectionState("connecting");
    if (!alertId) return;

    const topic = sosTopic(alertId);
    const offStatus = listen(
      topic,
      "status",
      (payload) => {
        const next = parseStatus(payload);
        if (next) setStatus(next);
      },
      setConnectionState,
    );
    const offLocation = wantLocation
      ? listen(topic, "location", (payload) => {
          const next = parseLocation(payload);
          if (!next) return;
          setPosition(next);
          setReceivedAt(Date.now());
          setTrail((prev) => [...prev, next].slice(-TRAIL_LIMIT));
        })
      : () => undefined;

    return () => {
      offStatus();
      offLocation();
    };
  }, [alertId, wantLocation]);

  return { position, receivedAt, trail, status, connection };
}

/* ------------------------- location sharing (sender) ------------------------ */

export interface SharingState {
  sharing: boolean;
  lastSentAt: string | null;
  error: string | null;
}

const IDLE: SharingState = { sharing: false, lastSentAt: null, error: null };
let sharingState: SharingState = IDLE;
const sharingListeners = new Set<() => void>();

function setSharing(patch: Partial<SharingState>) {
  sharingState = { ...sharingState, ...patch };
  sharingListeners.forEach((listener) => listener());
}

/** Read the sharing state from anywhere, e.g. the SOS page's indicator. */
export function useLocationSharing(): SharingState {
  return useSyncExternalStore(
    (listener) => {
      sharingListeners.add(listener);
      return () => {
        sharingListeners.delete(listener);
      };
    },
    () => sharingState,
    () => IDLE,
  );
}

/**
 * While `alertId` is set, stream the device position on the SOS channel every
 * LOCATION_INTERVAL_MS. The newest fix is re-sent even when the phone isn't
 * moving, so watchers can tell "standing still" from "gone quiet". Mount it once,
 * high in the tree, so sharing keeps going while the person moves around the app.
 */
export function useBroadcastLocation(alertId: string | null) {
  const latest = useRef<Omit<LivePosition, "at"> | null>(null);

  useEffect(() => {
    if (!alertId || typeof navigator === "undefined" || !navigator.geolocation) {
      setSharing(IDLE);
      return;
    }

    const shared = acquire(sosTopic(alertId));
    let stopped = false;
    let wakeLock: { release: () => Promise<void> } | null = null;
    setSharing({ sharing: true, lastSentAt: null, error: null });

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const first = latest.current === null;
        latest.current = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
        };
        // Don't make watchers wait a full interval for the first point.
        if (first) void send();
      },
      (err) => {
        if (!stopped) setSharing({ error: err.message || "Location unavailable" });
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 },
    );

    const send = async () => {
      const fix = latest.current;
      if (stopped || !fix || !(await shared.ready) || stopped || !shared.channel) return;
      if (shared.connection !== "live") {
        setSharing({ error: "Reconnecting to live sharing…" });
        return;
      }
      const at = new Date().toISOString();
      const result = await shared.channel.send({
        type: "broadcast",
        event: "location",
        payload: { ...fix, at },
      });
      if (stopped) return;
      if (result === "ok") setSharing({ lastSentAt: at, error: null });
      else setSharing({ error: "Couldn't send your location. Retrying…" });
    };
    const timer = setInterval(() => void send(), LOCATION_INTERVAL_MS);

    void shared.ready.then((ok) => {
      if (!ok && !stopped) setSharing({ error: "Live sharing couldn't connect" });
    });

    // Keep the screen on while an SOS is live: a locked phone stops sending.
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
    };
    const requestWakeLock = () => {
      if (stopped || document.visibilityState !== "visible" || !nav.wakeLock) return;
      void nav.wakeLock
        .request("screen")
        .then((lock) => {
          if (stopped) void lock.release();
          else wakeLock = lock;
        })
        .catch(() => undefined);
    };
    requestWakeLock();
    document.addEventListener("visibilitychange", requestWakeLock);

    return () => {
      stopped = true;
      clearInterval(timer);
      navigator.geolocation.clearWatch(watchId);
      document.removeEventListener("visibilitychange", requestWakeLock);
      void wakeLock?.release().catch(() => undefined);
      latest.current = null;
      release(shared);
      setSharing(IDLE);
    };
  }, [alertId]);
}
