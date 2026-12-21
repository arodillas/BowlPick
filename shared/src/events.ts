import type { PublicRoomState, RoomSettings, SessionCredentials } from './types.js';

export interface ActionResponse<T = undefined> {
  ok: boolean;
  error?: string;
  data?: T;
}

export interface HostActionPayload {
  roomCode: string;
  hostToken: string;
}

export interface PlayerActionPayload {
  roomCode: string;
  playerToken: string;
}

export interface CreateRoomPayload {
  hostName: string;
  settings: RoomSettings;
}

export interface CreateRoomResult {
  credentials: SessionCredentials;
  roomState: PublicRoomState;
}

export interface JoinRoomPayload {
  roomCode: string;
  displayName: string;
}

export interface JoinRoomResult {
  credentials: SessionCredentials;
  roomState: PublicRoomState;
}

export interface ReconnectRoomPayload {
  roomCode: string;
  playerToken: string;
  hostToken?: string;
}

export interface SubmitSlipsPayload {
  roomCode: string;
  playerToken: string;
  slips: string[];
}

export interface KickParticipantPayload {
  roomCode: string;
  hostToken: string;
  targetPlayerId: string;
}

export interface UpdateTurnTimerPayload {
  roomCode: string;
  hostToken: string;
  turnTimeoutSeconds: number | null;
}

export interface LeaveRoomPayload {
  roomCode: string;
  playerToken: string;
}

export interface BowlShakenEvent {
  pickerId: string;
  pickerName: string;
  shakeCount: number;
  timestamp: number;
}

export interface BowlDragPayload {
  roomCode: string;
  playerToken: string;
  dx: number;
  dy: number;
  tilt: number;
  isDragging: boolean;
}

export interface BowlDraggedEvent {
  pickerId: string;
  pickerName: string;
  dx: number;
  dy: number;
  tilt: number;
  isDragging: boolean;
  timestamp: number;
}

export interface TurnTimeoutEvent {
  timedOutPlayerId: string;
  timedOutPlayerName: string;
  nextPickerId: string | null;
  message: string;
  timestamp: number;
}

export interface SlipDroppedEvent {
  playerId: string;
  playerName: string;
  addedCount: number;
  totalSlipsInBowl: number;
  timestamp: number;
}

export interface HostPromotedEvent {
  roomCode: string;
  hostToken: string;
  message: string;
  timestamp: number;
}

export interface ServerToClientEvents {
  room_state: (state: PublicRoomState) => void;
  bowl_shaken: (event: BowlShakenEvent) => void;
  bowl_dragged: (event: BowlDraggedEvent) => void;
  slip_dropped: (event: SlipDroppedEvent) => void;
  host_promoted: (event: HostPromotedEvent) => void;
  turn_timed_out: (event: TurnTimeoutEvent) => void;
  kicked: (reason: string) => void;
  room_closed: (reason: string) => void;
}

export interface ClientToServerEvents {
  create_room: (
    payload: CreateRoomPayload,
    callback: (res: ActionResponse<CreateRoomResult>) => void
  ) => void;
  join_room: (
    payload: JoinRoomPayload,
    callback: (res: ActionResponse<JoinRoomResult>) => void
  ) => void;
  reconnect_room: (
    payload: ReconnectRoomPayload,
    callback: (res: ActionResponse<{ roomState: PublicRoomState; hostToken?: string }>) => void
  ) => void;
  submit_slips: (
    payload: SubmitSlipsPayload,
    callback: (res: ActionResponse) => void
  ) => void;
  kick_participant: (
    payload: KickParticipantPayload,
    callback: (res: ActionResponse) => void
  ) => void;
  update_turn_timer: (
    payload: UpdateTurnTimerPayload,
    callback: (res: ActionResponse) => void
  ) => void;
  leave_room: (
    payload: LeaveRoomPayload,
    callback: (res: ActionResponse) => void
  ) => void;
  lock_bowl: (payload: HostActionPayload, callback: (res: ActionResponse) => void) => void;
  mix_bowl: (payload: PlayerActionPayload, callback: (res: ActionResponse) => void) => void;
  bowl_drag: (payload: BowlDragPayload) => void;
  draw_slip: (payload: PlayerActionPayload, callback: (res: ActionResponse) => void) => void;
  pass_bowl: (payload: PlayerActionPayload, callback: (res: ActionResponse) => void) => void;
  skip_turn: (payload: HostActionPayload, callback: (res: ActionResponse) => void) => void;
  start_new_round: (payload: HostActionPayload, callback: (res: ActionResponse) => void) => void;
  close_room: (payload: HostActionPayload, callback: (res: ActionResponse) => void) => void;
}
