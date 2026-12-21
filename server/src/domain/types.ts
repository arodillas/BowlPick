import type { DrawnSlipInfo, RoomSettings, RoomStatus } from '@bowlpick/shared';

export interface PaperSlip {
  id: string;
  authorId: string;
  text: string;
}

export interface Participant {
  id: string;
  displayName: string;
  playerToken: string;
  isHost: boolean;
  isConnected: boolean;
  hasLeft: boolean;
  socketId: string | null;
  slips: PaperSlip[];
  lastSlipSubmittedText: string | null;
  lastSlipSubmittedAt: number;
  drawnSlip: DrawnSlipInfo | null;
  hasConfirmedDone: boolean;
}

export interface Room {
  code: string;
  hostToken: string;
  status: RoomStatus;
  settings: RoomSettings;
  participants: Map<string, Participant>;
  turnOrder: string[];
  activePickerId: string | null;
  turnStartedAt: number | null;
  lastMixedAt: number;
  turnShakeCount: number;
  // When allowSelfDraw is false and slipLimitMode === 'one_each', we precompute a valid
  // derangement mapping participantId -> PaperSlip, and re-permute remaining pairs on bowl shake.
  derangementAssignments: Map<string, PaperSlip>;
  // When allowSelfDraw is true or slipLimitMode === 'unlimited', we use a shuffled pool stack.
  bowlPool: PaperSlip[];
  createdAt: number;
  lastActivityAt: number;
}
