import type { Server, Socket } from 'socket.io';
import type {
  ActionResponse,
  ClientToServerEvents,
  ServerToClientEvents,
} from '@bowlpick/shared';
import { DomainError, RoomService } from '../domain/roomService.js';
import type { Room } from '../domain/types.js';
import { SocketRateLimiter } from './rateLimiter.js';
import { TurnTimerManager } from './turnTimerManager.js';

interface SocketData {
  roomCode?: string;
  playerId?: string;
}

type TypedSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type TypedServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeCallback<T>(callback: unknown, response: ActionResponse<T>): void {
  if (typeof callback === 'function') {
    (callback as (res: ActionResponse<T>) => void)(response);
  }
}

function handleError(err: unknown): { ok: false; error: string } {
  if (err instanceof DomainError) {
    return { ok: false, error: err.message };
  }
  console.error('Unexpected socket error:', err);
  return { ok: false, error: 'An unexpected error occurred.' };
}

function bindSocketToRoom(socket: TypedSocket, roomCode: string, playerId: string): void {
  if (socket.data.roomCode && socket.data.roomCode !== roomCode) {
    socket.leave(socket.data.roomCode);
  }
  for (const joinedRoom of Array.from(socket.rooms)) {
    if (joinedRoom !== socket.id && joinedRoom !== roomCode) {
      socket.leave(joinedRoom);
    }
  }
  socket.data.roomCode = roomCode;
  socket.data.playerId = playerId;
  socket.join(roomCode);
}

export function broadcastRoomState(io: TypedServer, roomService: RoomService, room: Room): void {
  const notifiedSocketIds = new Set<string>();
  const adapterRoom = io.sockets.adapter.rooms.get(room.code);

  if (adapterRoom) {
    for (const socketId of adapterRoom) {
      const targetSocket = io.sockets.sockets.get(socketId);
      const pid = targetSocket?.data.playerId;
      const participant = pid ? room.participants.get(pid) : undefined;
      if (targetSocket && participant && participant.socketId === socketId) {
        const state = roomService.getPublicRoomState(room, pid!);
        targetSocket.emit('room_state', state);
        notifiedSocketIds.add(socketId);
      }
    }
  }

  for (const participant of room.participants.values()) {
    if (participant.socketId && participant.isConnected && !notifiedSocketIds.has(participant.socketId)) {
      const targetSocket = io.sockets.sockets.get(participant.socketId);
      if (targetSocket) {
        bindSocketToRoom(targetSocket, room.code, participant.id);
        const state = roomService.getPublicRoomState(room, participant.id);
        targetSocket.emit('room_state', state);
        notifiedSocketIds.add(participant.socketId);
      }
    }
  }
}

