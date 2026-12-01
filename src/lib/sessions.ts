import {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  DisconnectReason,
  Browsers,
  type WASocket,
  type ConnectionState,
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

type ConnectionCallback = (sessionId: string) => void;

// ---------- session store ----------

const SESSIONS_DIR = "sessions";

const sessions: Map<string, WASocket> = new Map();
const sessionAuthStates: Map<string, Awaited<ReturnType<typeof useMultiFileAuthState>>> = new Map();

let onConnectedCallback: ConnectionCallback | null = null;

// ---------- helpers ----------

function getAuthDir(sessionId: string): string {
  return join(SESSIONS_DIR, sessionId);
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
    // const { version } = await fetchLatestBaileysVersion();
    const { version } = await fetchLatestWaWebVersion();
    if (version && version.length === 3) {
      return version as [number, number, number];
    }
  } catch {
    console.warn("Failed to fetch latest Baileys version, using fallback");
  }

  // hardcoded fallback — known working version
  return [2, 3000, 1044015310];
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

// ---------- public API ----------

export function onConnected(cb: ConnectionCallback) {
  onConnectedCallback = cb;
}

export function getSession(sessionId: string): WASocket | undefined {
  return sessions.get(sessionId);
}

export function getAllSessions(): SessionInfo[] {
  const result: SessionInfo[] = [];
  for (const [id, sock] of sessions) {
    result.push({
      id,
      connected: sock.user !== undefined,
      user: sock.user
        ? {
            id: sock.user.id ?? "",
            name: sock.user.name ?? "",
          }
        : null,
    });
  }
  return result;
}

export async function startSession(
  sessionId: string,
  options?: { pairingCode?: boolean; phoneNumber?: string }
): Promise<StartSessionResult> {
  // already running?
  if (sessions.has(sessionId)) {
    const sock = sessions.get(sessionId)!;
    if (sock.user) {
      return { connected: true };
    }
  }

  const authDir = getAuthDir(sessionId);
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  sessionAuthStates.set(sessionId, { state, saveCreds });

  const version = await resolveVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    browser: Browsers.ubuntu("Chrome"),
    generateHighQualityLinkPreview: true,
  });

  sessions.set(sessionId, sock);

  const result = await new Promise<StartSessionResult>((resolve) => {
    let resolved = false;

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", (update: Partial<ConnectionState>) => {
      if (resolved) return;

      const { connection, lastDisconnect, qr } = update;

      // QR code received
      if (qr) {
        resolved = true;
        resolve({ qr });
        return;
      }

      // connected
      if (connection === "open") {
        resolved = true;
        if (onConnectedCallback) onConnectedCallback(sessionId);
        resolve({ connected: true });
        return;
      }

      // disconnected
      if (connection === "close") {
        const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
        const shouldReconnect =
          statusCode !== DisconnectReason.loggedOut;

        if (statusCode === DisconnectReason.loggedOut) {
          sessions.delete(sessionId);
          sessionAuthStates.delete(sessionId);
        }

        if (!resolved) {
          resolved = true;
          if (!shouldReconnect) {
            resolve({ connected: false });
          }
          // If should reconnect and not resolved yet, wait for QR on reconnect
        }

        // reconnect
        if (shouldReconnect) {
          resolved = false; // allow re-resolution with QR
        }
      }
    });

    // pairing code flow
    if (options?.pairingCode && options?.phoneNumber) {
      (async () => {
        try {
          const code = await sock.requestPairingCode(options.phoneNumber!);
          if (!resolved) {
            resolved = true;
            resolve({ pairingCode: code });
          }
        } catch {
          // pairing failed, wait for QR fallback
        }
      })();
    }
  });

  return result;
}

export async function deleteSession(sessionId: string): Promise<void> {
  const sock = sessions.get(sessionId);
  if (sock) {
    try {
      sock.ev.removeAllListeners("connection.update");
      sock.ev.removeAllListeners("creds.update");
      await sock.logout();
    } catch {
      // ignore logout errors
    }
    sessions.delete(sessionId);
  }

  sessionAuthStates.delete(sessionId);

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
  const sock = sessions.get(sessionId);
  if (!sock?.user) return null;
  return {
    id: sock.user.id ?? "",
    name: sock.user.name ?? "",
  };
}

export function isSessionExist(sessionId: string): boolean {
  const sock = sessions.get(sessionId);
  return sock !== undefined && sock.user !== undefined;
}

export async function loadSavedSessions(): Promise<void> {
  const savedIds = getSavedSessionIds();
  for (const id of savedIds) {
    try {
      const authDir = getAuthDir(id);
      const { state } = await useMultiFileAuthState(authDir);

      // skip if no valid creds (never connected)
      if (!state.creds?.me) continue;

      await startSession(id);
    } catch (err) {
      console.error(`Failed to restore session '${id}':`, err);
    }
  }
}
