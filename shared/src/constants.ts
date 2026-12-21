export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Excludes 0, O, 1, I, L

export const MAX_DISPLAY_NAME_LENGTH = 24;
export const MAX_ROOM_TITLE_LENGTH = 60;
export const MAX_SLIP_TEXT_LENGTH = 200;
export const MIN_SLIPS_PER_PERSON = 1;
export const MAX_SLIPS_PER_PERSON = 5;

export const MAX_ROOMS = 200;
export const MAX_PARTICIPANTS_PER_ROOM = 50;

export const DEFAULT_TURN_TIMEOUT_SECONDS = 45;
export const MIN_TURN_TIMEOUT_SECONDS = 15;
export const MAX_TURN_TIMEOUT_SECONDS = 180;
export const TURN_TIMER_OPTIONS = [null, 30, 45, 60, 90] as const;

export const MIX_COOLDOWN_MS = 500;
export const ROOM_INACTIVITY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