export function registerSocketHandlers(
  io: TypedServer,
  roomService: RoomService,
  timerManager: TurnTimerManager = new TurnTimerManager(),
  rateLimiter: SocketRateLimiter = new SocketRateLimiter()
): void {
  const syncTurnTimer = (room: Room): void => {
    timerManager.syncRoomTimer(room, (code, expectedPickerId) => {
      const result = roomService.handleTurnTimeout(code, expectedPickerId);
      if (!result) return;

      io.to(result.room.code).emit('bowl_dragged', {
        pickerId: expectedPickerId,
        pickerName: result.timedOutPlayerName,
        dx: 0,
        dy: 0,
        tilt: 0,
        isDragging: false,
        timestamp: Date.now(),
      });

      const message = result.nextPickerId
        ? `${result.timedOutPlayerName}'s turn timed out — passing the bowl!`
        : `${result.timedOutPlayerName}'s turn timed out — round complete!`;

      io.to(result.room.code).emit('turn_timed_out', {
        timedOutPlayerId: expectedPickerId,
        timedOutPlayerName: result.timedOutPlayerName,
        nextPickerId: result.nextPickerId,
        message,
        timestamp: Date.now(),
      });

      broadcastRoomState(io, roomService, result.room);
      syncTurnTimer(result.room);
    });
  };

  io.engine?.on('close', () => {
    timerManager.clearAll();
    rateLimiter.clearAll();
  });

  io.on('connection', (socket: TypedSocket) => {
    const checkLimit = (bucket: string, maxRequests: number, windowMs: number): boolean => {
      return rateLimiter.allow(socket.id, bucket, maxRequests, windowMs);
    };

    const detachFromPreviousRoom = (nextRoomCode: string): void => {
      const { roomCode: prevRoomCode, playerId: prevPlayerId } = socket.data;
      if (prevRoomCode && prevRoomCode !== nextRoomCode && prevPlayerId) {
        const prevRoom = roomService.markDisconnected(prevRoomCode, prevPlayerId, socket.id);
        if (prevRoom) {
          broadcastRoomState(io, roomService, prevRoom);
        }
      }
    };

    socket.on('create_room', (payload, callback) => {
      try {
        if (!checkLimit('create_room', 5, 60_000)) {
          throw new DomainError('Too many rooms created recently. Please wait a moment.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const { room, credentials } = roomService.createRoom(
          payload.hostName,
          payload.settings,
          socket.id
        );
        detachFromPreviousRoom(room.code);
        bindSocketToRoom(socket, room.code, credentials.playerId);
        const roomState = roomService.getPublicRoomState(room, credentials.playerId);
        safeCallback(callback, { ok: true, data: { credentials, roomState } });
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('join_room', (payload, callback) => {
      try {
        if (!checkLimit('join_room', 15, 60_000)) {
          throw new DomainError('Too many join attempts. Please wait a moment.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const { room, credentials } = roomService.joinRoom(
          payload.roomCode,
          payload.displayName,
          socket.id
        );
        detachFromPreviousRoom(room.code);
        bindSocketToRoom(socket, room.code, credentials.playerId);
        const roomState = roomService.getPublicRoomState(room, credentials.playerId);
        safeCallback(callback, { ok: true, data: { credentials, roomState } });
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('reconnect_room', (payload, callback) => {
      try {
        if (!checkLimit('reconnect_room', 15, 60_000)) {
          throw new DomainError('Too many reconnect attempts. Please wait a moment.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const { room, participant, previousSocketId } = roomService.reconnectRoom(
          payload.roomCode,
          payload.playerToken,
          payload.hostToken,
          socket.id
        );
        detachFromPreviousRoom(room.code);
        bindSocketToRoom(socket, room.code, participant.id);

        if (previousSocketId && previousSocketId !== socket.id) {
          const prevSocket = io.sockets.sockets.get(previousSocketId);
          if (
            prevSocket &&
            prevSocket.data.roomCode === room.code &&
            prevSocket.data.playerId === participant.id
          ) {
            prevSocket.leave(room.code);
            prevSocket.data.roomCode = undefined;
            prevSocket.data.playerId = undefined;
            prevSocket.disconnect(true);
          }
        }

        const roomState = roomService.getPublicRoomState(room, participant.id);
        safeCallback(callback, {
          ok: true,
          data: {
            roomState,
            hostToken: participant.isHost ? room.hostToken : undefined,
          },
        });
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('submit_slips', (payload, callback) => {
      try {
        if (!checkLimit('submit_slips', 30, 60_000)) {
          throw new DomainError('Slow down! Too many slip updates.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const { room, playerId, playerName, addedCount, totalSlipsInBowl, isDuplicate } =
          roomService.submitSlips(
            roomCode,
            payload.playerToken,
            payload.slips,
            socket.data.playerId,
            socket.id
          );
        safeCallback(callback, { ok: true });
        if (!isDuplicate) {
          broadcastRoomState(io, roomService, room);
          if (addedCount > 0) {
            io.to(room.code).emit('slip_dropped', {
              playerId,
              playerName,
              addedCount,
              totalSlipsInBowl,
              timestamp: Date.now(),
            });
          }
        }
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('kick_participant', (payload, callback) => {
      try {
        if (!checkLimit('host_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const { room, kickedSocketId } = roomService.kickParticipant(
          roomCode,
          payload.hostToken,
          payload.targetPlayerId,
          socket.data.playerId,
          socket.id
        );

        const socketsToEvict = new Set<TypedSocket>();
        const adapterRoom = io.sockets.adapter.rooms.get(room.code);
        if (adapterRoom) {
          for (const socketId of adapterRoom) {
            const memberSocket = io.sockets.sockets.get(socketId);
            if (memberSocket && memberSocket.data.playerId === payload.targetPlayerId) {
              socketsToEvict.add(memberSocket);
            }
          }
        }
        if (kickedSocketId) {
          const trackedSocket = io.sockets.sockets.get(kickedSocketId);
          if (trackedSocket) {
            socketsToEvict.add(trackedSocket);
          }
        }

        for (const kickedSocket of socketsToEvict) {
          kickedSocket.emit('kicked', 'You were removed from the room by the host.');
          kickedSocket.data.roomCode = undefined;
          kickedSocket.data.playerId = undefined;
          kickedSocket.leave(room.code);
        }

        safeCallback(callback, { ok: true });
        syncTurnTimer(room);
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('update_turn_timer', (payload, callback) => {
      try {
        if (!checkLimit('host_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const room = roomService.updateTurnTimer(
          roomCode,
          payload.hostToken,
          payload.turnTimeoutSeconds,
          socket.id
        );
        safeCallback(callback, { ok: true });
        syncTurnTimer(room);
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('leave_room', (payload, callback) => {
      try {
        if (!checkLimit('player_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const { roomClosed, room, roomCode: code, playerId, wasActivePicker, newHost } =
          roomService.leaveRoom(roomCode, payload.playerToken, socket.data.playerId, socket.id);

        socket.data.roomCode = undefined;
        socket.data.playerId = undefined;
        socket.leave(code);

        if (roomClosed || !room) {
          timerManager.clear(code);
          safeCallback(callback, { ok: true });
          return;
        }

        if (wasActivePicker) {
          io.to(room.code).emit('bowl_dragged', {
            pickerId: playerId,
            pickerName: room.participants.get(playerId)?.displayName ?? '',
            dx: 0,
            dy: 0,
            tilt: 0,
            isDragging: false,
            timestamp: Date.now(),
          });
          syncTurnTimer(room);
        }

        // Send rotated hostToken privately ONLY to the promoted host's socket(s)
        if (newHost) {
          const promotedSockets = new Set<TypedSocket>();
          const adapterRoom = io.sockets.adapter.rooms.get(room.code);
          if (adapterRoom) {
            for (const sid of adapterRoom) {
              const memberSocket = io.sockets.sockets.get(sid);
              if (memberSocket && memberSocket.data.playerId === newHost.id) {
                promotedSockets.add(memberSocket);
              }
            }
          }
          if (newHost.socketId) {
            const tracked = io.sockets.sockets.get(newHost.socketId);
            if (tracked) {
              promotedSockets.add(tracked);
            }
          }
          for (const targetSocket of promotedSockets) {
            targetSocket.emit('host_promoted', {
              roomCode: room.code,
              hostToken: newHost.hostToken,
              message: 'The host left — you are now the host!',
              timestamp: Date.now(),
            });
          }
        }

        safeCallback(callback, { ok: true });
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('lock_bowl', (payload, callback) => {
      try {
        if (!checkLimit('host_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const room = roomService.lockBowl(roomCode, payload.hostToken, socket.id);
        safeCallback(callback, { ok: true });
        syncTurnTimer(room);
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('mix_bowl', (payload, callback) => {
      try {
        if (!checkLimit('mix_bowl', 8, 4_000)) {
          throw new DomainError('Slow down! Wait a moment before shaking again.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const { room, pickerId, pickerName, shakeCount } = roomService.mixBowl(
          roomCode,
          payload.playerToken,
          socket.data.playerId,
          socket.id
        );
        safeCallback(callback, { ok: true });
        io.to(room.code).emit('bowl_shaken', {
          pickerId,
          pickerName,
          shakeCount,
          timestamp: Date.now(),
        });
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('bowl_drag', (payload) => {
      if (!checkLimit('bowl_drag', 35, 1_000)) return;
      if (!isRecord(payload)) return;
      const roomCode = payload.roomCode ?? socket.data.roomCode;
      const drag = roomService.validateBowlDrag(
        roomCode,
        payload.playerToken,
        payload,
        socket.data.playerId,
        socket.id
      );
      if (!drag) return;
      socket.to(drag.room.code).emit('bowl_dragged', {
        pickerId: drag.pickerId,
        pickerName: drag.pickerName,
        dx: drag.dx,
        dy: drag.dy,
        tilt: drag.tilt,
        isDragging: drag.isDragging,
        timestamp: Date.now(),
      });
    });

    socket.on('draw_slip', (payload, callback) => {
      try {
        if (!checkLimit('player_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const room = roomService.drawSlip(
          roomCode,
          payload.playerToken,
          socket.data.playerId,
          socket.id
        );
        safeCallback(callback, { ok: true });
        const pickerId = socket.data.playerId ?? '';
        io.to(room.code).emit('bowl_dragged', {
          pickerId,
          pickerName: room.participants.get(pickerId)?.displayName ?? '',
          dx: 0,
          dy: 0,
          tilt: 0,
          isDragging: false,
          timestamp: Date.now(),
        });
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('pass_bowl', (payload, callback) => {
      try {
        if (!checkLimit('player_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const room = roomService.passBowl(
          roomCode,
          payload.playerToken,
          socket.data.playerId,
          socket.id
        );
        safeCallback(callback, { ok: true });
        const pickerId = socket.data.playerId ?? '';
        io.to(room.code).emit('bowl_dragged', {
          pickerId,
          pickerName: room.participants.get(pickerId)?.displayName ?? '',
          dx: 0,
          dy: 0,
          tilt: 0,
          isDragging: false,
          timestamp: Date.now(),
        });
        syncTurnTimer(room);
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('skip_turn', (payload, callback) => {
      try {
        if (!checkLimit('host_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const room = roomService.skipTurn(roomCode, payload.hostToken, socket.id);
        safeCallback(callback, { ok: true });
        const pickerId = socket.data.playerId ?? '';
        io.to(room.code).emit('bowl_dragged', {
          pickerId,
          pickerName: room.participants.get(pickerId)?.displayName ?? '',
          dx: 0,
          dy: 0,
          tilt: 0,
          isDragging: false,
          timestamp: Date.now(),
        });
        syncTurnTimer(room);
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('start_new_round', (payload, callback) => {
      try {
        if (!checkLimit('host_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = payload.roomCode ?? socket.data.roomCode;
        const room = roomService.startNewRound(roomCode, payload.hostToken, socket.id);
        safeCallback(callback, { ok: true });
        syncTurnTimer(room);
        broadcastRoomState(io, roomService, room);
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('close_room', (payload, callback) => {
      try {
        if (!checkLimit('host_action', 20, 10_000)) {
          throw new DomainError('Too many actions. Please slow down.');
        }
        if (!isRecord(payload)) throw new DomainError('Invalid request payload.');
        const roomCode = typeof payload.roomCode === 'string' ? payload.roomCode : socket.data.roomCode;
        if (!roomCode) throw new DomainError('Invalid room code.');
        roomService.closeRoom(roomCode, payload.hostToken, socket.id);
        const normalized = roomCode.trim().toUpperCase();
        timerManager.clear(normalized);
        safeCallback(callback, { ok: true });
        io.to(normalized).emit('room_closed', 'The host has closed this room.');
      } catch (err) {
        safeCallback(callback, handleError(err));
      }
    });

    socket.on('disconnect', () => {
      rateLimiter.clearSocket(socket.id);
      const { roomCode, playerId } = socket.data;
      if (roomCode && playerId) {
        const room = roomService.markDisconnected(roomCode, playerId, socket.id);
        if (room) {
          if (room.activePickerId === playerId) {
            io.to(room.code).emit('bowl_dragged', {
              pickerId: playerId,
              pickerName: room.participants.get(playerId)?.displayName ?? '',
              dx: 0,
              dy: 0,
              tilt: 0,
              isDragging: false,
              timestamp: Date.now(),
            });
          }
          broadcastRoomState(io, roomService, room);
        }
      }
    });
  });
}
