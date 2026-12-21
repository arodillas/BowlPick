import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  MAX_PARTICIPANTS_PER_ROOM,
  MAX_ROOMS,
  MAX_TOTAL_SLIPS_PER_ROOM,
  MIX_COOLDOWN_MS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  isValidRoomCode,
  normalizeRoomCode,
  validateDisplayName,
  validateRoomSettings,
  validateSlips,
  validateTurnTimeout,
  type BowlDragPayload,
  type PublicParticipant,
  type PublicRoomState,
  type RoomSettings,
  type SessionCredentials,
} from '@bowlpick/shared';
import type { RoomRepository } from '../repository/RoomRepository.js';
import { assignWithoutSelfDraw, fisherYatesShuffle } from './shuffle.js';
import type { PaperSlip, Participant, Room } from './types.js';

export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainError';
  }
}

function generateRoomCode(existingCheck: (code: string) => boolean): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      code += ROOM_CODE_ALPHABET[randomInt(0, ROOM_CODE_ALPHABET.length)];
    }
    if (!existingCheck(code)) {
      return code;
    }
  }
  throw new DomainError('Unable to generate a unique room code. Please try again.');
}

function generateToken(): string {
  return randomBytes(24).toString('hex');
}

function tokensMatch(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0) return false;
  const bufA = Buffer.from(candidate, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function clamp(value: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

export class RoomService {
  constructor(private readonly repo: RoomRepository) {}

  createRoom(
    hostName: unknown,
    settingsInput: unknown,
    socketId: string
  ): { room: Room; credentials: SessionCredentials } {
    const nameCheck = validateDisplayName(hostName);
    if (!nameCheck.valid) {
      throw new DomainError(nameCheck.error!);
    }

    const settingsCheck = validateRoomSettings(settingsInput);
    if (!settingsCheck.valid) {
      throw new DomainError(settingsCheck.error!);
    }

    if (this.repo.listAll().length >= MAX_ROOMS) {
      (this.repo as { purgeExpired?: () => void }).purgeExpired?.();
      if (this.repo.listAll().length >= MAX_ROOMS) {
        throw new DomainError('Server is at room capacity right now. Please try again later.');
      }
    }

    const code = generateRoomCode((c) => Boolean(this.repo.getByCode(c)));
    const hostId = randomUUID();
    const playerToken = generateToken();
    const hostToken = generateToken();
    const now = Date.now();

    const host: Participant = {
      id: hostId,
      displayName: nameCheck.value,
      playerToken,
      isHost: true,
      isConnected: true,
      hasLeft: false,
      socketId,
      slips: [],
      lastSlipSubmittedText: null,
      lastSlipSubmittedAt: 0,
      drawnSlip: null,
      hasConfirmedDone: false,
    };

    const room: Room = {
      code,
      hostToken,
      status: 'OPEN',
      settings: settingsCheck.value,
      participants: new Map([[hostId, host]]),
      turnOrder: [],
      activePickerId: null,
      turnStartedAt: null,
      lastMixedAt: 0,
      turnShakeCount: 0,
      derangementAssignments: new Map(),
      bowlPool: [],
      createdAt: now,
      lastActivityAt: now,
    };

    this.repo.save(room);

    return {
      room,
      credentials: {
        roomCode: code,
        playerId: hostId,
        playerToken,
        hostToken,
        displayName: nameCheck.value,
        roomTitle: settingsCheck.value.title,
      },
    };
  }

  joinRoom(
    rawCode: unknown,
    displayName: unknown,
    socketId: string
  ): { room: Room; credentials: SessionCredentials } {
    const code = normalizeRoomCode(rawCode);
    if (!isValidRoomCode(code)) {
      throw new DomainError('Invalid room code format.');
    }

    const room = this.repo.getByCode(code);
    if (!room) {
      throw new DomainError('Room not found. Check the code and try again.');
    }

    if (room.status !== 'OPEN') {
      throw new DomainError('This bowl is already locked and drawing has started.');
    }

    if (room.participants.size >= MAX_PARTICIPANTS_PER_ROOM) {
      throw new DomainError('This room has reached the maximum number of participants.');
    }

    const nameCheck = validateDisplayName(displayName);
    if (!nameCheck.valid) {
      throw new DomainError(nameCheck.error!);
    }

    const lowerName = nameCheck.value.toLowerCase();
    for (const p of room.participants.values()) {
      if (p.displayName.toLowerCase() === lowerName) {
        throw new DomainError(`"${nameCheck.value}" is already taken in this room.`);
      }
    }

    const playerId = randomUUID();
    const playerToken = generateToken();
    const participant: Participant = {
      id: playerId,
      displayName: nameCheck.value,
      playerToken,
      isHost: false,
      isConnected: true,
      hasLeft: false,
      socketId,
      slips: [],
      lastSlipSubmittedText: null,
      lastSlipSubmittedAt: 0,
      drawnSlip: null,
      hasConfirmedDone: false,
    };

    room.participants.set(playerId, participant);
    room.lastActivityAt = Date.now();
    this.repo.save(room);

    return {
      room,
      credentials: {
        roomCode: code,
        playerId,
        playerToken,
        displayName: nameCheck.value,
        roomTitle: room.settings.title,
      },
    };
  }

  reconnectRoom(
    rawCode: unknown,
    playerToken: unknown,
    hostToken: unknown,
    socketId: string
  ): { room: Room; participant: Participant; previousSocketId: string | null } {
    const code = normalizeRoomCode(rawCode);
    const room = this.repo.getByCode(code);
    if (!room) {
      throw new DomainError('Room no longer exists.');
    }

    const found = this.findParticipantByToken(room, playerToken);
    if (!found || found.hasLeft) {
      throw new DomainError('Session expired or you already left this room.');
    }

    const previousSocketId = found.socketId && found.socketId !== socketId ? found.socketId : null;
    found.isConnected = true;
    found.socketId = socketId;
    if (tokensMatch(hostToken, room.hostToken)) {
      found.isHost = true;
    }

    room.lastActivityAt = Date.now();
    this.repo.save(room);

    return { room, participant: found, previousSocketId };
  }

  markDisconnected(roomCode: string, playerId: string, socketId: string): Room | undefined {
    const room = this.repo.getByCode(roomCode);
    if (!room) return undefined;
    const participant = room.participants.get(playerId);
    if (!participant || participant.socketId !== socketId) return undefined;

    participant.isConnected = false;
    participant.socketId = null;
    this.repo.save(room);
    return room;
  }

  submitSlips(
    roomCode: unknown,
    playerToken: unknown,
    slipsInput: unknown,
    expectedPlayerId?: string,
    expectedSocketId?: string
  ): {
    room: Room;
    playerId: string;
    playerName: string;
    addedCount: number;
    totalSlipsInBowl: number;
    isDuplicate: boolean;
  } {
    const room = this.requireRoom(roomCode);
    if (room.status !== 'OPEN') {
      throw new DomainError('Cannot edit slips after the bowl has been locked.');
    }

    const participant = this.requireAuthenticatedParticipant(
      room,
      playerToken,
      expectedPlayerId,
      expectedSocketId
    );
    const check = validateSlips(slipsInput, room.settings.slipLimitMode);
    if (!check.valid) {
      throw new DomainError(check.error!);
    }

    const currentTotal = Array.from(room.participants.values()).reduce(
      (sum, p) => sum + p.slips.length,
      0
    );
    const now = Date.now();

    if (room.settings.slipLimitMode === 'one_each') {
      if (participant.slips.length >= 1) {
        if (check.values[0] === participant.slips[0].text) {
          return {
            room,
            playerId: participant.id,
            playerName: participant.displayName,
            addedCount: 0,
            totalSlipsInBowl: currentTotal,
            isDuplicate: true,
          };
        }
        throw new DomainError('This room allows only 1 paper slip per player.');
      }
      if (currentTotal + 1 > MAX_TOTAL_SLIPS_PER_ROOM) {
        throw new DomainError('This bowl has reached its maximum safety capacity.');
      }

      participant.slips = [
        {
          id: randomUUID(),
          authorId: participant.id,
          text: check.values[0],
        },
      ];
      participant.lastSlipSubmittedText = check.values[0];
      participant.lastSlipSubmittedAt = now;
      room.lastActivityAt = now;
      this.repo.save(room);

      return {
        room,
        playerId: participant.id,
        playerName: participant.displayName,
        addedCount: 1,
        totalSlipsInBowl: currentTotal + 1,
        isDuplicate: false,
      };
    }

    // Unlimited mode: guard against accidental rapid double-drops of identical text
    if (
      check.values.length === 1 &&
      participant.lastSlipSubmittedText === check.values[0] &&
      now - participant.lastSlipSubmittedAt < 1500
    ) {
      return {
        room,
        playerId: participant.id,
        playerName: participant.displayName,
        addedCount: 0,
        totalSlipsInBowl: currentTotal,
        isDuplicate: true,
      };
    }

    if (currentTotal + check.values.length > MAX_TOTAL_SLIPS_PER_ROOM) {
      throw new DomainError('This bowl has reached its maximum safety capacity.');
    }

    const newSlips = check.values.map((text) => ({
      id: randomUUID(),
      authorId: participant.id,
      text,
    }));
    participant.slips.push(...newSlips);
    participant.lastSlipSubmittedText = check.values[check.values.length - 1];
    participant.lastSlipSubmittedAt = now;
    room.lastActivityAt = now;
    this.repo.save(room);

    return {
      room,
      playerId: participant.id,
      playerName: participant.displayName,
      addedCount: newSlips.length,
      totalSlipsInBowl: currentTotal + newSlips.length,
      isDuplicate: false,
    };
  }

  kickParticipant(
    roomCode: unknown,
    hostToken: unknown,
    targetPlayerId: unknown,
    requesterId?: string,
    expectedSocketId?: string
  ): {
    room: Room;
    kickedSocketId: string | null;
    kickedPlayerName: string;
  } {
    const room = this.requireRoom(roomCode);
    this.requireHostToken(room, hostToken, expectedSocketId);
    if (room.status !== 'OPEN') {
      throw new DomainError('Cannot remove participants after the bowl is locked.');
    }
    if (typeof targetPlayerId !== 'string' || !targetPlayerId) {
      throw new DomainError('Invalid participant.');
    }

    const target = room.participants.get(targetPlayerId);
    if (!target) {
      throw new DomainError('Participant not found.');
    }
    if (target.isHost || requesterId === targetPlayerId) {
      throw new DomainError('The host cannot kick themselves.');
    }

    const kickedSocketId = target.socketId;
    const kickedPlayerName = target.displayName;
    target.slips = [];
    room.participants.delete(targetPlayerId);
    room.lastActivityAt = Date.now();
    this.repo.save(room);

    return { room, kickedSocketId, kickedPlayerName };
  }

  updateTurnTimer(
    roomCode: unknown,
    hostToken: unknown,
    turnTimeoutSeconds: unknown,
    expectedSocketId?: string
  ): Room {
    const room = this.requireRoom(roomCode);
    this.requireHostToken(room, hostToken, expectedSocketId);
    if (room.status !== 'OPEN') {
      throw new DomainError('Turn timer can only be changed before the bowl is locked.');
    }
    const timerCheck = validateTurnTimeout(turnTimeoutSeconds);
    if (!timerCheck.valid) {
      throw new DomainError(timerCheck.error!);
    }
    room.settings = {
      ...room.settings,
      turnTimeoutSeconds: timerCheck.value,
    };
    room.lastActivityAt = Date.now();
    this.repo.save(room);
    return room;
  }

  leaveRoom(
    roomCode: unknown,
    playerToken: unknown,
    expectedPlayerId?: string,
    expectedSocketId?: string
  ): {
    roomClosed: boolean;
    room: Room | null;
    roomCode: string;
    playerId: string;
    wasActivePicker: boolean;
    newHost: {
      id: string;
      displayName: string;
      socketId: string | null;
      hostToken: string;
    } | null;
  } {
    const room = this.requireRoom(roomCode);
    const participant = this.requireAuthenticatedParticipant(
      room,
      playerToken,
      expectedPlayerId,
      expectedSocketId
    );

    let newHost: {
      id: string;
      displayName: string;
      socketId: string | null;
      hostToken: string;
    } | null = null;

    if (participant.isHost) {
      const remaining = Array.from(room.participants.values()).filter(
        (p) => p.id !== participant.id && !p.hasLeft
      );
      if (remaining.length === 0) {
        this.repo.delete(room.code);
        return {
          roomClosed: true,
          room: null,
          roomCode: room.code,
          playerId: participant.id,
          wasActivePicker: false,
          newHost: null,
        };
      }

      // Prefer the oldest currently connected player; otherwise fall back to oldest remaining
      const nextHost = remaining.find((p) => p.isConnected) ?? remaining[0];
      room.hostToken = generateToken();
      participant.isHost = false;
      nextHost.isHost = true;
      newHost = {
        id: nextHost.id,
        displayName: nextHost.displayName,
        socketId: nextHost.socketId,
        hostToken: room.hostToken,
      };
    }

    const wasActivePicker =
      room.status === 'DRAWING' && room.activePickerId === participant.id;

    if (room.status === 'OPEN') {
      participant.slips = [];
      room.participants.delete(participant.id);
    } else {
      participant.hasLeft = true;
      participant.isConnected = false;
      participant.socketId = null;
      if (wasActivePicker) {
        this.advanceTurn(room);
      }
    }

    room.lastActivityAt = Date.now();
    this.repo.save(room);
    return {
      roomClosed: false,
      room,
      roomCode: room.code,
      playerId: participant.id,
      wasActivePicker,
      newHost,
    };
  }

  lockBowl(roomCode: unknown, hostToken: unknown, expectedSocketId?: string): Room {
    const room = this.requireRoom(roomCode);
    this.requireHostToken(room, hostToken, expectedSocketId);
    if (room.status !== 'OPEN') {
      throw new DomainError('The bowl is already locked.');
    }

    const { canStart, reason, eligibleParticipants, allSlips } = this.evaluateStartReadiness(room);
    if (!canStart) {
      throw new DomainError(reason ?? 'Cannot start drawing yet.');
    }

    const eligibleIds = eligibleParticipants.map((p) => p.id);
    const turnOrder = fisherYatesShuffle(eligibleIds);

    room.status = 'DRAWING';
    room.turnOrder = turnOrder;
    room.activePickerId = turnOrder[0] ?? null;
    room.turnStartedAt =
      room.activePickerId && room.settings.turnTimeoutSeconds !== null ? Date.now() : null;
    room.lastMixedAt = 0;
    room.turnShakeCount = 0;

    if (!room.settings.allowSelfDraw && room.settings.slipLimitMode === 'one_each') {
      room.derangementAssignments = assignWithoutSelfDraw(eligibleIds, allSlips);
      room.bowlPool = [];
    } else {
      room.derangementAssignments = new Map();
      room.bowlPool = fisherYatesShuffle(allSlips);
    }

    room.lastActivityAt = Date.now();
    this.repo.save(room);
    return room;
  }

  mixBowl(
    roomCode: unknown,
    playerToken: unknown,
    expectedPlayerId?: string,
    expectedSocketId?: string
  ): { room: Room; pickerId: string; pickerName: string; shakeCount: number } {
    const room = this.requireRoom(roomCode);
    if (room.status !== 'DRAWING') {
      throw new DomainError('You can only mix the bowl during the drawing phase.');
    }
    const picker = this.requireAuthenticatedParticipant(
      room,
      playerToken,
      expectedPlayerId,
      expectedSocketId
    );
    if (room.activePickerId !== picker.id) {
      throw new DomainError('It is not your turn to hold the bowl.');
    }
    if (picker.drawnSlip) {
      throw new DomainError('You have already drawn a slip this turn.');
    }

    const now = Date.now();
    if (now - room.lastMixedAt < MIX_COOLDOWN_MS) {
      throw new DomainError('Slow down! Wait a moment before shaking again.');
    }

    if (!room.settings.allowSelfDraw && room.settings.slipLimitMode === 'one_each') {
      const undrawnIds: string[] = [];
      const undrawnSlips: PaperSlip[] = [];
      for (const pid of room.turnOrder) {
        const p = room.participants.get(pid);
        if (p && !p.drawnSlip) {
          const slip = room.derangementAssignments.get(pid);
          if (slip) {
            undrawnIds.push(pid);
            undrawnSlips.push(slip);
          }
        }
      }
      if (undrawnIds.length >= 2) {
        const remixed = assignWithoutSelfDraw(undrawnIds, undrawnSlips);
        for (const [pid, slip] of remixed.entries()) {
          room.derangementAssignments.set(pid, slip);
        }
      }
    } else {
      room.bowlPool = fisherYatesShuffle(room.bowlPool);
    }

    room.lastMixedAt = now;
    room.turnShakeCount += 1;
    room.lastActivityAt = now;
    this.repo.save(room);

    return {
      room,
      pickerId: picker.id,
      pickerName: picker.displayName,
      shakeCount: room.turnShakeCount,
    };
  }

  validateBowlDrag(
    roomCode: unknown,
    playerToken: unknown,
    payload: Partial<BowlDragPayload>,
    expectedPlayerId?: string,
    expectedSocketId?: string
  ): {
    room: Room;
    pickerId: string;
    pickerName: string;
    dx: number;
    dy: number;
    tilt: number;
    isDragging: boolean;
  } | null {
    const room = this.repo.getByCode(normalizeRoomCode(roomCode));
    if (!room || room.status !== 'DRAWING') {
      return null;
    }
    const picker = this.findParticipantByToken(room, playerToken);
    if (
      !picker ||
      picker.hasLeft ||
      (expectedPlayerId && picker.id !== expectedPlayerId) ||
      (expectedSocketId !== undefined && picker.socketId !== expectedSocketId) ||
      room.activePickerId !== picker.id ||
      picker.drawnSlip !== null
    ) {
      return null;
    }
    return {
      room,
      pickerId: picker.id,
      pickerName: picker.displayName,
      dx: clamp(Number(payload.dx), -1, 1),
      dy: clamp(Number(payload.dy), -1, 1),
      tilt: clamp(Number(payload.tilt), -1, 1),
      isDragging: Boolean(payload.isDragging),
    };
  }

  drawSlip(
    roomCode: unknown,
    playerToken: unknown,
    expectedPlayerId?: string,
    expectedSocketId?: string
  ): Room {
    const room = this.requireRoom(roomCode);
    if (room.status !== 'DRAWING') {
      throw new DomainError('Drawing is not currently active.');
    }
    const picker = this.requireAuthenticatedParticipant(
      room,
      playerToken,
      expectedPlayerId,
      expectedSocketId
    );
    if (room.activePickerId !== picker.id) {
      throw new DomainError('It is not your turn to draw.');
    }
    if (picker.drawnSlip !== null) {
      throw new DomainError('You have already drawn a slip.');
    }

    let drawn: PaperSlip | undefined;
    if (!room.settings.allowSelfDraw && room.settings.slipLimitMode === 'one_each') {
      drawn = room.derangementAssignments.get(picker.id);
      room.derangementAssignments.delete(picker.id);
    } else if (!room.settings.allowSelfDraw && room.settings.slipLimitMode === 'unlimited') {
      let validIndex = -1;
      for (let i = room.bowlPool.length - 1; i >= 0; i--) {
        if (room.bowlPool[i].authorId !== picker.id) {
          validIndex = i;
          break;
        }
      }
      if (validIndex !== -1) {
        drawn = room.bowlPool.splice(validIndex, 1)[0];
      } else {
        drawn = room.bowlPool.pop();
      }
    } else {
      drawn = room.bowlPool.pop();
    }

    if (!drawn) {
      throw new DomainError('No slips remaining in the bowl.');
    }

    picker.drawnSlip = {
      slipId: drawn.id,
      text: drawn.text,
      drawnAt: Date.now(),
    };

    room.lastActivityAt = Date.now();
    this.repo.save(room);
    return room;
  }

  passBowl(
    roomCode: unknown,
    playerToken: unknown,
    expectedPlayerId?: string,
    expectedSocketId?: string
  ): Room {
    const room = this.requireRoom(roomCode);
    if (room.status !== 'DRAWING') {
      throw new DomainError('Drawing is not currently active.');
    }
    const picker = this.requireAuthenticatedParticipant(
      room,
      playerToken,
      expectedPlayerId,
      expectedSocketId
    );
    if (room.activePickerId !== picker.id) {
      throw new DomainError('It is not your turn.');
    }
    if (!picker.drawnSlip) {
      throw new DomainError('You must draw a slip before passing the bowl.');
    }

    picker.hasConfirmedDone = true;
    this.advanceTurn(room);

    room.lastActivityAt = Date.now();
    this.repo.save(room);
    return room;
  }

  skipTurn(roomCode: unknown, hostToken: unknown, expectedSocketId?: string): Room {
    const room = this.requireRoom(roomCode);
    this.requireHostToken(room, hostToken, expectedSocketId);
    if (room.status !== 'DRAWING' || !room.activePickerId) {
      throw new DomainError('No active turn to skip.');
    }

    const currentPicker = room.participants.get(room.activePickerId);
    if (currentPicker && currentPicker.drawnSlip) {
      currentPicker.hasConfirmedDone = true;
      this.advanceTurn(room);
    } else {
      const currentId = room.activePickerId;
      room.turnOrder = room.turnOrder.filter((id) => id !== currentId);
      room.turnOrder.push(currentId);
      this.advanceTurn(room);
    }

    room.lastActivityAt = Date.now();
    this.repo.save(room);
    return room;
  }

  handleTurnTimeout(
    roomCode: string,
    expectedPickerId: string
  ): {
    room: Room;
    timedOutPlayerName: string;
    nextPickerId: string | null;
  } | null {
    const room = this.repo.getByCode(normalizeRoomCode(roomCode));
    if (
      !room ||
      room.status !== 'DRAWING' ||
      room.settings.turnTimeoutSeconds === null ||
      room.settings.turnTimeoutSeconds <= 0 ||
      room.activePickerId !== expectedPickerId
    ) {
      return null;
    }

    const currentPicker = room.participants.get(expectedPickerId);
    if (!currentPicker) {
      return null;
    }

    if (currentPicker.drawnSlip !== null) {
      currentPicker.hasConfirmedDone = true;
      this.advanceTurn(room);
    } else {
      room.turnOrder = room.turnOrder.filter((id) => id !== expectedPickerId);
      room.turnOrder.push(expectedPickerId);

      const nextOtherId = room.turnOrder.find((id) => {
        if (id === expectedPickerId) return false;
        const p = room.participants.get(id);
        return p && !p.hasLeft && p.drawnSlip === null;
      });

      if (!nextOtherId) {
        room.status = 'COMPLETED';
        room.activePickerId = null;
        room.turnStartedAt = null;
        room.turnShakeCount = 0;
      } else {
        room.activePickerId = nextOtherId;
        room.turnStartedAt = Date.now();
        room.turnShakeCount = 0;
      }
    }

    room.lastActivityAt = Date.now();
    this.repo.save(room);
    return {
      room,
      timedOutPlayerName: currentPicker.displayName,
      nextPickerId: room.activePickerId,
    };
  }

  startNewRound(roomCode: unknown, hostToken: unknown, expectedSocketId?: string): Room {
    const room = this.requireRoom(roomCode);
    this.requireHostToken(room, hostToken, expectedSocketId);
    if (room.status !== 'COMPLETED') {
      throw new DomainError('You can only start a new round after the current round completes.');
    }

    room.status = 'OPEN';
    room.turnOrder = [];
    room.activePickerId = null;
    room.turnStartedAt = null;
    room.lastMixedAt = 0;
    room.turnShakeCount = 0;
    room.derangementAssignments.clear();
    room.bowlPool = [];

    for (const [id, p] of room.participants.entries()) {
      if (p.hasLeft) {
        room.participants.delete(id);
        continue;
      }
      p.slips = [];
      p.lastSlipSubmittedText = null;
      p.lastSlipSubmittedAt = 0;
      p.drawnSlip = null;
      p.hasConfirmedDone = false;
    }

    room.lastActivityAt = Date.now();
    this.repo.save(room);
    return room;
  }

  closeRoom(roomCode: unknown, hostToken: unknown, expectedSocketId?: string): void {
    const room = this.requireRoom(roomCode);
    this.requireHostToken(room, hostToken, expectedSocketId);
    this.repo.delete(room.code);
  }

  getPublicRoomState(room: Room, viewerPlayerId: string): PublicRoomState {
    const viewer = this.requireParticipant(room, viewerPlayerId);
    const { canStart, reason } = this.evaluateStartReadiness(room);

    const participants: PublicParticipant[] = Array.from(room.participants.values()).map((p) => ({
      id: p.id,
      displayName: p.displayName,
      isHost: p.isHost,
      isConnected: p.isConnected,
      hasLeft: p.hasLeft,
      slipsSubmittedCount: p.slips.length,
      hasSubmittedAll: p.slips.length >= 1,
      hasDrawn: p.drawnSlip !== null,
    }));

    const totalSlipsInBowl = Array.from(room.participants.values()).reduce(
      (sum, p) => sum + p.slips.length,
      0
    );

    const remainingSlipsInBowl =
      room.status === 'OPEN'
        ? totalSlipsInBowl
        : !room.settings.allowSelfDraw && room.settings.slipLimitMode === 'one_each'
          ? room.derangementAssignments.size
          : room.bowlPool.length;

    return {
      code: room.code,
      status: room.status,
      settings: room.settings,
      participants,
      totalSlipsInBowl,
      remainingSlipsInBowl,
      turnOrder: room.turnOrder,
      activePickerId: room.activePickerId,
      turnStartedAt: room.turnStartedAt,
      canStartDrawing: canStart,
      startBlockedReason: reason,
      me: {
        playerId: viewer.id,
        displayName: viewer.displayName,
        isHost: viewer.isHost,
        mySlips: viewer.slips.map((s) => s.text),
        myDrawnSlip: viewer.drawnSlip,
        hasConfirmedDone: viewer.hasConfirmedDone,
      },
    };
  }

  private advanceTurn(room: Room): void {
    const nextId = room.turnOrder.find((id) => {
      const p = room.participants.get(id);
      return p && !p.hasLeft && p.drawnSlip === null;
    });

    if (!nextId) {
      room.status = 'COMPLETED';
      room.activePickerId = null;
      room.turnStartedAt = null;
      room.turnShakeCount = 0;
    } else {
      room.activePickerId = nextId;
      room.turnStartedAt = room.settings.turnTimeoutSeconds !== null ? Date.now() : null;
      room.turnShakeCount = 0;
    }
  }

  private evaluateStartReadiness(room: Room): {
    canStart: boolean;
    reason: string | null;
    eligibleParticipants: Participant[];
    allSlips: PaperSlip[];
  } {
    const eligibleParticipants = Array.from(room.participants.values()).filter(
      (p) => p.slips.length >= 1
    );
    const allSlips = eligibleParticipants.flatMap((p) => p.slips);

    if (!room.settings.allowSelfDraw) {
      if (eligibleParticipants.length < 2) {
        return {
          canStart: false,
          reason: 'At least 2 participants must submit their slips when self-draw is OFF.',
          eligibleParticipants,
          allSlips,
        };
      }
    } else {
      if (allSlips.length < 1) {
        return {
          canStart: false,
          reason: 'At least 1 paper slip is required to start.',
          eligibleParticipants,
          allSlips,
        };
      }
    }

    return {
      canStart: true,
      reason: null,
      eligibleParticipants,
      allSlips,
    };
  }

  private requireRoom(code: unknown): Room {
    const normalized = normalizeRoomCode(code);
    if (!normalized) {
      throw new DomainError('Invalid room code.');
    }
    const room = this.repo.getByCode(normalized);
    if (!room) {
      throw new DomainError('Room not found.');
    }
    return room;
  }

  private requireHostToken(room: Room, hostToken: unknown, expectedSocketId?: string): void {
    if (!tokensMatch(hostToken, room.hostToken)) {
      throw new DomainError('Invalid host token. Host authorization required.');
    }
    if (expectedSocketId !== undefined) {
      const host = Array.from(room.participants.values()).find((p) => p.isHost && !p.hasLeft);
      if (!host || host.socketId !== expectedSocketId) {
        throw new DomainError('Host socket session is no longer active. Please reconnect.');
      }
    }
  }

  private findParticipantByToken(room: Room, playerToken: unknown): Participant | undefined {
    if (typeof playerToken !== 'string' || playerToken.length === 0) return undefined;
    for (const p of room.participants.values()) {
      if (tokensMatch(playerToken, p.playerToken)) {
        return p;
      }
    }
    return undefined;
  }

  private requireAuthenticatedParticipant(
    room: Room,
    playerToken: unknown,
    expectedPlayerId?: string,
    expectedSocketId?: string
  ): Participant {
    const participant = this.findParticipantByToken(room, playerToken);
    if (!participant || participant.hasLeft) {
      throw new DomainError('Invalid player token. Please rejoin the room.');
    }
    if (expectedPlayerId && participant.id !== expectedPlayerId) {
      throw new DomainError('Session mismatch. Please refresh and rejoin.');
    }
    if (expectedSocketId !== undefined && participant.socketId !== expectedSocketId) {
      throw new DomainError('Socket session is no longer active. Please reconnect.');
    }
    return participant;
  }

  private requireParticipant(room: Room, playerId: string): Participant {
    const participant = room.participants.get(playerId);
    if (!participant) {
      throw new DomainError('You are not a participant in this room.');
    }
    return participant;
  }
}
