import {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestWaWebVersion,
  DisconnectReason,
  Browsers,
  type WASocket,
  type ConnectionState,
  type WAMessage,
} from "@whiskeysockets/baileys";
import { readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

// ---------- types ----------

export interface SessionInfo {
  id: string;
  connected: boolean;
  user?: {
    id: string;
    name: string;
  } | null;
}

export interface StartSessionResult {
  qr?: string;
  pairingCode?: string;
  connected?: boolean;
}

export interface StartSessionOptions {
  pairingCode?: boolean;
  phoneNumber?: string;
}

type ConnectionCallback = (sessionId: string) => void;
type SessionState = "connecting" | "open" | "closed";

interface StartWaiter {
  resolve: (result: StartSessionResult) => void;
  timer: NodeJS.Timeout;
  /** true when the caller asked to pair (may pair with a code) */
  explicit: boolean;
  /** true when this waiter is waiting for a pairing code instead of a QR */
  wantsPairingCode: boolean;
}

interface SessionEntry {
  sessionId: string;
  sock: WASocket;
  state: SessionState;
  qr?: string;
  pairingCode?: string;
  pairingPromise?: Promise<string | undefined>;
  phoneNumber?: string;
  reconnectAttempts: number;
  repairAttempts: number;
  manualClose: boolean;
  /** true once this socket has actually opened at least once */
  hasOpened: boolean;
  waiters: StartWaiter[];
}

// ---------- session store ----------

const SESSIONS_DIR = "sessions";

/** QR codes rotate and expire, so a start request cannot wait forever */
const START_TIMEOUT_MS = 120_000;
/** Stop retrying a permanently unreachable session instead of looping forever */
const MAX_RECONNECT_ATTEMPTS = 10;
/** Fresh credentials may still be rejected once; retry the cleanup path only once */
const MAX_REPAIR_ATTEMPTS = 1;

const sessions: Map<string, SessionEntry> = new Map();

/** Guards against two simultaneous starts creating duplicate sockets for one session */
const pendingConnections: Map<string, Promise<SessionEntry>> = new Map();

/** Sessions whose stored credentials WhatsApp already rejected; skip the doomed restore */
const staleSessions: Set<string> = new Set();

/** Small in-memory store of recently sent messages, used to answer resend requests */
const messageCache = new Map<string, WAMessage["message"]>();

let onConnectedCallback: ConnectionCallback | null = null;

// ---------- helpers ----------

function getAuthDir(sessionId: string): string {
  return join(SESSIONS_DIR, sessionId);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizePhoneNumber(phoneNumber: string): string {
  return phoneNumber.replace(/\D/g, "");
}

async function resolveVersion(): Promise<[number, number, number]> {
  // manual override via env
  if (process.env.WA_VERSION) {
    const parts = process.env.WA_VERSION.split(".").map(Number);
    if (parts.length === 3 && parts.every((n) => !isNaN(n))) {
      return parts as [number, number, number];
    }
  }

  try {
    const { version } = await fetchLatestWaWebVersion();
    if (version && version.length === 3) {
      return version as [number, number, number];
    }
  } catch {
    console.warn("Failed to fetch latest WhatsApp Web version, using fallback");
  }

  // hardcoded fallback — known working version
  return [2, 3000, 1056633114];
}

/** Walk existing session folders and return list of IDs that have creds */
export function getSavedSessionIds(): string[] {
  if (!existsSync(SESSIONS_DIR)) return [];
  try {
    return readdirSync(SESSIONS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function isPairingPending(entry: SessionEntry): boolean {
  return entry.waiters.some((waiter) => waiter.wantsPairingCode);
}

function settleWaiters(entry: SessionEntry, result: StartSessionResult) {
  if (entry.waiters.length === 0) return;
  // Mutate in place: a reconnect may inherit this exact array.
  const waiters = entry.waiters.splice(0, entry.waiters.length);
  for (const waiter of waiters) {
    clearTimeout(waiter.timer);
    waiter.resolve(result);
  }
}

function teardown(entry: SessionEntry) {
  entry.manualClose = true;
  try {
    entry.sock.ev.removeAllListeners("connection.update");
    entry.sock.ev.removeAllListeners("creds.update");
  } catch {
    // ignore listener cleanup errors
  }
}

// ---------- pairing ----------

async function ensurePairingCode(entry: SessionEntry): Promise<string | undefined> {
  if (entry.pairingCode) return entry.pairingCode;
  if (!entry.phoneNumber) return undefined;

  if (!entry.pairingPromise) {
    entry.pairingPromise = (async () => {
      try {
        // A pairing code can only be requested once the noise handshake has completed,
        // which is exactly when the first QR arrives.
        return await entry.sock.requestPairingCode(entry.phoneNumber!);
      } catch (err) {
        console.warn(
          `Failed to request pairing code for '${entry.sessionId}':`,
          (err as Error)?.message
        );
        return undefined;
      } finally {
        entry.pairingPromise = undefined;
      }
    })();
  }

  const code = await entry.pairingPromise;
  if (!code) return undefined;

  entry.pairingCode = code;
  // Hand the code to everyone waiting for it, and stop asking WhatsApp for new codes
  // while the user is still typing this one in.
  settleWaiters(entry, { pairingCode: code });
  return code;
}

// ---------- connection ----------

function handleConnectionUpdate(entry: SessionEntry, update: Partial<ConnectionState>) {
  const { connection, lastDisconnect, qr, isNewLogin } = update;

  if (isNewLogin) {
    // Phone accepted the pairing; the next connection is a normal login.
    entry.pairingCode = undefined;
    entry.phoneNumber = undefined;
  }

  if (qr) {
    entry.qr = qr;
    entry.state = "connecting";

    if (isPairingPending(entry)) {
      // Do not resolve with the QR when a caller asked for a pairing code:
      // request the code now and fall back to the QR only if that fails.
      void ensurePairingCode(entry).then((code) => {
        if (!code && entry.state !== "open") {
          for (const waiter of entry.waiters) waiter.wantsPairingCode = false;
          settleWaiters(entry, { qr: entry.qr! });
        }
      });
      return;
    }

    settleWaiters(entry, { qr });
    return;
  }

  if (connection === "open") {
    entry.state = "open";
    entry.hasOpened = true;
    entry.qr = undefined;
    entry.pairingCode = undefined;
    entry.phoneNumber = undefined;
    entry.reconnectAttempts = 0;
    entry.repairAttempts = 0;
    staleSessions.delete(entry.sessionId);
    settleWaiters(entry, { connected: true });
    onConnectedCallback?.(entry.sessionId);
    return;
  }

  if (connection === "close") {
    entry.state = "closed";
    entry.qr = undefined;

    if (entry.manualClose) {
      settleWaiters(entry, { connected: false });
      return;
    }

    const statusCode = (lastDisconnect?.error as any)?.output?.statusCode as
      | number
      | undefined;

    if (statusCode === DisconnectReason.connectionReplaced) {
      // Another process or device took over this session; reconnecting would fight it.
      console.warn(
        `Session '${entry.sessionId}' was replaced by another connection, not reconnecting`
      );
      sessions.delete(entry.sessionId);
      settleWaiters(entry, { connected: false });
      return;
    }

    const isLoggedOut = statusCode === DisconnectReason.loggedOut;
    // Only discard stored credentials when a caller is actively waiting to pair,
    // so a background restore never wipes a session behind the user's back.
    const canRepair =
      isLoggedOut &&
      entry.waiters.some((waiter) => waiter.explicit) &&
      entry.repairAttempts < MAX_REPAIR_ATTEMPTS;

    if (isLoggedOut && !canRepair) {
      console.warn(
        `Session '${entry.sessionId}' is logged out (status ${statusCode}); call /session/start to pair again`
      );
      staleSessions.add(entry.sessionId);
      sessions.delete(entry.sessionId);
      settleWaiters(entry, { connected: false });
      return;
    }

    // The QR rotation ran out: nobody can scan anymore. Keep retrying only if this
    // session had been working before, otherwise stop wasting handshakes.
    const isAbandonedPairing =
      statusCode === DisconnectReason.timedOut && entry.waiters.length === 0 && !entry.hasOpened;

    if (isAbandonedPairing) {
      sessions.delete(entry.sessionId);
      return;
    }

    if (!canRepair && entry.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      console.error(
        `Session '${entry.sessionId}' could not be reconnected after ${entry.reconnectAttempts} attempts`
      );
      sessions.delete(entry.sessionId);
      settleWaiters(entry, { connected: false });
      return;
    }

    const attempt = canRepair ? entry.reconnectAttempts : entry.reconnectAttempts + 1;
    void reconnect(entry, { repair: canRepair, attempt, statusCode });
  }
}

async function reconnect(
  entry: SessionEntry,
  { repair, attempt, statusCode }: { repair: boolean; attempt: number; statusCode?: number }
) {
  const delay = repair ? 0 : Math.min(1_000 * 2 ** attempt, 30_000) + Math.random() * 500;
  const { sessionId } = entry;

  if (repair) {
    console.warn(
      `Session '${sessionId}' credentials are no longer valid (status ${statusCode ?? "unknown"}), re-pairing with a fresh QR`
    );
  }

  await sleep(delay);

  // A newer connection for this session superseded us.
  if (sessions.get(sessionId) !== entry) return;

  teardown(entry);
  sessions.delete(sessionId);

  try {
    const next = await createConnection(sessionId, { repair });
    next.reconnectAttempts = repair ? 0 : attempt;
    next.repairAttempts = repair ? entry.repairAttempts + 1 : entry.repairAttempts;
    next.waiters = entry.waiters;
    next.phoneNumber = entry.phoneNumber;
  } catch (err) {
    console.error(`Failed to reconnect session '${sessionId}':`, err);
    settleWaiters(entry, { connected: false });
    sessions.delete(sessionId);
  }
}

async function createConnection(
  sessionId: string,
  { repair = false }: { repair?: boolean } = {}
): Promise<SessionEntry> {
  const authDir = getAuthDir(sessionId);

  if (repair && existsSync(authDir)) {
    try {
      rmSync(authDir, { recursive: true, force: true });
    } catch (err) {
      console.warn(`Failed to clear invalid credentials for '${sessionId}':`, err);
    }
  }

  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const version = await resolveVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    browser: Browsers.ubuntu("Chrome"),
    generateHighQualityLinkPreview: true,
    getMessage: async (key) => messageCache.get(`${sessionId}:${key.id}`) ?? undefined,
  });

  const entry: SessionEntry = {
    sessionId,
    sock,
    state: "connecting",
    reconnectAttempts: 0,
    repairAttempts: 0,
    manualClose: false,
    hasOpened: false,
    waiters: [],
  };

  sessions.set(sessionId, entry);

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", (update) => handleConnectionUpdate(entry, update));

  return entry;
}

/** Reuse an in-flight connection attempt so concurrent starts share one socket */
async function getOrCreateConnection(sessionId: string): Promise<SessionEntry> {
  const existing = sessions.get(sessionId);
  if (existing) return existing;

  const pending = pendingConnections.get(sessionId);
  if (pending) return pending;

  // Credentials known to be rejected: start clean instead of replaying a doomed handshake.
  const repair = staleSessions.delete(sessionId);

  const creation = createConnection(sessionId, { repair }).finally(() => {
    pendingConnections.delete(sessionId);
  });

  pendingConnections.set(sessionId, creation);
  return creation;
}

function waitForStart(
  entry: SessionEntry,
  options: StartSessionOptions | undefined,
  { explicit = true }: { explicit?: boolean } = {}
): Promise<StartSessionResult> {
  if (entry.state === "open") return Promise.resolve({ connected: true });

  const wantsPairingCode = Boolean(options?.pairingCode && options?.phoneNumber);

  if (wantsPairingCode) {
    entry.phoneNumber = normalizePhoneNumber(options!.phoneNumber!);
  }

  return new Promise<StartSessionResult>((resolve) => {
    const waiter: StartWaiter = {
      resolve,
      explicit,
      wantsPairingCode,
      timer: setTimeout(() => {
        // Mutate in place so a reconnect that shares this array stays consistent.
        const index = entry.waiters.indexOf(waiter);
        if (index !== -1) entry.waiters.splice(index, 1);
        resolve({ connected: entry.state === "open" });
      }, START_TIMEOUT_MS),
    };

    entry.waiters.push(waiter);

    if (entry.state === "open") {
      settleWaiters(entry, { connected: true });
      return;
    }

    if (wantsPairingCode) {
      // The handshake may already be done (retry call), so try right away.
      if (entry.qr) void ensurePairingCode(entry);
      return;
    }

    if (entry.qr) settleWaiters(entry, { qr: entry.qr });
  });
}

// ---------- public API ----------

export function onConnected(cb: ConnectionCallback) {
  onConnectedCallback = cb;
}

export function getSession(sessionId: string): WASocket | undefined {
  return sessions.get(sessionId)?.sock;
}

export function isSessionConnected(sessionId: string): boolean {
  return sessions.get(sessionId)?.state === "open";
}

export function getAllSessions(): SessionInfo[] {
  const result: SessionInfo[] = [];
  for (const [id, entry] of sessions) {
    const connected = entry.state === "open";
    // creds.me is also set while a pairing code is pending, so only expose the
    // account once the connection is actually open.
    const user = connected ? entry.sock.user : undefined;
    result.push({
      id,
      connected,
      user: user
        ? {
            id: user.id ?? "",
            name: user.name ?? "",
          }
        : null,
    });
  }
  return result;
}

export async function startSession(
  sessionId: string,
  options?: StartSessionOptions,
  { explicit = true }: { explicit?: boolean } = {}
): Promise<StartSessionResult> {
  const existing = sessions.get(sessionId);

  if (existing?.state === "open") {
    return { connected: true };
  }

  const entry = existing ?? (await getOrCreateConnection(sessionId));

  return waitForStart(entry, options, { explicit });
}

export function cacheSentMessage(sessionId: string, message: WAMessage) {
  if (!message.key.id) return;
  messageCache.set(`${sessionId}:${message.key.id}`, message.message);
  if (messageCache.size > 500) {
    const oldest = messageCache.keys().next().value;
    if (oldest) messageCache.delete(oldest);
  }
}

export async function deleteSession(sessionId: string): Promise<void> {
  const entry = sessions.get(sessionId);
  if (entry) {
    teardown(entry);
    settleWaiters(entry, { connected: false });
    try {
      await entry.sock.logout();
    } catch {
      // ignore logout errors
    }
    sessions.delete(sessionId);
  }

  pendingConnections.delete(sessionId);
  staleSessions.delete(sessionId);

  const authDir = getAuthDir(sessionId);
  if (existsSync(authDir)) {
    try {
      rmSync(authDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

export function getSessionDetails(sessionId: string): {
  id: string;
  name: string;
} | null {
  const entry = sessions.get(sessionId);
  if (entry?.state !== "open" || !entry.sock.user) return null;
  return {
    id: entry.sock.user.id ?? "",
    name: entry.sock.user.name ?? "",
  };
}

export function isSessionExist(sessionId: string): boolean {
  return isSessionConnected(sessionId);
}

export async function loadSavedSessions(): Promise<void> {
  const savedIds = getSavedSessionIds();
  for (const id of savedIds) {
    try {
      const authDir = getAuthDir(id);
      const { state } = await useMultiFileAuthState(authDir);

      // skip if no valid creds (never connected)
      if (!state.creds?.me) continue;

      // restore in the background; stale credentials are detected and re-paired on demand
      void startSession(id, undefined, { explicit: false }).catch((err) => {
        console.error(`Failed to restore session '${id}':`, err);
      });
    } catch (err) {
      console.error(`Failed to restore session '${id}':`, err);
    }
  }
}