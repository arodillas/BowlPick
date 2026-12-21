import { io, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  SessionCredentials,
} from '@bowlpick/shared';

export const SERVER_URL = (import.meta.env.VITE_SERVER_URL ?? 'http://localhost:3001').replace(
  /\/+$/,
  ''
);

export type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export const socket: TypedClientSocket = io(SERVER_URL, {
  autoConnect: true,
});

const STORAGE_PREFIX = 'bowlpick_session_';

export function saveSessionCredentials(creds: SessionCredentials): void {
  const key = `${STORAGE_PREFIX}${creds.roomCode.toUpperCase()}`;
  const withTimestamp: SessionCredentials = {
    ...creds,
    savedAt: creds.savedAt ?? Date.now(),
  };
  const serialized = JSON.stringify(withTimestamp);
  sessionStorage.setItem(key, serialized);
  localStorage.setItem(key, serialized);
}

export function loadTabSessionCredentials(roomCode: string): SessionCredentials | null {
  try {
    const raw = sessionStorage.getItem(`${STORAGE_PREFIX}${roomCode.toUpperCase()}`);
    if (!raw) return null;
    return JSON.parse(raw) as SessionCredentials;
  } catch {
    return null;
  }
}

export function loadSavedSessionCredentials(roomCode: string): SessionCredentials | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${roomCode.toUpperCase()}`);
    if (!raw) return null;
    return JSON.parse(raw) as SessionCredentials;
  } catch {
    return null;
  }
}

export function listSavedSessions(): SessionCredentials[] {
  const results: SessionCredentials[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(STORAGE_PREFIX)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<SessionCredentials>;
      if (
        typeof parsed?.roomCode === 'string' &&
        typeof parsed?.playerToken === 'string' &&
        parsed.roomCode.length > 0 &&
        parsed.playerToken.length > 0
      ) {
        results.push(parsed as SessionCredentials);
      }
    }
  } catch {
    return [];
  }
  return results.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
}

export function clearSessionCredentials(roomCode: string): void {
  const key = `${STORAGE_PREFIX}${roomCode.toUpperCase()}`;
  sessionStorage.removeItem(key);
  localStorage.removeItem(key);
}
