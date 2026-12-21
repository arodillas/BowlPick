export type RoomStatus = 'OPEN' | 'DRAWING' | 'COMPLETED';
export type SlipLimitMode = 'one_each' | 'unlimited';

export interface RoomSettings {
  title: string;
  allowSelfDraw: boolean;
  slipLimitMode: SlipLimitMode;
  turnTimeoutSeconds: number | null;
}

export interface PublicParticipant {
  id: string;
  displayName: string;
  isHost: boolean;
  isConnected: boolean;
  hasLeft: boolean;
  slipsSubmittedCount: number;
  hasSubmittedAll: boolean;
  hasDrawn: boolean;
}

export interface DrawnSlipInfo {
  slipId: string;
  text: string;
  drawnAt: number;
}

export interface PublicRoomState {
  code: string;
  status: RoomStatus;
  settings: RoomSettings;
  participants: PublicParticipant[];
  totalSlipsInBowl: number;
  remainingSlipsInBowl: number;
  turnOrder: string[]; // Array of participant IDs
  activePickerId: string | null;
  turnStartedAt: number | null;
  canStartDrawing: boolean;
  startBlockedReason: string | null;
  // Scoped strictly to the requesting player:
  me: {
    playerId: string;
    displayName: string;
    isHost: boolean;
    mySlips: string[]; // Only this player's own submitted slip texts
    myDrawnSlip: DrawnSlipInfo | null; // Only this player's own drawn slip
    hasConfirmedDone: boolean;
  };
}

export interface SessionCredentials {
  roomCode: string;
  playerId: string;
  playerToken: string;
  hostToken?: string;
  displayName?: string;
  roomTitle?: string;
  savedAt?: number;
}
