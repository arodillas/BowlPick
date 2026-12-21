import {
  MAX_DISPLAY_NAME_LENGTH,
  MAX_ROOM_TITLE_LENGTH,
  MAX_SLIP_TEXT_LENGTH,
  MAX_TURN_TIMEOUT_SECONDS,
  MIN_TURN_TIMEOUT_SECONDS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
} from './constants.js';
import type { RoomSettings, SlipLimitMode } from './types.js';

export function normalizeRoomCode(code: unknown): string {
  if (typeof code !== 'string') return '';
  return code.trim().toUpperCase();
}

export function isValidRoomCode(code: unknown): boolean {
  const normalized = normalizeRoomCode(code);
  if (normalized.length !== ROOM_CODE_LENGTH) return false;
  for (const ch of normalized) {
    if (!ROOM_CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

export function validateDisplayName(
  name: unknown
): { valid: boolean; value: string; error?: string } {
  if (typeof name !== 'string') {
    return { valid: false, value: '', error: 'Display name must be valid text.' };
  }
  const trimmed = name.trim();
  if (!trimmed) {
    return { valid: false, value: trimmed, error: 'Display name cannot be empty.' };
  }
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
    return {
      valid: false,
      value: trimmed,
      error: `Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or less.`,
    };
  }
  return { valid: true, value: trimmed };
}

export function validateTurnTimeout(
  raw: unknown
): { valid: boolean; value: number | null; error?: string } {
  if (raw === null || raw === undefined || raw === 0) {
    return { valid: true, value: null };
  }
  const turnTimeoutSeconds = Math.floor(Number(raw));
  if (
    typeof raw === 'boolean' ||
    !Number.isFinite(turnTimeoutSeconds) ||
    turnTimeoutSeconds < MIN_TURN_TIMEOUT_SECONDS ||
    turnTimeoutSeconds > MAX_TURN_TIMEOUT_SECONDS
  ) {
    return {
      valid: false,
      value: null,
      error: `Turn timeout must be No Timer or between ${MIN_TURN_TIMEOUT_SECONDS} and ${MAX_TURN_TIMEOUT_SECONDS} seconds.`,
    };
  }
  return { valid: true, value: turnTimeoutSeconds };
}

export function validateRoomSettings(settings: unknown): {
  valid: boolean;
  value: RoomSettings;
  error?: string;
} {
  const fallback: RoomSettings = {
    title: '',
    allowSelfDraw: false,
    slipLimitMode: 'one_each',
    turnTimeoutSeconds: null,
  };

  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return { valid: false, value: fallback, error: 'Invalid room settings.' };
  }

  const record = settings as Record<string, unknown>;
  if (typeof record.title !== 'string') {
    return { valid: false, value: fallback, error: 'Room title must be valid text.' };
  }

  const title = record.title.trim();
  if (!title) {
    return { valid: false, value: fallback, error: 'Room title cannot be empty.' };
  }
  if (title.length > MAX_ROOM_TITLE_LENGTH) {
    return {
      valid: false,
      value: fallback,
      error: `Room title must be ${MAX_ROOM_TITLE_LENGTH} characters or less.`,
    };
  }

  const slipLimitMode = record.slipLimitMode;
  if (slipLimitMode !== 'one_each' && slipLimitMode !== 'unlimited') {
    return {
      valid: false,
      value: fallback,
      error: 'Slip limit mode must be "one_each" or "unlimited".',
    };
  }

  const timerCheck = validateTurnTimeout(record.turnTimeoutSeconds);
  if (!timerCheck.valid) {
    return {
      valid: false,
      value: fallback,
      error: timerCheck.error,
    };
  }

  if (typeof record.allowSelfDraw !== 'boolean') {
    return {
      valid: false,
      value: fallback,
      error: 'Allow self-draw must be a boolean.',
    };
  }

  return {
    valid: true,
    value: {
      title,
      allowSelfDraw: record.allowSelfDraw,
      slipLimitMode,
      turnTimeoutSeconds: timerCheck.value,
    },
  };
}

export function validateSlips(
  slips: unknown,
  mode: SlipLimitMode
): { valid: boolean; values: string[]; error?: string } {
  if (!Array.isArray(slips) || slips.length === 0) {
    return {
      valid: false,
      values: [],
      error: 'You must submit at least 1 paper slip.',
    };
  }
  if (mode === 'one_each' && slips.length !== 1) {
    return {
      valid: false,
      values: [],
      error: 'This room allows only 1 paper slip per player.',
    };
  }
  const cleaned: string[] = [];
  for (let i = 0; i < slips.length; i++) {
    if (typeof slips[i] !== 'string') {
      return { valid: false, values: [], error: `Slip #${i + 1} must be valid text.` };
    }
    const trimmed = slips[i].trim();
    if (!trimmed) {
      return { valid: false, values: [], error: `Slip #${i + 1} cannot be empty.` };
    }
    if (trimmed.length > MAX_SLIP_TEXT_LENGTH) {
      return {
        valid: false,
        values: [],
        error: `Slip #${i + 1} must be ${MAX_SLIP_TEXT_LENGTH} characters or less.`,
      };
    }
    cleaned.push(trimmed);
  }
  return { valid: true, values: cleaned };
}
